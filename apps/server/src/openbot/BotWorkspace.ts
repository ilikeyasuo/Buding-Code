// oxlint-disable effecttsgo/node-builtin-import -- Recursive copy with atomic staging and verbatim symlink rewriting requires node:fs/promises and node:path.
// A bot's workspace is its T3 project root. Every CLI reads AGENTS.md there; Claude reads only
// CLAUDE.md, which points at AGENTS.md, so the bot's identity and rules reach every provider.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { folderInside, openBotIdentity } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export class BotWorkspaceError extends Schema.TaggedError<BotWorkspaceError>()(
  "BotWorkspaceError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not prepare the bot workspace at ${this.path}.`;
  }
}

const header = (name: string, title: string) => `# ${name}\n\n${openBotIdentity(name, title)}\n\n`;

// Leave a user's own introduction alone even if the reviewed title changes.
export function reviewedBotRules(
  text: string,
  previous: { name: string; title: string },
  name: string,
  title: string,
) {
  const before = header(previous.name, previous.title);
  return text.startsWith(before) ? header(name, title) + text.slice(before.length) : text;
}

const botRulesText = (
  identity: { readonly name: string; readonly title: string },
  duties: string,
) => {
  const body = duties.trim();
  return `${header(identity.name, identity.title)}## Duties\n\n${body.length > 0 ? `${body}\n` : ""}`;
};

/** Creates the workspace and its instruction files, leaving files that already exist alone. */
export const seedBotWorkspace = Effect.fn("BotWorkspace.seed")(function* (
  workspace: string,
  identity: { readonly name: string; readonly title: string },
  duties = "",
  copiedRules?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const failed = (cause: unknown) => new BotWorkspaceError({ path: workspace, cause });
  const writeMissing = Effect.fn("BotWorkspace.writeMissing")(function* (
    fileName: string,
    text: string,
  ) {
    const file = path.join(workspace, fileName);
    if (yield* fs.exists(file)) return;
    yield* fs.writeFileString(file, text);
  });
  yield* Effect.gen(function* () {
    yield* fs.makeDirectory(workspace, { recursive: true });
    yield* writeMissing(
      "AGENTS.md",
      copiedRules === undefined ? botRulesText(identity, duties) : copiedRules,
    );
    yield* writeMissing("CLAUDE.md", "@AGENTS.md\n");
  }).pipe(Effect.mapError(failed));
});

const rewriteInternalWorkspaceSymlinks = async (
  sourceRoot: string,
  stagedRoot: string,
  finalRoot: string,
): Promise<void> => {
  const canonicalSourceRoot = await NodeFSP.realpath(sourceRoot);
  const resolveInternalTarget = async (
    sourcePath: string,
    target: string,
  ): Promise<string | null> => {
    const resolvedSourceTarget = NodePath.resolve(NodePath.dirname(sourcePath), target);
    try {
      const realTarget = await NodeFSP.realpath(resolvedSourceTarget);
      if (!folderInside(canonicalSourceRoot, realTarget)) return null;
      return NodePath.join(finalRoot, NodePath.relative(canonicalSourceRoot, realTarget));
    } catch {
      if (!folderInside(sourceRoot, resolvedSourceTarget)) return null;
      return NodePath.join(finalRoot, NodePath.relative(sourceRoot, resolvedSourceTarget));
    }
  };
  const visit = async (stagedDir: string, sourceDir: string, finalDir: string): Promise<void> => {
    const entries = await NodeFSP.readdir(stagedDir, { withFileTypes: true });
    for (const entry of entries) {
      const stagedPath = NodePath.join(stagedDir, entry.name);
      const sourcePath = NodePath.join(sourceDir, entry.name);
      const finalPath = NodePath.join(finalDir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await NodeFSP.readlink(stagedPath);
        const finalTarget = await resolveInternalTarget(sourcePath, target);
        if (finalTarget === null) continue;
        const rewrittenTarget = NodePath.isAbsolute(target)
          ? finalTarget
          : NodePath.relative(NodePath.dirname(finalPath), finalTarget) || ".";
        await NodeFSP.rm(stagedPath);
        await NodeFSP.symlink(rewrittenTarget, stagedPath);
      } else if (entry.isDirectory()) {
        await visit(stagedPath, sourcePath, finalPath);
      }
    }
  };
  await visit(stagedRoot, sourceRoot, finalRoot);
};

/** OpenBot's atomic workspace copy: stage, rewrite internal symlinks to the new root, then rename. */
export const copyBotWorkspace = (from: string, to: string) =>
  Effect.tryPromise({
    try: async () => {
      const staged = `${to}.openbot-stage-${NodeCrypto.randomUUID()}`;
      await NodeFSP.mkdir(NodePath.dirname(to), { recursive: true });
      try {
        await NodeFSP.cp(from, staged, {
          recursive: true,
          dereference: false,
          errorOnExist: true,
          force: false,
          verbatimSymlinks: true,
        });
        await rewriteInternalWorkspaceSymlinks(from, staged, to);
        await NodeFSP.rename(staged, to);
      } catch (error) {
        await NodeFSP.rm(staged, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    },
    catch: (cause) => new BotWorkspaceError({ path: to, cause }),
  });
