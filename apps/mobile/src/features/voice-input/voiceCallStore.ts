import { StackActions } from "@react-navigation/native";
import {
  createMobileLiveVoice,
  createTranscribedConversation,
  type ConversationInput,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { requestRecordingPermissionsAsync } from "expo-audio";
import * as SecureStore from "expo-secure-store";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { readAloudController } from "../read-aloud/playback";
import type { VoiceInputSession } from "./voiceInputSession";

type MessageResolver = Parameters<typeof createTranscribedConversation>[0]["resolve"];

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

export type VoiceCallTabSide = "left" | "right";

export interface VoiceCallTabPlace {
  readonly side: VoiceCallTabSide;
  readonly y: number;
  readonly ready: boolean;
}

export const activeVoiceCallAtom = Atom.make<ActiveVoiceCallSnapshot | null>(null).pipe(
  Atom.keepAlive,
);

export const shownVoiceCallScopesAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

export const voiceCallWebViewHostedAtom = Atom.make(false).pipe(Atom.keepAlive);

export const voiceCallTabPlaceAtom = Atom.make<VoiceCallTabPlace>({
  side: "right",
  y: 0.5,
  ready: false,
}).pipe(Atom.keepAlive);

const TAB_PLACE_KEY = "t3code.openbot.voice-call-tab.v1";
const STORE_OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const runtimes = new Map<string, VoiceCallRuntime>();
let activeScope: string | null = null;
let tabPlaceLoaded = false;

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
  readonly session: VoiceInputSession;
  readonly resolve: MessageResolver;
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
    session: options.session,
    player: readAloudController,
    canListenDuringPlayback: true,
    resolve: options.resolve,
    now: Date.now,
  });

  const live = createMobileLiveVoice({
    command: serverEnvironment.openBotVoiceLive,
    registry: appAtomRegistry,
    resolve: options.resolve,
    permission: async () => (await requestRecordingPermissionsAsync()).granted,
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
  if (!target || !rootNavigationRef.isReady()) return;
  switch (target.kind) {
    case "channel":
      rootNavigationRef.dispatch(
        StackActions.push("SettingsOpenBotChannel", {
          environmentId: target.environmentId,
          channelId: target.channelId,
        }),
      );
      return;
    case "bot":
      rootNavigationRef.dispatch(
        StackActions.push("SettingsOpenBotBot", {
          environmentId: target.environmentId,
          botId: target.botId,
        }),
      );
      return;
    case "thread":
      rootNavigationRef.dispatch(
        selectWorkspaceDetail({
          name: "Thread",
          params: {
            environmentId: String(target.environmentId),
            threadId: String(target.threadId),
          },
        }),
      );
      return;
  }
}

export function loadVoiceCallTabPlace(): void {
  if (tabPlaceLoaded) return;
  tabPlaceLoaded = true;
  try {
    const raw = SecureStore.getItem(TAB_PLACE_KEY, STORE_OPTIONS);
    if (!raw) {
      appAtomRegistry.set(voiceCallTabPlaceAtom, {
        ...appAtomRegistry.get(voiceCallTabPlaceAtom),
        ready: true,
      });
      return;
    }
    const parsed = JSON.parse(raw) as { readonly side?: unknown; readonly y?: unknown };
    const side: VoiceCallTabSide =
      parsed.side === "left" || parsed.side === "right" ? parsed.side : "right";
    const y =
      typeof parsed.y === "number" && Number.isFinite(parsed.y)
        ? Math.min(1, Math.max(0, parsed.y))
        : 0.5;
    appAtomRegistry.set(voiceCallTabPlaceAtom, { side, y, ready: true });
  } catch {
    appAtomRegistry.set(voiceCallTabPlaceAtom, {
      ...appAtomRegistry.get(voiceCallTabPlaceAtom),
      ready: true,
    });
  }
}

export function saveVoiceCallTabPlace(side: VoiceCallTabSide, y: number): void {
  const clamped = Math.min(1, Math.max(0, y));
  appAtomRegistry.set(voiceCallTabPlaceAtom, { side, y: clamped, ready: true });
  try {
    SecureStore.setItem(TAB_PLACE_KEY, JSON.stringify({ side, y: clamped }), STORE_OPTIONS);
  } catch {
    // Non-fatal: placement persists on a best-effort basis.
  }
}
