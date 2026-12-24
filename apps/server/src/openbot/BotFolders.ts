import type { ProjectTrackedFolder } from "@t3tools/contracts/project";
import { folderInside } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { BotRegistry } from "./BotRegistry.ts";

export const makeBotFolders = Effect.fn("BotFolders.make")(function* (
  stateDir: string,
  bots: BotRegistry,
  memberFolders: (agentId: string) => readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const shared = path.join(stateDir, "openbot-shared");
  const stateRoot = yield* fs.realPath(stateDir).pipe(Effect.orDie);
  const sharedRoot = path.join(stateRoot, "openbot-shared");
  const ensureShared = fs.makeDirectory(shared, { recursive: true }).pipe(
    Effect.andThen(fs.realPath(shared)),
    Effect.map((real) => real == sharedRoot),
    Effect.orElseSucceed(() => false),
  );
  const directory = (target: string) =>
    fs.realPath(target).pipe(
      Effect.flatMap((real) =>
        fs.stat(real).pipe(Effect.map((info) => (info.type == "Directory" ? real : null))),
      ),
      Effect.orElseSucceed(() => null),
    );
  const overlaps = (a: string, b: string) => folderInside(a, b) || folderInside(b, a);
  const protectedRoots = (memberIds: readonly string[]) => {
    const roots = new Set([stateDir]);
    for (const id of memberIds) {
      const bot = bots.get(id);
      if (bot && bot.workspacePath.length > 0) roots.add(bot.workspacePath);
    }
    return Effect.forEach(roots, directory);
  };
  const isProtected = (target: string, roots: readonly (string | null)[]) =>
    path.parse(target).root == target ||
    roots.some((root) => root === null || overlaps(root, target));

  // Grants store the real path. A replacement symlink must never extend a grant to its target.
  const available = (target: string) =>
    directory(target).pipe(Effect.map((real) => real === target));
  const forProject = Effect.fn("BotFolders.forProject")(function* (projectId: string) {
    const bot = bots.forProject(projectId);
    // Removed bot projects must not inherit a stale copy of their last grants.
    if (!bot) return bots.hasRemovedProject(projectId) ? [] : undefined;
    const grants = new Set([...(bot.additionalFolders ?? []), ...memberFolders(bot.id)]);
    if (grants.size === 0) return [];
    const roots = yield* protectedRoots([bot.id]);
    const allowed = yield* Effect.filter(
      [...grants].filter((target) => !isProtected(target, roots)),
      available,
      { concurrency: 8 },
    );
    return allowed.map((target): ProjectTrackedFolder => ({
      path: target,
      name: path.basename(target),
    }));
  });
  return {
    sharedRoot,
    ensureShared,
    validWorkspace: (botId: string, cwd: string) =>
      directory(cwd).pipe(Effect.map((real) => real === path.join(stateRoot, "bots", botId))),
    directory,
    available,
    protected: (target: string, memberIds: readonly string[]) =>
      protectedRoots(memberIds).pipe(Effect.map((roots) => isProtected(target, roots))),
    forProject,
  };
});
