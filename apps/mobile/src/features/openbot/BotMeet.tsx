import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotMeetAction,
  OpenBotMeetCall,
  OpenBotMeetModelSettings,
} from "@t3tools/contracts/openbotMeet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotMeetPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const meetLiveResult = useAtomValue(serverEnvironment.openbotMeet({ environmentId, input: {} }));
  const canOperate = useAtomValue(
    serverEnvironment.openbotMeetAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotMeetAction, {
    reportFailure: false,
  });

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const liveSnapshot = AsyncResult.getOrElse(meetLiveResult, () => null);

  const [busy, setBusy] = useState(false);
  const [calls, setCalls] = useState<readonly OpenBotMeetCall[]>([]);
  const [modelSettings, setModelSettings] = useState<OpenBotMeetModelSettings | null>(null);
  const [includeEnded, setIncludeEnded] = useState(false);
  const [selectedCall, setSelectedCall] = useState<OpenBotMeetCall | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);

  // Join form
  const [agentId, setAgentId] = useState("");
  const [codeOrUrl, setCodeOrUrl] = useState("");
  const [guestName, setGuestName] = useState("");

  // Append transcript note
  const [speakerDraft, setSpeakerDraft] = useState("");
  const [transcriptDraft, setTranscriptDraft] = useState("");

  const effectiveAgentId = agentId || bots[0]?.id || "";
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));

  const exec = async (input: OpenBotMeetAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Meet")), res);
      return null;
    }
    return res.value;
  };

  const refreshModelSettings = async (callId: string | null) => {
    const res = await exec({ _tag: "getModelSettings", callId });
    if (res && res._tag === "modelSettings") {
      setModelSettings(res.settings);
    }
  };

  const refreshCalls = async (nextIncludeEnded = includeEnded, modelCallId?: string | null) => {
    const targetCallId = modelCallId === undefined ? (selectedCall?.id ?? null) : modelCallId;
    setBusy(true);
    const [callsRes, settingsRes] = await Promise.all([
      runAction({ environmentId, input: { _tag: "listCalls", includeEnded: nextIncludeEnded } }),
      runAction({ environmentId, input: { _tag: "getModelSettings", callId: targetCallId } }),
    ]).finally(() => setBusy(false));
    if (callsRes._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Meet")), callsRes);
    } else if (callsRes.value._tag === "calls") {
      setCalls(callsRes.value.calls);
      setModelSettings(callsRes.value.modelSettings);
      setLoadedOnce(true);
      if (selectedCall) {
        const updated = callsRes.value.calls.find((call) => call.id === selectedCall.id) ?? null;
        setSelectedCall(updated);
      }
    }
    if (settingsRes._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Meet")), settingsRes);
    } else if (settingsRes.value._tag === "modelSettings") {
      setModelSettings(settingsRes.value.settings);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches active Meet calls and model settings when panel mounts or environment changes
  useEffect(() => {
    let active = true;
    void Promise.all([
      runAction({ environmentId, input: { _tag: "listCalls", includeEnded: false } }),
      runAction({ environmentId, input: { _tag: "getModelSettings", callId: null } }),
    ]).then(([callsRes, settingsRes]) => {
      if (!active) return;
      if (callsRes._tag === "Success" && callsRes.value._tag === "calls") {
        setCalls(callsRes.value.calls);
        setModelSettings(callsRes.value.modelSettings);
        setLoadedOnce(true);
      }
      if (settingsRes._tag === "Success" && settingsRes.value._tag === "modelSettings") {
        setModelSettings(settingsRes.value.settings);
      }
    });
    return () => {
      active = false;
    };
  }, [environmentId, runAction]);

  const visibleCalls = (() => {
    const base = liveSnapshot ? liveSnapshot.calls : calls;
    if (includeEnded) return base;
    return base.filter(
      (call) =>
        call.status === "joining" || call.status === "waiting-admit" || call.status === "joined",
    );
  })();
  const effectiveModelSettings = modelSettings ?? liveSnapshot?.modelSettings ?? null;
  const activeSelectedCall = selectedCall
    ? (liveSnapshot?.calls.find((call) => call.id === selectedCall.id) ?? selectedCall)
    : null;
  const isLoaded = loadedOnce || liveSnapshot !== null;

  const handleJoin = async () => {
    if (!effectiveAgentId || !codeOrUrl.trim()) return;
    const res = await exec({
      _tag: "join",
      agentId: effectiveAgentId,
      codeOrUrl: codeOrUrl.trim(),
      ...(guestName.trim() ? { guestName: guestName.trim() } : {}),
      ...(effectiveModelSettings?.modelId ? { modelId: effectiveModelSettings.modelId } : {}),
    });
    if (res && res._tag === "call") {
      setCodeOrUrl("");
      setGuestName("");
      setSelectedCall(res.call);
      await refreshCalls(includeEnded, res.call.id);
    }
  };

  const handleLeave = async (call: OpenBotMeetCall) => {
    const res = await exec({ _tag: "leave", callId: call.id });
    if (res && res._tag === "call") {
      setSelectedCall(res.call);
      await refreshCalls(includeEnded, res.call.id);
    }
  };

  const handleRefreshCall = async (callId: string) => {
    setBusy(true);
    const [callRes, settingsRes] = await Promise.all([
      runAction({ environmentId, input: { _tag: "getCall", callId } }),
      runAction({ environmentId, input: { _tag: "getModelSettings", callId } }),
    ]).finally(() => setBusy(false));
    if (callRes._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Meet")), callRes);
    } else if (callRes.value._tag === "call") {
      setSelectedCall(callRes.value.call);
    }
    if (settingsRes._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Meet")), settingsRes);
    } else if (settingsRes.value._tag === "modelSettings") {
      setModelSettings(settingsRes.value.settings);
    }
  };

  const handleAppendTranscript = async () => {
    if (!selectedCall || !transcriptDraft.trim()) return;
    const res = await exec({
      _tag: "appendTranscript",
      callId: selectedCall.id,
      speaker: speakerDraft.trim() || m(msg("Note")),
      text: transcriptDraft.trim(),
    });
    if (res && res._tag === "call") {
      setSelectedCall(res.call);
      setTranscriptDraft("");
    }
  };

  const handleSelectModel = async (modelId: string) => {
    const res = await exec({
      _tag: "setModelSettings",
      callId: selectedCall?.id ?? null,
      modelId,
    });
    if (res && res._tag === "modelSettings") {
      setModelSettings(res.settings);
    }
  };

  return (
    <View className="gap-4">
      <SettingsSection title={m(msg("Join Google Meet"))}>
        <View className="gap-2.5 px-4 py-3">
          {bots.length > 0 ? (
            <Button
              size="compact"
              tone="secondary"
              label={m(
                msg`Agent: ${{ name: botNameById.get(effectiveAgentId) ?? effectiveAgentId }}`,
              )}
              onPress={() => {
                void Dialog.choose(
                  m(msg("Select agent")),
                  bots.map((bot) => ({
                    text: bot.name,
                    onPress: () => setAgentId(bot.id),
                  })),
                );
              }}
            />
          ) : null}
          <TextInput
            value={codeOrUrl}
            onChangeText={setCodeOrUrl}
            placeholder={m(msg("Meet URL or code (e.g. abc-defg-hij)"))}
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={guestName}
            onChangeText={setGuestName}
            placeholder={m(msg("Guest display name (optional)"))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              label={m(msg("Join call"))}
              disabled={!canOperate || busy || !effectiveAgentId || !codeOrUrl.trim()}
              onPress={() => void handleJoin()}
            />
            <Button
              size="compact"
              tone="secondary"
              label={isLoaded ? m(msg("Refresh calls")) : m(msg("Load calls"))}
              disabled={busy}
              onPress={() => void refreshCalls()}
            />
          </View>
        </View>
      </SettingsSection>

      {effectiveModelSettings ? (
        <SettingsSection title={m(msg("Meet model settings"))}>
          <View className="gap-2 px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {m(msg`Current model: ${{ model: effectiveModelSettings.modelId }}`)}
            </Text>
            <View className="flex-row flex-wrap gap-1.5">
              {effectiveModelSettings.available.map((modelId) => (
                <Button
                  key={modelId}
                  size="compact"
                  tone={effectiveModelSettings.modelId === modelId ? "primary" : "secondary"}
                  label={modelId}
                  disabled={!canOperate || busy}
                  onPress={() => void handleSelectModel(modelId)}
                />
              ))}
            </View>
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title={m(msg("Calls & transcripts"))}>
        <SettingsSwitchRow
          label={m(msg("Show ended calls"))}
          value={includeEnded}
          disabled={busy}
          onValueChange={(next) => {
            setIncludeEnded(next);
            void refreshCalls(next);
          }}
        />
        <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
          {visibleCalls.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {isLoaded
                ? m(msg("No Meet calls found."))
                : m(msg("Tap Load calls to view active and recent calls."))}
            </Text>
          ) : (
            visibleCalls.map((call) => (
              <View key={call.id} className="gap-1.5 rounded-xl border border-border bg-card p-3">
                <Text className="text-sm font-medium text-foreground">
                  {`${call.code} · ${botNameById.get(call.agentId) ?? call.agentId}`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${call.status} · ${call.guestName} · ${call.modelId}`}
                </Text>
                {call.error ? <Text className="text-xs text-danger">{call.error}</Text> : null}
                <View className="flex-row flex-wrap gap-2 pt-1">
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg`Transcript (${{ count: call.transcript.length }})`)}
                    disabled={busy}
                    onPress={() => void handleRefreshCall(call.id)}
                  />
                  {call.status === "joining" ||
                  call.status === "waiting-admit" ||
                  call.status === "joined" ? (
                    <Button
                      size="compact"
                      tone="danger"
                      label={m(msg("Leave call"))}
                      disabled={!canOperate || busy}
                      onPress={() => void handleLeave(call)}
                    />
                  ) : null}
                </View>
              </View>
            ))
          )}
        </View>
      </SettingsSection>

      {activeSelectedCall ? (
        <SettingsSection title={m(msg`Transcript · ${{ code: activeSelectedCall.code }}`)}>
          <View className="gap-2 px-4 py-3">
            {activeSelectedCall.transcript.length === 0 ? (
              <Text className="text-xs text-foreground-muted">
                {m(msg("No transcript entries yet."))}
              </Text>
            ) : (
              activeSelectedCall.transcript.map((entry) => (
                <View key={entry.id} className="gap-0.5 border-b border-border-subtle pb-1.5">
                  <Text className="text-xs font-medium text-foreground">
                    {`${entry.speaker}${entry.isAgent ? ` · ${m(msg("Agent"))}` : ""}`}
                  </Text>
                  <Text className="text-xs text-foreground-muted">{entry.text}</Text>
                </View>
              ))
            )}
            <TextInput
              value={speakerDraft}
              onChangeText={setSpeakerDraft}
              placeholder={m(msg("Speaker (optional)"))}
              className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
            />
            <TextInput
              value={transcriptDraft}
              onChangeText={setTranscriptDraft}
              placeholder={m(msg("Append transcript note…"))}
              className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
            />
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Add note"))}
                disabled={!canOperate || busy || !transcriptDraft.trim()}
                onPress={() => void handleAppendTranscript()}
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Close"))}
                onPress={() => {
                  setSelectedCall(null);
                  void refreshModelSettings(null);
                }}
              />
            </View>
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}
