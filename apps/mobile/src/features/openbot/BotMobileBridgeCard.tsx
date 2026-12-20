import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotMobileBridgeAction,
  OpenBotMobileBridgeRequest,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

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
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotMobileBridge({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotMobileBridgeAction, {
    reportFailure: false,
  });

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
    const res = await runAction({ environmentId, input }).finally(() => setBusyId(null));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Device request")), res);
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
          {m(msg("Review and approve location or health requests from your bots."))}
        </Text>
      </View>

      {pending.map((req) => {
        const draft = draftFor(req.requestId);
        const busy = busyId !== null;
        return (
          <View key={req.requestId} className="gap-2 border-t border-border pt-2">
            <View className="gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                {`${req.agentName} · ${kindTitle(req.kind)}`}
              </Text>
              <Text className="text-xs text-foreground-muted">{req.reason}</Text>
              {req.kind === "health_read" && req.healthRead ? (
                <Text className="text-xs text-foreground-muted">
                  {m(
                    msg`Metrics: ${{ metrics: req.healthRead.types.join(", ") }} (${{ start: req.healthRead.startDate }} → ${{ end: req.healthRead.endDate }})`,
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
                      {`• ${sample.type}: ${sample.value}${sample.unit ? ` ${sample.unit}` : ""}${sample.note ? ` (${sample.note})` : ""}`}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>

            {req.kind === "location" ? (
              <View className="gap-1.5">
                <TextInput
                  value={draft.place}
                  onChangeText={(place) => updateDraft(req.requestId, { place })}
                  editable={canOperate && !busy}
                  placeholder={m(msg("Place or city (e.g. San Francisco, CA)"))}
                  className="min-h-10 rounded-lg border border-border bg-screen px-3 py-2 text-xs text-foreground"
                />
                <View className="flex-row gap-2">
                  <TextInput
                    value={draft.latitude}
                    onChangeText={(latitude) => updateDraft(req.requestId, { latitude })}
                    editable={canOperate && !busy}
                    keyboardType="numbers-and-punctuation"
                    placeholder={m(msg("Latitude (optional)"))}
                    className="min-h-10 flex-1 rounded-lg border border-border bg-screen px-3 py-2 text-xs text-foreground"
                  />
                  <TextInput
                    value={draft.longitude}
                    onChangeText={(longitude) => updateDraft(req.requestId, { longitude })}
                    editable={canOperate && !busy}
                    keyboardType="numbers-and-punctuation"
                    placeholder={m(msg("Longitude (optional)"))}
                    className="min-h-10 flex-1 rounded-lg border border-border bg-screen px-3 py-2 text-xs text-foreground"
                  />
                </View>
              </View>
            ) : req.kind === "health_read" ? (
              <TextInput
                value={draft.healthSummary}
                onChangeText={(healthSummary) => updateDraft(req.requestId, { healthSummary })}
                editable={canOperate && !busy}
                multiline
                placeholder={m(msg("Health summary or JSON payload (blank = no data)"))}
                className="min-h-12 rounded-lg border border-border bg-screen px-3 py-2 text-xs text-foreground"
              />
            ) : null}

            <View className="flex-row justify-end gap-2">
              <Button
                size="compact"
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
                size="compact"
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
