import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotMeetAction,
  OpenBotMeetCall,
  OpenBotMeetCallStatus,
  OpenBotMeetModelSettings,
} from "@t3tools/contracts/openbotMeet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function isActiveStatus(status: OpenBotMeetCallStatus): boolean {
  return status === "joining" || status === "waiting-admit" || status === "joined";
}

function formatTime(iso: string | null): string {
  if (!iso) return "-";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleTimeString();
}

export function BotMeet({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const meetLiveResult = useAtomValue(serverEnvironment.openbotMeet({ environmentId, input: {} }));
  const canManage = useAtomValue(serverEnvironment.openbotMeetAction.permissionAtom(environmentId));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const liveSnapshot = AsyncResult.getOrElse(meetLiveResult, () => null);

  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [calls, setCalls] = useState<readonly OpenBotMeetCall[]>([]);
  const [includeEnded, setIncludeEnded] = useState(true);
  const [modelSettings, setModelSettings] = useState<OpenBotMeetModelSettings | null>(null);
  const [customModelId, setCustomModelId] = useState("");
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [selectedCall, setSelectedCall] = useState<OpenBotMeetCall | null>(null);

  // Join call form
  const [joinAgentId, setJoinAgentId] = useState("");
  const [codeOrUrl, setCodeOrUrl] = useState("");
  const [guestName, setGuestName] = useState("");
  const [joinRev, setJoinRev] = useState(0);

  // Append transcript form
  const [txSpeaker, setTxSpeaker] = useState("");
  const [txText, setTxText] = useState("");
  const [txIsAgent, setTxIsAgent] = useState(false);
  const [txRev, setTxRev] = useState(0);

  const exec = async (input: OpenBotMeetAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMeetAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Meet")), res, m);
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

  const refreshAll = async (showEnded = includeEnded, modelCallId?: string | null) => {
    const targetCallId = modelCallId === undefined ? selectedCallId : modelCallId;
    const [callsRes, settingsRes] = await Promise.all([
      exec({ _tag: "listCalls", includeEnded: showEnded }),
      exec({ _tag: "getModelSettings", callId: targetCallId }),
    ]);
    if (callsRes && callsRes._tag === "calls") {
      setCalls(callsRes.calls);
      setModelSettings(callsRes.modelSettings);
      if (selectedCallId) {
        const updated = callsRes.calls.find((c) => c.id === selectedCallId);
        if (updated) setSelectedCall(updated);
      }
    }
    if (settingsRes && settingsRes._tag === "modelSettings") {
      setModelSettings(settingsRes.settings);
    }
    setLoaded(true);
  };

  const refreshCall = async (callId: string) => {
    const [callRes, settingsRes] = await Promise.all([
      exec({ _tag: "getCall", callId }),
      exec({ _tag: "getModelSettings", callId }),
    ]);
    if (callRes && callRes._tag === "call") {
      setSelectedCall(callRes.call);
      setCalls((prev) =>
        prev.map((entry) => (entry.id === callRes.call.id ? callRes.call : entry)),
      );
    }
    if (settingsRes && settingsRes._tag === "modelSettings") {
      setModelSettings(settingsRes.settings);
    }
  };

  useEffect(() => {
    let active = true;
    void Promise.all([
      runAtomCommand(appAtomRegistry, serverEnvironment.openbotMeetAction, {
        environmentId,
        input: { _tag: "listCalls", includeEnded: true },
      }),
      runAtomCommand(appAtomRegistry, serverEnvironment.openbotMeetAction, {
        environmentId,
        input: { _tag: "getModelSettings", callId: null },
      }),
    ]).then(([callsRes, settingsRes]) => {
      if (!active) return;
      if (callsRes._tag === "Success" && callsRes.value._tag === "calls") {
        setCalls(callsRes.value.calls);
        setModelSettings(callsRes.value.modelSettings);
      }
      if (settingsRes._tag === "Success" && settingsRes.value._tag === "modelSettings") {
        setModelSettings(settingsRes.value.settings);
      }
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [environmentId]);

  const visibleCalls = (() => {
    const base = liveSnapshot ? liveSnapshot.calls : calls;
    if (includeEnded) return base;
    return base.filter((call) => isActiveStatus(call.status));
  })();
  const effectiveModelSettings = modelSettings ?? liveSnapshot?.modelSettings ?? null;
  const activeSelectedCall = selectedCallId
    ? (liveSnapshot?.calls.find((call) => call.id === selectedCallId) ?? selectedCall)
    : selectedCall;
  const isLoaded = loaded || liveSnapshot !== null;

  const effectiveAgentId = bots.some((bot) => bot.id === joinAgentId)
    ? joinAgentId
    : (bots[0]?.id ?? "");

  const agentName = (agentId: string) => bots.find((bot) => bot.id === agentId)?.name ?? agentId;

  const statusLabel = (status: OpenBotMeetCallStatus) => {
    switch (status) {
      case "joining":
        return m(msg("Joining"));
      case "waiting-admit":
        return m(msg("Waiting to be admitted"));
      case "joined":
        return m(msg("In call"));
      case "ended":
        return m(msg("Ended"));
      case "declined":
        return m(msg("Declined"));
      case "failed":
        return m(msg("Failed"));
    }
  };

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
      setJoinRev((r) => r + 1);
      setSelectedCallId(res.call.id);
      setSelectedCall(res.call);
      await refreshAll(includeEnded, res.call.id);
    }
  };

  const handleLeave = async (callId: string) => {
    const res = await exec({ _tag: "leave", callId });
    if (res && res._tag === "call") {
      setSelectedCall(res.call);
      await refreshAll(includeEnded);
    }
  };

  const handleAppendTranscript = async () => {
    if (!activeSelectedCall || !txSpeaker.trim() || !txText.trim()) return;
    const res = await exec({
      _tag: "appendTranscript",
      callId: activeSelectedCall.id,
      speaker: txSpeaker.trim(),
      text: txText.trim(),
      isAgent: txIsAgent,
    });
    if (res && res._tag === "call") {
      setSelectedCall(res.call);
      setTxText("");
      setTxRev((r) => r + 1);
      setCalls((prev) => prev.map((entry) => (entry.id === res.call.id ? res.call : entry)));
    }
  };

  const handleSetModel = async (callId: string | null, modelId: string) => {
    const trimmed = modelId.trim();
    if (!trimmed) return;
    const res = await exec({ _tag: "setModelSettings", callId, modelId: trimmed });
    if (res && res._tag === "modelSettings") {
      setModelSettings(res.settings);
      setCustomModelId("");
      if (callId) await refreshCall(callId);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View layout={{ flex: 1, gap: 2 }}>
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Google Meet"))}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {isLoaded
                ? m(msg`${{ count: visibleCalls.length }} calls`)
                : m(msg("Loading calls…"))}
            </Text>
          </View>
          <View layout={{ flexDirection: "row", gap: 6 }}>
            <Button
              compact
              tone={includeEnded ? "primary" : "secondary"}
              disabled={busy}
              label={includeEnded ? m(msg("Showing ended")) : m(msg("Active only"))}
              onPress={() => {
                const next = !includeEnded;
                setIncludeEnded(next);
                void refreshAll(next);
              }}
            />
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("Refresh"))}
              onPress={() => void refreshAll(includeEnded)}
            />
          </View>
        </View>
      </View>

      {effectiveModelSettings ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Voice & transcription model"))}
          </Text>
          <Text color={theme.secondary} fontSize={12}>
            {`${m(msg("Current"))}: ${effectiveModelSettings.modelId} (${m(msg("Default"))}: ${effectiveModelSettings.defaultModelId})`}
          </Text>
          {canManage && effectiveModelSettings.available.length > 0 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {effectiveModelSettings.available.map((modelId) => (
                <Button
                  key={modelId}
                  compact
                  tone={effectiveModelSettings.modelId === modelId ? "primary" : "secondary"}
                  disabled={busy}
                  label={modelId}
                  onPress={() => void handleSetModel(selectedCallId, modelId)}
                />
              ))}
            </View>
          ) : null}
          {canManage ? (
            <View layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
              <TextInput
                defaultValue={customModelId}
                placeholder={m(msg("Custom model ID"))}
                onTextChanged={(e) => setCustomModelId(e.text)}
                layout={{ flex: 1, minHeight: 34 }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !customModelId.trim()}
                label={m(msg("Set"))}
                onPress={() => void handleSetModel(selectedCallId, customModelId)}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {canManage ? (
        <View
          key={`meet-join-${joinRev}`}
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Join Google Meet"))}
          </Text>
          {bots.length > 0 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {bots.map((bot) => (
                <Button
                  key={bot.id}
                  compact
                  tone={effectiveAgentId === bot.id ? "primary" : "secondary"}
                  label={bot.name}
                  onPress={() => setJoinAgentId(bot.id)}
                />
              ))}
            </View>
          ) : (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("Create a bot first to join meetings."))}
            </Text>
          )}
          <TextInput
            defaultValue={codeOrUrl}
            placeholder={m(msg("Meet code or URL (e.g. abc-defg-hij)"))}
            onTextChanged={(e) => setCodeOrUrl(e.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={guestName}
            placeholder={m(msg("Guest display name (optional)"))}
            onTextChanged={(e) => setGuestName(e.text)}
            layout={{ minHeight: 34 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !effectiveAgentId || !codeOrUrl.trim()}
            label={m(msg("Join call"))}
            onPress={() => void handleJoin()}
          />
        </View>
      ) : null}

      {activeSelectedCall ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1, gap: 2 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {`${activeSelectedCall.code} · ${statusLabel(activeSelectedCall.status)}`}
              </Text>
              <Text color={theme.secondary} fontSize={11}>
                {`${agentName(activeSelectedCall.agentId)} · ${activeSelectedCall.guestName} · ${activeSelectedCall.modelId}`}
              </Text>
            </View>
            <View layout={{ flexDirection: "row", gap: 6 }}>
              <Button
                compact
                tone="secondary"
                disabled={busy}
                label={m(msg("Sync"))}
                onPress={() => void refreshCall(activeSelectedCall.id)}
              />
              {canManage && isActiveStatus(activeSelectedCall.status) ? (
                <Button
                  compact
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Leave"))}
                  onPress={() => void handleLeave(activeSelectedCall.id)}
                />
              ) : null}
              <Button
                compact
                tone="secondary"
                label={m(msg("Close"))}
                onPress={() => {
                  setSelectedCallId(null);
                  setSelectedCall(null);
                  void refreshModelSettings(null);
                }}
              />
            </View>
          </View>

          {activeSelectedCall.error ? (
            <Text color={theme.danger} fontSize={12}>
              {activeSelectedCall.error}
            </Text>
          ) : null}

          <View layout={{ gap: 6 }}>
            <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
              {`${m(msg("Live transcript"))} (${activeSelectedCall.transcript.length})`}
            </Text>
            {activeSelectedCall.transcript.length === 0 ? (
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("No transcript lines yet."))}
              </Text>
            ) : (
              activeSelectedCall.transcript.slice(-40).map((entry) => (
                <View
                  key={entry.id}
                  layout={{ gap: 2, padding: 8 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <Text
                    color={entry.isAgent ? theme.primaryText : theme.foreground}
                    fontSize={11}
                    fontWeight="semibold"
                  >
                    {`${entry.speaker} · ${formatTime(entry.at)}`}
                  </Text>
                  <Text color={theme.foreground} fontSize={12} numberOfLines={0}>
                    {entry.text}
                  </Text>
                </View>
              ))
            )}
          </View>

          {canManage ? (
            <View key={`tx-${txRev}`} layout={{ gap: 6 }}>
              <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                {m(msg("Append transcript line"))}
              </Text>
              <TextInput
                defaultValue={txSpeaker}
                placeholder={m(msg("Speaker name"))}
                onTextChanged={(e) => setTxSpeaker(e.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={txText}
                placeholder={m(msg("Transcript text"))}
                onTextChanged={(e) => setTxText(e.text)}
                layout={{ minHeight: 34 }}
              />
              <View layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                <Button
                  compact
                  tone={txIsAgent ? "primary" : "secondary"}
                  label={txIsAgent ? m(msg("Agent")) : m(msg("Participant"))}
                  onPress={() => setTxIsAgent((prev) => !prev)}
                />
                <Button
                  compact
                  tone="primary"
                  disabled={busy || !txSpeaker.trim() || !txText.trim()}
                  label={m(msg("Append"))}
                  onPress={() => void handleAppendTranscript()}
                />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      <View layout={{ gap: 6 }}>
        <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
          {m(msg("Calls"))}
        </Text>
        {visibleCalls.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No Google Meet calls recorded."))}
          </Text>
        ) : (
          visibleCalls.map((call) => (
            <Pressable
              key={call.id}
              onPress={() => {
                setSelectedCallId(call.id);
                setSelectedCall(call);
                void refreshCall(call.id);
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: 10,
                }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text color={theme.foreground} fontSize={13} fontWeight="medium">
                    {`${call.code} · ${agentName(call.agentId)}`}
                  </Text>
                  <Text color={theme.secondary} fontSize={11}>
                    {`${statusLabel(call.status)} · ${call.transcript.length} ${m(msg("lines"))} · ${formatTime(call.joinedAt)}`}
                  </Text>
                </View>
                {canManage && isActiveStatus(call.status) ? (
                  <Button
                    compact
                    tone="danger"
                    disabled={busy}
                    label={m(msg("Leave"))}
                    onPress={() => void handleLeave(call.id)}
                  />
                ) : null}
              </View>
            </Pressable>
          ))
        )}
      </View>
    </View>
  );
}
