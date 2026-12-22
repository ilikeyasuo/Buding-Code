import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotMobileBridgeAction,
  OpenBotMobileBridgeRequest,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  captureNativeLocation,
  isDeviceBridgeAlwaysAllowed,
  readNativeHealthData,
  setDeviceBridgeAlwaysAllowed,
  writeNativeHealthData,
} from "./openbotDeviceBridge.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

interface RequestErrorState {
  readonly message: string;
  readonly permissionDenied?: boolean;
}

export function BotMobileBridgeCard({
  environmentId,
  agentIds,
  threadIds,
  compactMargin = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentIds?: readonly string[];
  readonly threadIds?: readonly string[];
  readonly compactMargin?: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotMobileBridge({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );

  const [errors, setErrors] = useState<Readonly<Record<string, RequestErrorState>>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [, setAllowanceRevision] = useState(0);
  const autoTriedRef = useRef(new Set<string>());

  const pending = AsyncResult.isSuccess(snapshotResult)
    ? snapshotResult.value.pendingRequests.filter((request) => {
        if (request.status !== "pending") return false;
        if (threadIds && threadIds.length > 0 && request.threadId) {
          if (threadIds.includes(request.threadId)) return true;
        }
        if (agentIds && agentIds.length > 0) {
          return agentIds.includes(request.agentId);
        }
        return true;
      })
    : [];

  const tryAutoGrant = useEffectEvent(async (req: OpenBotMobileBridgeRequest) => {
    if (req.kind === "location") {
      const captured = await captureNativeLocation(false);
      if (!captured.ok || !captured.location) return;
      await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          status: "shared",
          location: captured.location,
        },
      });
      return;
    }
    if (req.kind === "health_read" && req.healthRead) {
      const readResult = await readNativeHealthData(req.healthRead, false);
      if (!readResult.ok) return;
      await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          status: "shared",
          healthData: readResult.healthData,
          ...(readResult.noData && readResult.noData.length > 0
            ? { noData: [...readResult.noData] }
            : {}),
        },
      });
      return;
    }
    if (req.kind === "health_write" && req.healthWrite && req.healthWrite.samples.length > 0) {
      const writeResult = await writeNativeHealthData(req.healthWrite, false);
      if (!writeResult.ok || !writeResult.savedCount || writeResult.savedCount <= 0) return;
      await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          status: "saved",
          savedCount: writeResult.savedCount,
        },
      });
    }
  });

  useEffect(() => {
    if (!canOperate || pending.length === 0) return;
    let isActive = true;
    try {
      isActive = t3Platform().getAppState() === "active";
    } catch {}
    if (!isActive) return;
    for (const req of pending) {
      if (autoTriedRef.current.has(req.requestId)) continue;
      if (!isDeviceBridgeAlwaysAllowed(environmentId, req.agentId, req.kind)) continue;
      autoTriedRef.current.add(req.requestId);
      void tryAutoGrant(req);
    }
  }, [canOperate, environmentId, pending]);

  if (!AsyncResult.isSuccess(snapshotResult) || pending.length === 0) return null;

  const clearError = (requestId: string) => {
    setErrors((current) => {
      if (!(requestId in current)) return current;
      const next = { ...current };
      delete next[requestId];
      return next;
    });
  };

  const setError = (requestId: string, next: RequestErrorState) => {
    setErrors((current) => ({ ...current, [requestId]: next }));
  };

  const exec = async (requestId: string, input: OpenBotMobileBridgeAction): Promise<boolean> => {
    setBusyId(requestId);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
      environmentId,
      input,
    }).finally(() => setBusyId(null));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Device request")), res, m);
      return false;
    }
    clearError(requestId);
    return true;
  };

  const handleGrant = async (req: OpenBotMobileBridgeRequest, mode: "once" | "always") => {
    if (!canOperate || busyId !== null) return;
    clearError(req.requestId);
    setBusyId(req.requestId);

    if (req.kind === "location") {
      const captured = await captureNativeLocation();
      if (!captured.ok || !captured.location) {
        setBusyId(null);
        setError(req.requestId, {
          message: captured.error ?? m(msg("Could not read device location.")),
          ...(captured.permissionDenied ? { permissionDenied: true } : {}),
        });
        return;
      }
      const ok = await exec(req.requestId, {
        _tag: "respond",
        requestId: req.requestId,
        status: "shared",
        location: captured.location,
      });
      if (ok && mode === "always") {
        setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, "location", true);
        setAllowanceRevision((rev) => rev + 1);
      }
      return;
    }

    if (req.kind === "health_read") {
      if (!req.healthRead) {
        setBusyId(null);
        setError(req.requestId, { message: m(msg("Missing health read specification.")) });
        return;
      }
      const readResult = await readNativeHealthData(req.healthRead);
      if (!readResult.ok) {
        setBusyId(null);
        setError(req.requestId, {
          message: readResult.error ?? m(msg("Could not read health data.")),
          ...(readResult.permissionDenied ? { permissionDenied: true } : {}),
        });
        return;
      }
      const ok = await exec(req.requestId, {
        _tag: "respond",
        requestId: req.requestId,
        status: "shared",
        healthData: readResult.healthData,
        ...(readResult.noData && readResult.noData.length > 0
          ? { noData: [...readResult.noData] }
          : {}),
      });
      if (ok && mode === "always") {
        setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, "health_read", true);
        setAllowanceRevision((rev) => rev + 1);
      }
      return;
    }

    if (!req.healthWrite || req.healthWrite.samples.length === 0) {
      setBusyId(null);
      setError(req.requestId, { message: m(msg("No health samples provided to save.")) });
      return;
    }
    const writeResult = await writeNativeHealthData(req.healthWrite);
    if (!writeResult.ok || !writeResult.savedCount || writeResult.savedCount <= 0) {
      setBusyId(null);
      setError(req.requestId, {
        message: writeResult.error ?? m(msg("Could not save health data on this device.")),
        ...(writeResult.permissionDenied ? { permissionDenied: true } : {}),
      });
      return;
    }
    const ok = await exec(req.requestId, {
      _tag: "respond",
      requestId: req.requestId,
      status: "saved",
      savedCount: writeResult.savedCount,
    });
    if (ok && mode === "always") {
      setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, "health_write", true);
      setAllowanceRevision((rev) => rev + 1);
    }
  };

  const kindTitle = (kind: OpenBotMobileBridgeRequest["kind"]) => {
    switch (kind) {
      case "location":
        return m(msg("Location request"));
      case "health_read":
        return m(msg("Health data read request"));
      case "health_write":
        return m(msg("Health data write request"));
      default:
        return String(kind);
    }
  };

  return (
    <View
      layout={{
        gap: 10,
        padding: 12,
        borderWidth: 1,
        ...(compactMargin
          ? {}
          : { marginLeft: 16, marginRight: 16, marginTop: 6, marginBottom: 6 }),
      }}
      style={{
        background: theme.card,
        borderColor: theme.border,
        cornerRadius: 12,
      }}
    >
      <View layout={{ gap: 2 }}>
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {pending.length > 1
            ? m(msg`Device requests (${{ count: pending.length }})`)
            : m(msg("Device request"))}
        </Text>
        <Text fontSize={12} color={theme.secondary}>
          {m(msg("Review and approve native location or health requests from your bots."))}
        </Text>
      </View>

      {pending.map((req) => {
        const busy = busyId !== null;
        const reqError = errors[req.requestId] ?? null;
        const alwaysAllowed = isDeviceBridgeAlwaysAllowed(environmentId, req.agentId, req.kind);
        return (
          <View
            key={req.requestId}
            layout={{ gap: 8, paddingTop: 8 }}
            style={{ borderColor: theme.border }}
          >
            <View layout={{ gap: 2 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
                {`${req.agentName} · ${kindTitle(req.kind)}`}
              </Text>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {req.reason}
              </Text>
              {req.kind === "health_read" && req.healthRead ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {m(
                    msg`Metrics: ${{ metrics: req.healthRead.types.join(", ") }} (${{ start: req.healthRead.startDate }} → ${{ end: req.healthRead.endDate }})`,
                  )}
                </Text>
              ) : null}
              {req.kind === "health_write" && req.healthWrite ? (
                <View layout={{ gap: 3, paddingTop: 2 }}>
                  {req.healthWrite.samples.map((sample) => (
                    <Text
                      key={`${req.requestId}-${sample.type}-${sample.startDate}-${sample.value}`}
                      fontSize={12}
                      color={theme.foreground}
                    >
                      {`• ${sample.type}: ${sample.value}${sample.unit ? ` ${sample.unit}` : ""}${sample.note ? ` (${sample.note})` : ""}`}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>

            {reqError ? (
              <View
                layout={{ gap: 6, padding: 10 }}
                style={{ background: theme.dangerBackground, cornerRadius: 8 }}
              >
                <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                  {reqError.message}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {reqError.permissionDenied ? (
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Open Settings"))}
                      onPress={() => t3Platform().openAppSettings()}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="text"
                    disabled={!canOperate || busy}
                    label={m(msg("Report unavailable"))}
                    onPress={() =>
                      void exec(req.requestId, {
                        _tag: "decline",
                        requestId: req.requestId,
                        reason: reqError.message,
                      })
                    }
                  />
                </View>
              </View>
            ) : null}

            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: 8,
              }}
            >
              {alwaysAllowed ? (
                <Button
                  compact
                  tone="text"
                  disabled={busy}
                  label={m(msg("Ask every time"))}
                  onPress={() => {
                    setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, req.kind, false);
                    setAllowanceRevision((rev) => rev + 1);
                  }}
                />
              ) : null}
              <Button
                compact
                tone="danger"
                disabled={!canOperate || busy}
                label={m(msg("Deny"))}
                onPress={() =>
                  void exec(req.requestId, {
                    _tag: "decline",
                    requestId: req.requestId,
                    reason: "Declined by user on mobile",
                  })
                }
              />
              <Button
                compact
                tone="secondary"
                disabled={!canOperate || busy}
                label={m(msg("Always allow"))}
                onPress={() => void handleGrant(req, "always")}
              />
              <Button
                compact
                tone="primary"
                disabled={!canOperate || busy}
                label={
                  busyId === req.requestId
                    ? m(msg("Reading device…"))
                    : req.kind === "health_write"
                      ? m(msg("Approve & Save"))
                      : req.kind === "location"
                        ? m(msg("Share location"))
                        : m(msg("Share health data"))
                }
                onPress={() => void handleGrant(req, "once")}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
