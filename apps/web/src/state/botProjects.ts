import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotUnreadMarker } from "@t3tools/contracts/openbot";
import type { OpenBotSidebarLayout } from "@t3tools/contracts/openbotChannels";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

const emptyMarkers: readonly OpenBotUnreadMarker[] = [];
const runsOpenBot = (presentation: EnvironmentPresentation) =>
  presentation.connection.phase === "connected" &&
  presentation.serverConfig?.environment.capabilities.openbotBots === true;

type BotsResult =
  ReturnType<typeof serverEnvironment.openbotBotsLive> extends Atom.Atom<infer R> ? R : never;
type ChannelsResult =
  ReturnType<typeof serverEnvironment.openbotChannelsLive> extends Atom.Atom<infer R> ? R : never;

export interface OpenBotEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly unreadMarkers: readonly OpenBotUnreadMarker[];
  readonly layout: OpenBotSidebarLayout | null;
  readonly canEditLayout: boolean;
  readonly bots: BotsResult;
  readonly channels: ChannelsResult;
}

/** Connected environments whose server runs OpenBot, in catalog order, with their live bots and channels. */
export const openBotEnvironmentsAtom = Atom.make((get): ReadonlyArray<OpenBotEnvironment> => {
  const next: OpenBotEnvironment[] = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    if (!runsOpenBot(presentation)) continue;
    next.push({
      environmentId,
      label: presentation.entry.target.label,
      unreadMarkers: AsyncResult.getOrElse(
        get(serverEnvironment.openbotUnread({ environmentId, input: {} })),
        () => emptyMarkers,
      ),
      layout: AsyncResult.getOrElse(
        get(serverEnvironment.openbotSidebarLayout({ environmentId, input: {} })),
        () => null,
      ),
      canEditLayout: get(serverEnvironment.changeOpenBotSidebar.permissionAtom(environmentId)),
      bots: get(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      channels: get(serverEnvironment.openbotChannelsLive({ environmentId, input: {} })),
    });
  }
  // Connection pushes recompute this; an unchanged list keeps its identity so the sidebar holds.
  const previous = Option.getOrNull(get.self<ReadonlyArray<OpenBotEnvironment>>());
  return previous !== null &&
    previous.length === next.length &&
    previous.every(
      (entry, index) =>
        entry.environmentId === next[index]!.environmentId &&
        entry.label === next[index]!.label &&
        entry.unreadMarkers === next[index]!.unreadMarkers &&
        entry.layout === next[index]!.layout &&
        entry.canEditLayout === next[index]!.canEditLayout &&
        entry.bots === next[index]!.bots &&
        entry.channels === next[index]!.channels,
    )
    ? previous
    : next;
}).pipe(Atom.withLabel("web-openbot-environments"));

export function useOpenBotEnvironments(): ReadonlyArray<OpenBotEnvironment> {
  return useAtomValue(openBotEnvironmentsAtom);
}

export function useProjectBot(environmentId: EnvironmentId, projectId: ProjectId | null) {
  return useAtomValue(openBotEnvironmentsAtom, (environments) => {
    const current = environments.find((entry) => entry.environmentId == environmentId);
    if (!current || !AsyncResult.isSuccess(current.bots)) return undefined;
    return current.bots.value.bots.find((bot) => bot.projectId == projectId);
  });
}

const sameKeys = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((key) => right.has(key));

/**
 * `environmentId:projectId` of every active bot on connected servers that run OpenBot. Those
 * projects belong to the sidebar's Bots tab; a removed bot's project is an ordinary one again.
 */
const botProjectKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const keys = new Set<string>();
  for (const environment of get(openBotEnvironmentsAtom)) {
    const listed = AsyncResult.getOrElse(environment.bots, () => null);
    for (const bot of listed?.bots ?? []) keys.add(`${environment.environmentId}:${bot.projectId}`);
  }
  const previous = Option.getOrNull(get.self<ReadonlySet<string>>());
  return previous !== null && sameKeys(previous, keys) ? previous : keys;
}).pipe(Atom.withLabel("web-openbot-bot-project-keys"));

export function useBotProjectKeys(): ReadonlySet<string> {
  return useAtomValue(botProjectKeysAtom);
}
