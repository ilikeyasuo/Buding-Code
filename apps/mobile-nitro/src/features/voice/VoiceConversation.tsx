import { useAtomValue } from "@effect/atom-react";
import {
  mobileVoiceDraft,
  receiveMobileVoiceDraft,
  type VoiceReplySource,
  LIVE_VOICE_DOCUMENT,
  LIVE_VOICE_ORIGIN,
  type ConversationInput,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { botProjects } from "../../state/botProjects.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { WebView } from "../../ui/WebView.tsx";
import { readAloudController } from "./ReadAloud.tsx";
import {
  endOtherVoiceCalls,
  getOrCreateVoiceCallRuntime,
  isVoiceCallActiveForScope,
  registerShownVoiceCallScope,
  releaseIdleVoiceCallRuntime,
} from "./voiceCallStore.ts";
import { globalVoiceSession } from "./voiceSession.ts";

function useEffectiveReadAloudSettings(environmentId: EnvironmentId) {
  const rawSettings = useAtomValue(preferencesAtom, (preferences) => preferences.readAloud);
  const extrasResult = useAtomValue(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  const serverReadReplies =
    AsyncResult.getOrElse(extrasResult, () => null)?.voiceAudio.readRepliesAloud === true;
  return serverReadReplies && (!rawSettings.readReplies || rawSettings.provider == "off")
    ? {
        ...rawSettings,
        readReplies: true,
        provider: rawSettings.provider == "off" ? ("system" as const) : rawSettings.provider,
      }
    : rawSettings;
}

export function useBotThread(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const settings = useEffectiveReadAloudSettings(environmentId);
  const enabled = settings.provider != "off" || settings.gptLive;
  return useAtomValue(
    botProjects(enabled && projectId ? environmentId : null),
    (bots) => bots?.some((bot) => bot.projectId == projectId) == true,
  );
}

export function useVoiceConversation(
  environmentId: EnvironmentId,
  scope: string,
  send: ConversationInput["send"],
  threadId?: ThreadId,
  draft = false,
) {
  const settings = useEffectiveReadAloudSettings(environmentId);
  const focused = useIsFocused();
  const online = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (env) => env?.connection.phase == "connected",
  );
  const input = useRef({ settings, send, scope });
  useLayoutEffect(() => {
    input.current = { settings, send, scope };
  });
  const [current] = useState(() => () => input.current);
  const runtime = getOrCreateVoiceCallRuntime({
    environmentId,
    scope,
    threadId,
    currentInput: current,
  });
  const { call, live } = runtime;
  const liveState = useSyncExternalStore(live.subscribe, live.getSnapshot);
  const phoneState = useSyncExternalStore(call.subscribe, call.getSnapshot);
  const usesLive = liveState.phase != "closed";
  const state = usesLive ? liveState : phoneState;
  const open = state.phase != "closed";
  const preferLive = settings.gptLive && threadId != null;
  const start = () => {
    endOtherVoiceCalls(scope);
    if (preferLive) {
      call.dictated(null, scope);
      readAloudController.stop();
      live.choose();
    } else call.start();
  };
  useEffect(() => {
    if (!focused) return;
    call.enter(scope);
    const unshow = registerShownVoiceCallScope(scope);
    const off =
      threadId && !draft
        ? receiveMobileVoiceDraft(appAtomRegistry, scope, call, live, Date.now)
        : undefined;
    return () => {
      off?.();
      unshow();
      if (live.getSnapshot().phase == "choosing") {
        live.end();
      }
      if (!isVoiceCallActiveForScope(scope)) {
        live.end();
        call.leave(scope);
        releaseIdleVoiceCallRuntime(scope);
      }
    };
  }, [call, draft, focused, live, scope, threadId]);
  useEffect(() => {
    call.connection(online);
    if (!online) live.end();
  }, [call, live, online]);
  useEffect(() => {
    if (!open) return;
    return onAppStateChange((next) => {
      if (
        next == "background" &&
        live.getSnapshot().phase != "choosing" &&
        globalVoiceSession.getSnapshot().state.phase != "preparing"
      ) {
        live.end();
        call.end();
      }
    });
  }, [call, live, open]);
  return {
    call,
    scope,
    live,
    state,
    open,
    start,
    promote(source?: VoiceReplySource) {
      if (source && !settings.readReplies) return;
      appAtomRegistry.set(mobileVoiceDraft, {
        scope,
        createdAt: Date.now(),
        action: source ?? (preferLive ? "gpt" : "phone"),
      });
    },
    usesLive,
    preferLive,
    environmentId,
    threadId,
    settings,
    available: online && focused && (settings.provider != "off" || preferLive),
  };
}

export function VoiceConversationBar(props: ReturnType<typeof useVoiceConversation>) {
  const { call, state, live, usesLive, environmentId, threadId, settings } = props;
  const active = usesLive ? live : call;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const resolve = useMessages();
  const theme = useTheme();
  const { phase, muted } = state;

  // In nitro-ui, WKWebView/Android WebView lives inside the screen's native view hierarchy,
  // so end the WebRTC live session cleanly if the hosting screen unmounts completely.
  useEffect(() => {
    if (!usesLive) return;
    return () => {
      if (live.getSnapshot().phase !== "closed") {
        live.end();
      }
    };
  }, [live, usesLive]);

  if (phase == "choosing" && threadId) {
    const accounts =
      config?.providers.filter(
        (item) => item.driver == "codex" && item.enabled && item.status == "ready",
      ) ?? [];
    return (
      <View
        layout={{ gap: 6, padding: 12 }}
        style={{ background: theme.groupedCard, cornerRadius: 16 }}
      >
        <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
          {accounts.length
            ? resolve(
                msg("GPT Live sends audio directly to OpenAI. Choose a Codex account to start."),
              )
            : resolve(msg("No Codex account is ready for GPT Live."))}
        </Text>
        {accounts.map((account) => (
          <Button
            key={account.instanceId}
            compact
            label={account.displayName ?? account.instanceId}
            onPress={() =>
              void live.start({
                environmentId,
                threadId,
                voice: settings.codexLiveVoice,
                providerInstanceId: account.instanceId,
              })
            }
          />
        ))}
        <Button compact tone="text" label={resolve(msg("Cancel"))} onPress={live.end} />
      </View>
    );
  }
  const status =
    phase == "starting"
      ? msg("Connecting…")
      : phase == "failed"
        ? msg("Call ended")
        : phase == "offline"
          ? msg("Offline")
          : phase == "sending"
            ? msg("Transcribing")
            : phase == "thinking"
              ? msg("Thinking")
              : phase == "speaking"
                ? msg("Speaking")
                : muted
                  ? msg("Muted")
                  : msg("Listening");
  return (
    <View
      layout={{ gap: 6, padding: 12 }}
      style={{ background: theme.groupedCard, cornerRadius: 16 }}
    >
      {usesLive && phase != "failed" ? (
        <WebView
          source={{ html: LIVE_VOICE_DOCUMENT, baseURL: LIVE_VOICE_ORIGIN }}
          allowedURLs={[LIVE_VOICE_ORIGIN]}
          layout={{ position: "absolute", width: 1, height: 1 }}
          ephemeral
          mediaPlaybackRequiresUserAction={false}
          onAttach={live.attach}
          onLoadError={() => live.fail()}
          onTerminate={() => live.fail()}
          onMessage={live.receive}
        />
      ) : null}
      <Text fontWeight="medium" fontSize={15} color={theme.foreground}>
        {resolve(status)}
      </Text>
      {state.error || state.caption ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={3}>
          {state.error ?? state.caption}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Button
          compact
          label={muted ? resolve(msg("Unmute")) : resolve(msg("Mute"))}
          onPress={active.toggleMute}
          disabled={phase == "sending" || phase == "failed" || phase == "starting"}
        />
        {phase == "speaking" || phase == "thinking" ? (
          <Button compact label={resolve(msg("Interrupt"))} onPress={active.interrupt} />
        ) : !usesLive && phase == "listening" && !muted ? (
          <Button compact label={resolve(msg("Send now"))} onPress={call.sendNow} />
        ) : null}
        <Button compact tone="danger" label={resolve(msg("End call"))} onPress={active.end} />
      </View>
    </View>
  );
}
