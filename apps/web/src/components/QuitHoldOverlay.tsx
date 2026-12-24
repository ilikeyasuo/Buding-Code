import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { isMacPlatform } from "../lib/utils";
import { MemberAvatar } from "./channels/ChannelAvatar";
import { usePanelEnvironments } from "./desktop/bots/activity";

const HOLD_HINT_LINGER_MS = 1200;
const MAX_AVATARS = 3;

type QuitHintMode = "hold" | "double-click";

interface RunningQuitBot {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}

let visibleMode: QuitHintMode | null = null;
let pressedMode: QuitHintMode = "hold";
let hideTimer: number | undefined;
const listeners = new Set<() => void>();
let stopBridge: (() => void) | null = null;

function setVisibleMode(next: QuitHintMode | null) {
  if (next === visibleMode) return;
  visibleMode = next;
  for (const listener of listeners) listener();
}

function subscribeQuitHint(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    stopBridge =
      window.desktopBridge?.onQuitShortcut((hint) => {
        window.clearTimeout(hideTimer);
        if (hint.state === "down") {
          pressedMode = hint.mode;
          setVisibleMode(hint.mode);
          return;
        }
        if (pressedMode === "double-click") {
          setVisibleMode(null);
          return;
        }
        hideTimer = window.setTimeout(() => setVisibleMode(null), HOLD_HINT_LINGER_MS);
      }) ?? null;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearTimeout(hideTimer);
    stopBridge?.();
    stopBridge = null;
    visibleMode = null;
  };
}

const readQuitHint = () => visibleMode;

function formatRunningBotsSentence(names: readonly string[], gt: ReturnType<typeof useGT>): string {
  if (names.length === 0) return "";
  if (names.length === 1) {
    return gt`${{ name: names[0]! }} is working`;
  }
  const last = names[names.length - 1]!;
  return gt`${{ names: names.slice(0, -1).join(", ") }} and ${{ last }} are working`;
}

function QuitHoldOverlayBody({ visibleMode }: { readonly visibleMode: QuitHintMode }) {
  const gt = useGT();
  const environments = usePanelEnvironments();

  const runningBots: RunningQuitBot[] = [];
  const seen = new Set<string>();
  for (const environment of environments) {
    for (const activity of environment.activities) {
      if (activity.mode !== "working") continue;
      const key = `${environment.environmentId}:${activity.bot.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      runningBots.push({
        key,
        environmentId: environment.environmentId,
        bot: activity.bot,
      });
    }
  }

  const shortcut = isMacPlatform(navigator.platform) ? "⌘Q" : "Ctrl+Q";
  const message =
    visibleMode === "hold"
      ? gt`Hold ${{ shortcut }} or press twice to quit`
      : gt`Press ${{ shortcut }} again to quit`;
  const workingSentence = formatRunningBotsSentence(
    runningBots.map((entry) => entry.bot.name),
    gt,
  );

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-[22%] z-[150] flex justify-center px-4"
    >
      <div className="flex max-w-xl items-center gap-4 rounded-full bg-foreground/95 px-7 py-3.5 text-background shadow-xl">
        {runningBots.length > 0 ? (
          <span className="flex shrink-0 items-center -space-x-2" aria-hidden="true">
            {runningBots.slice(0, MAX_AVATARS).map(({ key, environmentId, bot }) => (
              <span key={key} className="inline-flex rounded-full ring-2 ring-foreground">
                <MemberAvatar
                  id={bot.id}
                  name={bot.name}
                  environmentId={environmentId}
                  avatarUrl={bot.avatarUrl}
                  avatarSeed={bot.avatarSeed}
                  avatarHue={bot.avatarHue}
                  className="size-8"
                />
              </span>
            ))}
          </span>
        ) : null}
        <span className="flex min-w-0 flex-col">
          {workingSentence ? (
            <span className="truncate text-sm font-semibold text-background/85">
              {workingSentence}
            </span>
          ) : null}
          <span
            className={
              workingSentence
                ? "text-lg font-bold tracking-tight"
                : "text-2xl font-bold tracking-tight"
            }
          >
            {message}
          </span>
        </span>
      </div>
    </div>
  );
}

export function QuitHoldOverlay() {
  const visibleMode = useSyncExternalStore(subscribeQuitHint, readQuitHint, readQuitHint);
  if (!visibleMode) return null;
  return <QuitHoldOverlayBody visibleMode={visibleMode} />;
}
