import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

const sameKeys = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((key) => right.has(key));

/**
 * `environmentId:projectId` of every active bot on connected servers that run OpenBot. Those
 * projects belong to the sidebar's Channels tab; a removed bot's project is an ordinary one again.
 */
const botProjectKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const keys = new Set<string>();
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    if (
      presentation.connection.phase !== "connected" ||
      presentation.serverConfig?.environment.capabilities.openbotBots !== true
    ) {
      continue;
    }
    const listed = AsyncResult.getOrElse(
      get(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      () => null,
    );
    for (const bot of listed?.bots ?? []) keys.add(`${environmentId}:${bot.projectId}`);
  }
  // Connection pushes recompute this; an unchanged set keeps its identity so the sidebar holds.
  const previous = Option.getOrNull(get.self<ReadonlySet<string>>());
  return previous !== null && sameKeys(previous, keys) ? previous : keys;
}).pipe(Atom.withLabel("web-openbot-bot-project-keys"));

export function useBotProjectKeys(): ReadonlySet<string> {
  return useAtomValue(botProjectKeysAtom);
}
