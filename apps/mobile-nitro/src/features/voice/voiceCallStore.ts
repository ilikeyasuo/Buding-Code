import {
  createMobileLiveVoice,
  createTranscribedConversation,
  type ConversationInput,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { m } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { getNativeVoice } from "../../state/voice.ts";
import { readAloudController } from "./ReadAloud.tsx";
import { globalVoiceSession } from "./voiceSession.ts";

export type VoiceCallTarget =
  | {
      readonly kind: "channel";
      readonly environmentId: EnvironmentId;
      readonly channelId: string;
    }
  | {
      readonly kind: "bot";
      readonly environmentId: EnvironmentId;
      readonly botId: string;
    }
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    };

export type VoiceCallPhase =
  | "choosing"
  | "starting"
  | "listening"
  | "sending"
  | "thinking"
  | "speaking"
  | "offline"
  | "failed";

export interface ActiveVoiceCallSnapshot {
  readonly scope: string;
  readonly environmentId: EnvironmentId;
  readonly target: VoiceCallTarget | null;
  readonly startedAt: number;
  readonly usesLive: boolean;
  readonly phase: VoiceCallPhase;
  readonly muted: boolean;
  readonly caption: string;
  readonly error: string | null;
  readonly live: ReturnType<typeof createMobileLiveVoice>;
  readonly toggleMute: () => void;
  readonly interrupt: () => void;
  readonly end: () => void;
}

export interface VoiceCallRuntime {
  readonly scope: string;
  readonly environmentId: EnvironmentId;
  readonly target: VoiceCallTarget | null;
  readonly call: ReturnType<typeof createTranscribedConversation>;
  readonly live: ReturnType<typeof createMobileLiveVoice>;
  currentInput: () => ConversationInput;
  startedAt: number | null;
  dispose: () => void;
}

export const activeVoiceCallAtom = Atom.make<ActiveVoiceCallSnapshot | null>(null).pipe(
  Atom.keepAlive,
);

export const shownVoiceCallScopesAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

const runtimes = new Map<string, VoiceCallRuntime>();
let activeScope: string | null = null;

function parseVoiceCallTarget(
  environmentId: EnvironmentId,
  scope: string,
  threadId?: ThreadId,
): VoiceCallTarget | null {
  const channelPrefix = `${environmentId}:openbot-channel:`;
  if (scope.startsWith(channelPrefix)) {
    const channelId = scope.slice(channelPrefix.length).replace(/:$/, "");
    if (channelId) {
      return { kind: "channel", environmentId, channelId };
    }
  }
  const botPrefix = `${environmentId}:openbot-bot:`;
  if (scope.startsWith(botPrefix)) {
    const botId = scope.slice(botPrefix.length).replace(/:$/, "");
    if (botId && botId !== "new") {
      return { kind: "bot", environmentId, botId };
    }
  }
  if (threadId != null) {
    return { kind: "thread", environmentId, threadId };
  }
  return null;
}

function syncRuntimeSnapshot(runtime: VoiceCallRuntime): void {
  const liveState = runtime.live.getSnapshot();
  const phoneState = runtime.call.getSnapshot();
  const usesLive = liveState.phase !== "closed";
  const state = usesLive ? liveState : phoneState;
  const open = state.phase !== "closed";

  if (!open) {
    runtime.startedAt = null;
    if (activeScope === runtime.scope) {
      activeScope = null;
      appAtomRegistry.set(activeVoiceCallAtom, null);
    }
    return;
  }

  runtime.startedAt ??= Date.now();
  activeScope = runtime.scope;
  const active = usesLive ? runtime.live : runtime.call;
  appAtomRegistry.set(activeVoiceCallAtom, {
    scope: runtime.scope,
    environmentId: runtime.environmentId,
    target: runtime.target,
    startedAt: runtime.startedAt,
    usesLive,
    phase: state.phase,
    muted: state.muted,
    caption: state.caption,
    error: state.error,
    live: runtime.live,
    toggleMute: active.toggleMute,
    interrupt: active.interrupt,
    end: () => {
      runtime.live.end();
      runtime.call.end();
    },
  });
}

export function endOtherVoiceCalls(exceptScope: string): void {
  for (const [scope, runtime] of runtimes) {
    if (scope === exceptScope) continue;
    if (
      runtime.live.getSnapshot().phase !== "closed" ||
      runtime.call.getSnapshot().phase !== "closed"
    ) {
      runtime.live.end();
      runtime.call.end();
    }
  }
}

export function getOrCreateVoiceCallRuntime(options: {
  readonly environmentId: EnvironmentId;
  readonly scope: string;
  readonly threadId?: ThreadId;
  readonly currentInput: () => ConversationInput;
}): VoiceCallRuntime {
  const existing = runtimes.get(options.scope);
  if (existing) {
    existing.currentInput = options.currentInput;
    return existing;
  }

  const target = parseVoiceCallTarget(options.environmentId, options.scope, options.threadId);
  let runtime: VoiceCallRuntime;

  const call = createTranscribedConversation({
    current: () => runtime.currentInput(),
    registry: appAtomRegistry,
    session: globalVoiceSession,
    player: readAloudController,
    canListenDuringPlayback: true,
    resolve: m,
    now: Date.now,
  });

  const live = createMobileLiveVoice({
    command: serverEnvironment.openBotVoiceLive,
    registry: appAtomRegistry,
    resolve: m,
    permission: async () => getNativeVoice().requestMicrophonePermission(),
  });

  const offLive = live.subscribe(() => syncRuntimeSnapshot(runtime));
  const offCall = call.subscribe(() => syncRuntimeSnapshot(runtime));

  runtime = {
    scope: options.scope,
    environmentId: options.environmentId,
    target,
    call,
    live,
    currentInput: options.currentInput,
    startedAt: null,
    dispose: () => {
      offLive();
      offCall();
    },
  };

  runtimes.set(options.scope, runtime);
  return runtime;
}

export function releaseIdleVoiceCallRuntime(scope: string): void {
  const runtime = runtimes.get(scope);
  if (!runtime) return;
  const livePhase = runtime.live.getSnapshot().phase;
  const callPhase = runtime.call.getSnapshot().phase;
  if (livePhase !== "closed" || callPhase !== "closed") return;
  runtime.dispose();
  runtimes.delete(scope);
}

export function isVoiceCallActiveForScope(scope: string): boolean {
  const runtime = runtimes.get(scope);
  if (!runtime) return false;
  const livePhase = runtime.live.getSnapshot().phase;
  const callPhase = runtime.call.getSnapshot().phase;
  return (
    (livePhase !== "closed" && livePhase !== "choosing" && livePhase !== "failed") ||
    callPhase !== "closed"
  );
}

export function registerShownVoiceCallScope(scope: string): () => void {
  const prev = appAtomRegistry.get(shownVoiceCallScopesAtom);
  appAtomRegistry.set(shownVoiceCallScopesAtom, [...prev, scope]);
  return () => {
    const current = appAtomRegistry.get(shownVoiceCallScopesAtom);
    const index = current.indexOf(scope);
    if (index < 0) return;
    appAtomRegistry.set(
      shownVoiceCallScopesAtom,
      current.filter((_, position) => position !== index),
    );
  };
}

export function openVoiceCallTarget(target: VoiceCallTarget | null): void {
  if (!target) return;
  switch (target.kind) {
    case "channel":
      openAppLink({
        kind: "openbot-channel",
        environmentId: String(target.environmentId),
        channelId: target.channelId,
      });
      return;
    case "bot":
      openAppLink({
        kind: "openbot-bot",
        environmentId: String(target.environmentId),
        botId: target.botId,
      });
      return;
    case "thread":
      openAppLink({
        kind: "thread",
        environmentId: String(target.environmentId),
        threadId: String(target.threadId),
      });
      return;
  }
}
