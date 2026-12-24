import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotHealthMetricType,
  OpenBotMobileBridgeAction,
  OpenBotMobileBridgeRequest,
} from "@t3tools/contracts/openbotMobileBridge";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Alert, AppState, Linking, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  isDeviceBridgeAlwaysAllowed,
  isNativeHealthAvailable,
  isNativeLocationAvailable,
  readNativeHealth,
  readNativeLocation,
  setDeviceBridgeAlwaysAllowed,
  writeNativeHealth,
} from "./openbotDeviceBridge";
import { reportOpenBotFailure } from "./openbotHelpers";

const METRIC_LABELS: Readonly<Partial<Record<OpenBotHealthMetricType, string>>> = {
  steps: msg("Steps"),
  distance: msg("Distance"),
  activeEnergy: msg("Active energy"),
  dietaryEnergy: msg("Dietary energy"),
  heartRate: msg("Heart rate"),
  restingHeartRate: msg("Resting heart rate"),
  heartRateVariability: msg("HRV"),
  sleep: msg("Sleep"),
  mindfulMinutes: msg("Mindful minutes"),
  weight: msg("Weight"),
  bodyFat: msg("Body fat"),
  water: msg("Water"),
  caffeine: msg("Caffeine"),
  protein: msg("Protein"),
  carbohydrates: msg("Carbohydrates"),
  fat: msg("Fat"),
  workouts: msg("Workouts"),
};

interface RequestFeedback {
  readonly message: string;
  readonly openSettings?: boolean;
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
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotMobileBridge({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotMobileBridgeAction, {
    reportFailure: false,
  });

  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedbackById, setFeedbackById] = useState<Readonly<Record<string, RequestFeedback>>>({});
  const [allowanceRevision, setAllowanceRevision] = useState(0);
  const autoTriedRef = useRef(new Set<string>());

  const locationAvailable = isNativeLocationAvailable();
  const healthAvailable = isNativeHealthAvailable();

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

  const clearFeedback = (requestId: string) => {
    setFeedbackById((current) => {
      if (!(requestId in current)) return current;
      const next = { ...current };
      delete next[requestId];
      return next;
    });
  };

  const setFeedback = (requestId: string, feedback: RequestFeedback) => {
    setFeedbackById((current) => ({ ...current, [requestId]: feedback }));
  };

  const exec = async (requestId: string, input: OpenBotMobileBridgeAction): Promise<boolean> => {
    setBusyId(requestId);
    const res = await runAction({ environmentId, input }).finally(() => setBusyId(null));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Device request")), res);
      return false;
    }
    clearFeedback(requestId);
    return true;
  };

  const handleGrant = async (
    req: OpenBotMobileBridgeRequest,
    mode: "once" | "always" | "automatic",
  ) => {
    if (!canOperate || busyId !== null) return;
    const mayAsk = mode !== "automatic";
    if (mayAsk) {
      void Haptics.selectionAsync().catch(() => undefined);
    }
    clearFeedback(req.requestId);
    setBusyId(req.requestId);

    const finish = () => setBusyId((current) => (current === req.requestId ? null : current));
    if (req.kind === "location") {
      const reading = await readNativeLocation(mayAsk);
      if (reading.status === "found") {
        finish();
        const ok = await exec(req.requestId, {
          _tag: "respond",
          requestId: req.requestId,
          status: "shared",
          location: reading.location,
        });
        if (ok && mode === "always") {
          await setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, "location", true);
          setAllowanceRevision((rev) => rev + 1);
        }
        return;
      }
      finish();
      if (!mayAsk) return;
      if (reading.status === "unavailable") {
        setFeedback(req.requestId, {
          message: m(
            msg(
              "Native GPS location is unavailable in this build. Rebuild with OpenBotLocation enabled or decline this request.",
            ),
          ),
        });
        return;
      }
      if (reading.status === "blocked") {
        setFeedback(req.requestId, {
          message: m(msg("Location permission is turned off in system settings for this app.")),
          openSettings: true,
        });
        return;
      }
      if (reading.status === "denied") {
        setFeedback(req.requestId, {
          message: m(msg("Location permission was not granted.")),
        });
        return;
      }
      setFeedback(req.requestId, {
        message: m(msg("Could not read a GPS fix right now. Please try again.")),
      });
      return;
    }

    if (req.kind === "health_read") {
      if (!req.healthRead) {
        finish();
        setFeedback(req.requestId, {
          message: m(msg("Health read request is missing metric details.")),
        });
        return;
      }
      const outcome = await readNativeHealth(req.healthRead, mayAsk);
      if (outcome.status === "shared") {
        finish();
        const ok = await exec(req.requestId, {
          _tag: "respond",
          requestId: req.requestId,
          status: "shared",
          healthData: outcome.healthData,
          ...(outcome.noData.length > 0 ? { noData: [...outcome.noData] } : {}),
        });
        if (ok && mode === "always") {
          await setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, "health_read", true);
          setAllowanceRevision((rev) => rev + 1);
        }
        return;
      }
      finish();
      if (!mayAsk) return;
      if (outcome.status === "unavailable") {
        setFeedback(req.requestId, {
          message: m(
            msg(
              "Apple Health is unavailable on this device or build. Rebuild on iOS with HealthKit enabled or decline this request.",
            ),
          ),
        });
        return;
      }
      setFeedback(req.requestId, {
        message: m(msg("Could not read Apple Health data. Verify permissions in the Health app.")),
        openSettings: true,
      });
      return;
    }

    if (req.kind === "health_write") {
      if (!req.healthWrite || req.healthWrite.samples.length === 0) {
        finish();
        setFeedback(req.requestId, {
          message: m(msg("Health write request has no entries to save.")),
        });
        return;
      }
      const outcome = await writeNativeHealth(req.healthWrite, mayAsk);
      if (outcome.status === "saved") {
        finish();
        const ok = await exec(req.requestId, {
          _tag: "respond",
          requestId: req.requestId,
          status: "saved",
          savedCount: outcome.savedCount,
        });
        if (ok && mode === "always") {
          await setDeviceBridgeAlwaysAllowed(environmentId, req.agentId, "health_write", true);
          setAllowanceRevision((rev) => rev + 1);
        }
        if (ok && outcome.deniedCount > 0 && mayAsk) {
          Alert.alert(
            m(msg("Apple Health permission required")),
            m(
              msg(
                "Some entries could not be saved because Apple Health write permission was denied.",
              ),
            ),
            [
              { text: m(msg("Cancel")), style: "cancel" },
              { text: m(msg("Open Settings")), onPress: () => void Linking.openSettings() },
            ],
          );
        }
        return;
      }
      finish();
      if (!mayAsk) return;
      if (outcome.status === "unavailable") {
        setFeedback(req.requestId, {
          message: m(
            msg(
              "Apple Health is unavailable on this device or build. Nothing was saved; decline this request instead.",
            ),
          ),
        });
        return;
      }
      if (outcome.status === "denied") {
        setFeedback(req.requestId, {
          message: m(
            msg(
              "Apple Health write access is denied. Enable write access in Settings or decline this request.",
            ),
          ),
          openSettings: true,
        });
        return;
      }
      setFeedback(req.requestId, {
        message: m(msg("Could not save entries to Apple Health.")),
      });
      return;
    }
    finish();
  };

  const tryAutoGrant = useEffectEvent(async (req: OpenBotMobileBridgeRequest) => {
    if (req.kind === "location") {
      const reading = await readNativeLocation(false);
      if (reading.status !== "found") return;
      await runAction({
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          status: "shared",
          location: reading.location,
        },
      });
      return;
    }
    if (req.kind === "health_read" && req.healthRead) {
      const outcome = await readNativeHealth(req.healthRead, false);
      if (outcome.status !== "shared") return;
      await runAction({
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          status: "shared",
          healthData: outcome.healthData,
          ...(outcome.noData.length > 0 ? { noData: [...outcome.noData] } : {}),
        },
      });
      return;
    }
    if (req.kind === "health_write" && req.healthWrite && req.healthWrite.samples.length > 0) {
      const outcome = await writeNativeHealth(req.healthWrite, false);
      if (outcome.status !== "saved") return;
      await runAction({
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          status: "saved",
          savedCount: outcome.savedCount,
        },
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-fulfills requests when the user previously chose Always allow for this bot and capability
  useEffect(() => {
    if (!canOperate || pending.length === 0 || AppState.currentState !== "active") return;
    for (const req of pending) {
      if (autoTriedRef.current.has(req.requestId)) continue;
      if (!isDeviceBridgeAlwaysAllowed(environmentId, req.agentId, req.kind)) continue;
      const available = req.kind === "location" ? locationAvailable : healthAvailable;
      if (!available) continue;
      autoTriedRef.current.add(req.requestId);
      void tryAutoGrant(req);
    }
  }, [canOperate, environmentId, healthAvailable, locationAvailable, pending]);

  if (!AsyncResult.isSuccess(snapshotResult) || pending.length === 0) return null;

  const kindTitle = (kind: OpenBotMobileBridgeRequest["kind"]) => {
    switch (kind) {
      case "location":
        return m(msg("Location request"));
      case "health_read":
        return m(msg("Apple Health read request"));
      case "health_write":
        return m(msg("Apple Health write request"));
      default:
        return String(kind);
    }
  };

  const metricLabel = (metric: OpenBotHealthMetricType) => {
    const label = METRIC_LABELS[metric];
    return label ? m(label) : String(metric);
  };

  return (
    <View
      className={
        compactMargin
          ? "gap-2.5 rounded-xl border border-border bg-card p-3"
          : "mx-4 my-2 gap-2.5 rounded-xl border border-border bg-card p-3"
      }
    >
      <View className="gap-0.5">
        <Text className="text-sm font-t3-semibold text-foreground">
          {pending.length > 1
            ? m(msg`Device requests (${{ count: pending.length }})`)
            : m(msg("Device request"))}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {m(msg("Review and approve native location or Apple Health requests from your bots."))}
        </Text>
      </View>

      {pending.map((req) => {
        const busy = busyId !== null;
        const isThisBusy = busyId === req.requestId;
        const capable = req.kind === "location" ? locationAvailable : healthAvailable;
        const feedback = feedbackById[req.requestId] ?? null;
        const alwaysAllowed =
          allowanceRevision >= 0 &&
          isDeviceBridgeAlwaysAllowed(environmentId, req.agentId, req.kind);

        return (
          <View key={req.requestId} className="gap-2 border-t border-border pt-2">
            <View className="gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                {`${req.agentName} · ${kindTitle(req.kind)}`}
              </Text>
              {req.reason ? (
                <Text className="text-xs text-foreground-muted">{req.reason}</Text>
              ) : null}
              {req.kind === "health_read" && req.healthRead ? (
                <Text className="text-xs text-foreground-muted">
                  {m(
                    msg`Metrics: ${{ metrics: req.healthRead.types.map(metricLabel).join(", ") }} (${{ start: req.healthRead.startDate }} → ${{ end: req.healthRead.endDate }})`,
                  )}
                </Text>
              ) : null}
              {req.kind === "health_write" && req.healthWrite ? (
                <View className="gap-1 pt-1">
                  {req.healthWrite.samples.map((sample) => (
                    <Text
                      key={`${req.requestId}-${sample.type}-${sample.startDate}-${sample.value}`}
                      className="text-xs text-foreground"
                    >
                      {`• ${metricLabel(sample.type)}: ${sample.value}${sample.unit ? ` ${sample.unit}` : ""}${sample.note ? ` (${sample.note})` : ""}`}
                    </Text>
                  ))}
                </View>
              ) : null}
              <Text className="text-xs text-foreground-muted">
                {isThisBusy
                  ? req.kind === "location"
                    ? m(msg("Reading current GPS location…"))
                    : req.kind === "health_read"
                      ? m(msg("Reading Apple Health…"))
                      : m(msg("Saving to Apple Health…"))
                  : req.kind === "location"
                    ? m(msg("Reads your current GPS coordinates on this device only when allowed."))
                    : req.kind === "health_read"
                      ? m(msg("Reads Apple Health on this device only when allowed."))
                      : m(msg("Saves these entries to Apple Health only when allowed."))}
              </Text>
            </View>

            {!capable ? (
              <View className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2">
                <Text className="text-xs text-danger-foreground">
                  {req.kind === "location"
                    ? m(
                        msg(
                          "Native location capability is unavailable in this build. Cannot read GPS coordinates.",
                        ),
                      )
                    : m(
                        msg(
                          "Apple Health is unavailable on this device or build. Cannot read or write HealthKit data.",
                        ),
                      )}
                </Text>
              </View>
            ) : null}

            {feedback ? (
              <View className="gap-1.5 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2">
                <Text className="text-xs text-danger-foreground">{feedback.message}</Text>
                {feedback.openSettings ? (
                  <View className="flex-row">
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Open Settings"))}
                      onPress={() => void Linking.openSettings()}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}

            <View className="flex-row flex-wrap justify-end gap-2">
              {alwaysAllowed ? (
                <Button
                  size="compact"
                  tone="text"
                  disabled={busy}
                  label={m(msg("Ask every time"))}
                  onPress={() => {
                    const pendingReset = setDeviceBridgeAlwaysAllowed(
                      environmentId,
                      req.agentId,
                      req.kind,
                      false,
                    );
                    setAllowanceRevision((rev) => rev + 1);
                    void pendingReset.then(() => {
                      setAllowanceRevision((rev) => rev + 1);
                    });
                  }}
                />
              ) : null}
              <Button
                size="compact"
                tone="danger"
                disabled={!canOperate || busy}
                label={m(msg("Decline"))}
                onPress={() =>
                  void exec(req.requestId, {
                    _tag: "decline",
                    requestId: req.requestId,
                    reason: capable
                      ? "Declined by user on mobile"
                      : req.kind === "location"
                        ? "Native location module unavailable on device"
                        : "Native Apple Health module unavailable on device",
                  })
                }
              />
              {capable ? (
                <>
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={!canOperate || busy}
                    label={m(msg("Always allow"))}
                    onPress={() => void handleGrant(req, "always")}
                  />
                  <Button
                    size="compact"
                    tone="primary"
                    disabled={!canOperate || busy}
                    label={
                      req.kind === "health_write"
                        ? m(msg("Save to Health"))
                        : req.kind === "location"
                          ? m(msg("Share location"))
                          : m(msg("Share health data"))
                    }
                    onPress={() => void handleGrant(req, "once")}
                  />
                </>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
