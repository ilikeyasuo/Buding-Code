// oxlint-disable effecttsgo/node-builtin-import -- Recursive copy preserving verbatim symlinks requires node:fs/promises cp.
// A bot's workspace is its T3 project root. Every CLI reads AGENTS.md there; Claude reads only
// CLAUDE.md, which points at AGENTS.md, so the bot's identity and rules reach every provider.
import * as NodeFSP from "node:fs/promises";

import { openBotIdentity } from "@t3tools/openbot-vendor";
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

/** OpenBot's copy: every file of the source workspace, links kept as written. */
export const copyBotWorkspace = (from: string, to: string) =>
  Effect.tryPromise({
    try: () =>
      NodeFSP.cp(from, to, {
        recursive: true,
        dereference: false,
        errorOnExist: true,
        force: false,
        verbatimSymlinks: true,
      }),
    catch: (cause) => new BotWorkspaceError({ path: to, cause }),
  });
