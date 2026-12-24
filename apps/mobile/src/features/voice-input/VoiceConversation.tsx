import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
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
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState, BackHandler, View } from "react-native";
import { WebView } from "react-native-webview";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useStableCallback } from "../../lib/useStableCallback";
import { appAtomRegistry } from "../../state/atom-registry";
import { botProjects } from "../../state/botProjects";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readAloudController } from "../read-aloud/playback";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import { voiceInputAtom } from "./VoiceInputProvider";
import {
  endOtherVoiceCalls,
  getOrCreateVoiceCallRuntime,
  isVoiceCallActiveForScope,
  registerShownVoiceCallScope,
  releaseIdleVoiceCallRuntime,
  voiceCallWebViewHostedAtom,
} from "./voiceCallStore";

function useEffectiveReadAloudSettings(environmentId: EnvironmentId) {
  const rawSettings = useReadAloudSettings();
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
  const m = useStableCallback(useMessages());
  const { session } = useAtomValue(voiceInputAtom);
  const focused = useIsFocused();
  const online = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (env) => env?.connection.phase == "connected",
  );
  const current = useStableCallback(() => ({ settings, send, scope }));
  const runtime = getOrCreateVoiceCallRuntime({
    environmentId,
    scope,
    threadId,
    currentInput: current,
    session,
    resolve: m,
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track whether this voice scope is on screen; preserve active calls for VoiceCallEdgeTab when navigating away.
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An offline server cannot receive a voice turn.
  useEffect(() => {
    call.connection(online);
    if (!online) live.end();
  }, [call, live, online]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native Back dismisses the account chooser; backgrounding releases the microphone.
  useEffect(() => {
    if (!open) return;
    const back =
      state.phase == "choosing"
        ? BackHandler.addEventListener("hardwareBackPress", () => {
            live.end();
            call.end();
            return true;
          })
        : null;
    const app = AppState.addEventListener("change", (next) => {
      if (
        next == "background" &&
        live.getSnapshot().phase != "choosing" &&
        session.getSnapshot().state.phase != "preparing"
      ) {
        live.end();
        call.end();
      }
    });
    return () => {
      app.remove();
      back?.remove();
    };
  }, [call, live, open, session, state.phase]);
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
  const hostedAtRoot = useAtomValue(voiceCallWebViewHostedAtom);
  const gt = useGT();
  const web = useRef<WebView<object>>(null);
  const { phase, muted } = state;
  if (phase == "choosing" && threadId) {
    const accounts =
      config?.providers.filter(
        (item) => item.driver == "codex" && item.enabled && item.status == "ready",
      ) ?? [];
    return (
      <View className="gap-2 rounded-2xl bg-sheet px-3 py-2">
        <AppText className="text-sm text-foreground">
          {accounts.length
            ? gt`GPT Live sends audio directly to OpenAI. Choose a Codex account to start.`
            : gt`No Codex account is ready for GPT Live.`}
        </AppText>
        {accounts.map((account) => (
          <Button
            key={account.instanceId}
            size="compact"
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
        <Button size="compact" tone="text" label={gt`Cancel`} onPress={live.end} />
      </View>
    );
  }
  const status =
    phase == "starting"
      ? gt`Connecting…`
      : phase == "failed"
        ? gt`Call ended`
        : phase == "offline"
          ? gt`Offline`
          : phase == "sending"
            ? gt`Transcribing`
            : phase == "thinking"
              ? gt`Thinking`
              : phase == "speaking"
                ? gt`Speaking`
                : muted
                  ? gt`Muted`
                  : gt`Listening`;
  return (
    <View className="gap-1 rounded-2xl bg-sheet px-3 py-2">
      {usesLive && phase != "failed" && !hostedAtRoot ? (
        <View className="absolute size-px" pointerEvents="none">
          <WebView<object>
            ref={web}
            source={{ html: LIVE_VOICE_DOCUMENT, baseUrl: LIVE_VOICE_ORIGIN }}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            originWhitelist={["*"]}
            onShouldStartLoadWithRequest={({ url }) =>
              url == LIVE_VOICE_ORIGIN || url == "about:blank"
            }
            onError={() => live.fail()}
            onContentProcessDidTerminate={() => live.fail()}
            onRenderProcessGone={() => live.fail()}
            onMessage={({ nativeEvent }) => {
              live.attach((message) =>
                web.current?.injectJavaScript(
                  `window.postMessage(${JSON.stringify(message)}, "*");true;`,
                ),
              );
              void live.receive(nativeEvent.data);
            }}
          />
        </View>
      ) : null}
      <AppText className="text-sm font-t3-medium text-foreground">{status}</AppText>
      {state.error || state.caption ? (
        <AppText className="text-sm text-foreground-muted" numberOfLines={3}>
          {state.error ?? state.caption}
        </AppText>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          size="compact"
          label={muted ? gt`Unmute` : gt`Mute`}
          onPress={active.toggleMute}
          disabled={phase == "sending" || phase == "failed" || phase == "starting"}
        />
        {phase == "speaking" || phase == "thinking" ? (
          <Button size="compact" label={gt`Interrupt`} onPress={active.interrupt} />
        ) : !usesLive && phase == "listening" && !muted ? (
          <Button size="compact" label={gt`Send now`} onPress={call.sendNow} />
        ) : null}
        <Button size="compact" tone="danger" label={gt`End call`} onPress={active.end} />
      </View>
    </View>
  );
}
