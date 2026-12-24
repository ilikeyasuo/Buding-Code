import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { hideVoicePill, showVoicePill } from "../../ui/uikit.ts";
import {
  activeVoiceCallAtom,
  openVoiceCallTarget,
  shownVoiceCallScopesAtom,
  type ActiveVoiceCallSnapshot,
  type VoiceCallPhase,
} from "./voiceCallStore.ts";

const NULL_THREAD_ATOM = Atom.make<EnvironmentThreadShell | null>(null).pipe(Atom.keepAlive);

function elapsedText(milliseconds: number): string {
  const total = Math.floor(milliseconds / 1_000);
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

function phaseLabel(
  phase: VoiceCallPhase,
  muted: boolean,
  m: ReturnType<typeof useMessages>,
): string {
  switch (phase) {
    case "starting":
      return m(msg("Connecting…"));
    case "failed":
      return m(msg("Call ended"));
    case "offline":
      return m(msg("Offline"));
    case "sending":
      return m(msg("Transcribing"));
    case "thinking":
      return m(msg("Thinking"));
    case "speaking":
      return m(msg("Speaking"));
    case "listening":
    case "choosing":
      return muted ? m(msg("Muted")) : m(msg("Listening"));
  }
}

export function useVoiceCallEdgeTabVisible(): boolean {
  const activeCall = useAtomValue(activeVoiceCallAtom);
  const shownScopes = useAtomValue(shownVoiceCallScopesAtom);
  return Boolean(
    activeCall &&
    activeCall.phase !== "choosing" &&
    activeCall.phase !== "failed" &&
    !shownScopes.includes(activeCall.scope),
  );
}

/**
 * Floating native edge pill shown above all tabs and pushed screens while an OpenBot voice call
 * continues away from its originating bot or channel. Tapping returns to the call; cancel hangs up.
 */
export function VoiceCallEdgeTab() {
  const activeCall = useAtomValue(activeVoiceCallAtom);
  const shownScopes = useAtomValue(shownVoiceCallScopesAtom);
  const visible = Boolean(
    activeCall &&
    activeCall.phase !== "choosing" &&
    activeCall.phase !== "failed" &&
    !shownScopes.includes(activeCall.scope),
  );

  if (!activeCall) return null;
  return <ActiveVoiceCallEdgeHost call={activeCall} visible={visible} />;
}

function ActiveVoiceCallEdgeHost({
  call,
  visible,
}: {
  readonly call: ActiveVoiceCallSnapshot;
  readonly visible: boolean;
}) {
  const m = useMessages();
  const shownRef = useRef(false);
  const [now, setNow] = useState(Date.now);

  const online = useAtomValue(
    environmentPresentations.presentationAtom(call.environmentId),
    (env) => env?.connection.phase == "connected",
  );
  const channels = AsyncResult.getOrElse(
    useAtomValue(
      serverEnvironment.openbotChannelsLive({ environmentId: call.environmentId, input: {} }),
    ),
    () => null,
  )?.channels;
  const bots = AsyncResult.getOrElse(
    useAtomValue(
      serverEnvironment.openbotBotsLive({ environmentId: call.environmentId, input: {} }),
    ),
    () => null,
  )?.bots;
  const target = call.target;
  const threadShell = useAtomValue(
    target?.kind === "thread"
      ? environmentThreadShells.threadShellAtom({
          environmentId: target.environmentId,
          threadId: target.threadId,
        })
      : NULL_THREAD_ATOM,
  );

  const name = (() => {
    if (target?.kind === "channel") {
      const channel = channels?.find((entry) => entry.id === target.channelId);
      return channel ? `#${channel.name}` : m(msg("Channel"));
    }
    if (target?.kind === "bot") {
      const bot = bots?.find((entry) => entry.id === target.botId);
      return bot?.name ?? m(msg("Bot"));
    }
    return threadShell?.title || m(msg("Voice call"));
  })();

  useEffect(() => {
    if (!online && call.usesLive) {
      call.live.end();
    }
  }, [online, call]);

  useEffect(() => {
    return onAppStateChange((next) => {
      if (next === "background" && call.phase !== "choosing") {
        call.end();
      }
    });
  }, [call]);

  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [visible]);

  const statusLabel = phaseLabel(call.phase, call.muted, m);
  const elapsed = elapsedText(Math.max(0, now - call.startedAt));
  const pillPhase =
    call.phase === "starting" || call.phase === "sending" ? "transcribing" : "recording";

  useEffect(() => {
    if (!visible) {
      if (shownRef.current) {
        shownRef.current = false;
        hideVoicePill();
      }
      return;
    }
    shownRef.current = true;
    showVoicePill({
      phase: pillPhase,
      label: `${name} · ${statusLabel}`,
      statusLabel,
      elapsedText: elapsed,
      retryable: false,
      onCancel: () => call.end(),
      onStop: () => openVoiceCallTarget(call.target),
      onRetry: () => call.toggleMute(),
    });
  }, [visible, pillPhase, name, statusLabel, elapsed, call]);

  useEffect(
    () => () => {
      if (shownRef.current) {
        shownRef.current = false;
        hideVoicePill();
      }
    },
    [],
  );

  return null;
}
