import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotMobileBridgeAction,
  OpenBotMobileBridgeRequest,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

interface RequestDraft {
  readonly place: string;
  readonly latitude: string;
  readonly longitude: string;
  readonly healthSummary: string;
}

const EMPTY_DRAFT: RequestDraft = {
  place: "",
  latitude: "",
  longitude: "",
  healthSummary: "",
};

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseHealthPayload(raw: string, types: readonly string[]): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    return Object.fromEntries(types.map((metric) => [metric, []]));
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return { summary: trimmed, types: [...types] };
  }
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

  const [drafts, setDrafts] = useState<Record<string, RequestDraft>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;

  const pending = snapshotResult.value.pendingRequests.filter((request) => {
    if (request.status !== "pending") return false;
    if (threadIds && threadIds.length > 0 && request.threadId) {
      if (threadIds.includes(request.threadId)) return true;
    }
    if (agentIds && agentIds.length > 0) {
      return agentIds.includes(request.agentId);
    }
    return true;
  });

  if (pending.length === 0) return null;

  const draftFor = (requestId: string): RequestDraft => drafts[requestId] ?? EMPTY_DRAFT;
  const updateDraft = (requestId: string, patch: Partial<RequestDraft>) => {
    setDrafts((current) => ({
      ...current,
      [requestId]: { ...(current[requestId] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  const exec = async (requestId: string, input: OpenBotMobileBridgeAction) => {
    setBusyId(requestId);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
      environmentId,
      input,
    }).finally(() => setBusyId(null));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Device request")), res, m);
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[requestId];
      return next;
    });
  };

  const handleGrant = (req: OpenBotMobileBridgeRequest) => {
    const draft = draftFor(req.requestId);
    if (req.kind === "location") {
      const latitude = parseOptionalNumber(draft.latitude);
      const longitude = parseOptionalNumber(draft.longitude);
      const place = draft.place.trim() || undefined;
      void exec(req.requestId, {
        _tag: "respond",
        requestId: req.requestId,
        status: "shared",
        location: {
          ...(latitude !== undefined ? { latitude } : {}),
          ...(longitude !== undefined ? { longitude } : {}),
          ...(place ? { place } : {}),
          capturedAt: new Date().toISOString(),
        },
      });
      return;
    }
    if (req.kind === "health_read") {
      const types = req.healthRead?.types ?? [];
      const healthData = parseHealthPayload(draft.healthSummary, types);
      const noData = draft.healthSummary.trim().length === 0 ? [...types] : undefined;
      void exec(req.requestId, {
        _tag: "respond",
        requestId: req.requestId,
        status: "shared",
        healthData,
        ...(noData && noData.length > 0 ? { noData } : {}),
      });
      return;
    }
    const sampleCount = req.healthWrite?.samples.length ?? 0;
    void exec(req.requestId, {
      _tag: "respond",
      requestId: req.requestId,
      status: "saved",
      savedCount: sampleCount,
    });
  };

  const kindTitle = (kind: OpenBotMobileBridgeRequest["kind"]) => {
    switch (kind) {
      case "location":
        return m(msg("Location request"));
      case "health_read":
        return m(msg("Health data read request"));
      case "health_write":
        return m(msg("Health data write request"));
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
          {m(msg("Review and approve location or health requests from your bots."))}
        </Text>
      </View>

      {pending.map((req) => {
        const draft = draftFor(req.requestId);
        const busy = busyId !== null;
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

            {req.kind === "location" ? (
              <View layout={{ gap: 6 }}>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    defaultValue={draft.place}
                    placeholder={m(msg("Place or city (e.g. San Francisco, CA)"))}
                    onTextChanged={(e) => updateDraft(req.requestId, { place: e.text })}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <View layout={{ flexDirection: "row", gap: 6 }}>
                  <View
                    layout={{
                      flex: 1,
                      paddingLeft: 10,
                      paddingRight: 10,
                      paddingTop: 4,
                      paddingBottom: 4,
                    }}
                    style={{ background: theme.screen, cornerRadius: 8 }}
                  >
                    <TextInput
                      defaultValue={draft.latitude}
                      placeholder={m(msg("Latitude (optional)"))}
                      onTextChanged={(e) => updateDraft(req.requestId, { latitude: e.text })}
                      layout={{ minHeight: 28 }}
                    />
                  </View>
                  <View
                    layout={{
                      flex: 1,
                      paddingLeft: 10,
                      paddingRight: 10,
                      paddingTop: 4,
                      paddingBottom: 4,
                    }}
                    style={{ background: theme.screen, cornerRadius: 8 }}
                  >
                    <TextInput
                      defaultValue={draft.longitude}
                      placeholder={m(msg("Longitude (optional)"))}
                      onTextChanged={(e) => updateDraft(req.requestId, { longitude: e.text })}
                      layout={{ minHeight: 28 }}
                    />
                  </View>
                </View>
              </View>
            ) : req.kind === "health_read" ? (
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  defaultValue={draft.healthSummary}
                  multiline
                  placeholder={m(msg("Health summary or JSON payload (blank = no data)"))}
                  onTextChanged={(e) => updateDraft(req.requestId, { healthSummary: e.text })}
                  layout={{ minHeight: 40 }}
                />
              </View>
            ) : null}

            <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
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
                tone="primary"
                disabled={!canOperate || busy}
                label={
                  req.kind === "health_write"
                    ? m(msg("Approve & Save"))
                    : req.kind === "location"
                      ? m(msg("Share location"))
                      : m(msg("Share health data"))
                }
                onPress={() => handleGrant(req)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
