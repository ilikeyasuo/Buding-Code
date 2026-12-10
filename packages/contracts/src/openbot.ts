import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const OPENBOT_BOT_NAME_MAX_LENGTH = 80;
export const OPENBOT_BOT_TITLE_MAX_LENGTH = 120;
/** OpenBot's limit on a bot's instruction file, in characters. */
export const OPENBOT_INSTRUCTIONS_MAX_LENGTH = 32_000;

const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_BOT_NAME_MAX_LENGTH));
const BotTitle = Schema.String.check(Schema.isMaxLength(OPENBOT_BOT_TITLE_MAX_LENGTH));

/** A persistent bot. Its model and permissions are its project's settings. */
export const OpenBotBot = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  title: Schema.String,
  projectId: ProjectId,
  workspacePath: Schema.String,
  modelSelection: Schema.NullOr(ModelSelection),
  runtimeMode: RuntimeMode,
});
export type OpenBotBot = typeof OpenBotBot.Type;

/** A bot set aside by Remove. Its project and rules file stay, so Restore brings it back. */
export const OpenBotRemovedBot = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  title: Schema.String,
  projectId: ProjectId,
});
export type OpenBotRemovedBot = typeof OpenBotRemovedBot.Type;

export const OpenBotBotList = Schema.Struct({
  bots: Schema.Array(OpenBotBot),
  removed: Schema.Array(OpenBotRemovedBot),
});
export type OpenBotBotList = typeof OpenBotBotList.Type;

export const OpenBotBotCreateInput = Schema.Struct({
  name: BotName,
  title: Schema.optional(BotTitle),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  /** What the bot is for, written under the Duties heading of its new rules file. */
  duties: Schema.optional(Schema.String.check(Schema.isMaxLength(OPENBOT_INSTRUCTIONS_MAX_LENGTH))),
});
export type OpenBotBotCreateInput = typeof OpenBotBotCreateInput.Type;

export const OpenBotBotUpdateInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  name: Schema.optional(BotName),
  title: Schema.optional(BotTitle),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
});
export type OpenBotBotUpdateInput = typeof OpenBotBotUpdateInput.Type;

export const OpenBotBotRef = Schema.Struct({ botId: TrimmedNonEmptyString });
export type OpenBotBotRef = typeof OpenBotBotRef.Type;

/** The bot's AGENTS.md (or CLAUDE.md when only that exists), as OpenBot's editor reads it. */
export const OpenBotInstructions = Schema.Struct({
  fileName: Schema.Literals(["AGENTS.md", "CLAUDE.md"]),
  exists: Schema.Boolean,
  text: Schema.String,
});
export type OpenBotInstructions = typeof OpenBotInstructions.Type;

/** `expected` is the text the editor loaded; a file changed since then is not overwritten. */
export const OpenBotInstructionsSaveInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  text: Schema.String.check(Schema.isMaxLength(OPENBOT_INSTRUCTIONS_MAX_LENGTH)),
  expected: Schema.String,
});
export type OpenBotInstructionsSaveInput = typeof OpenBotInstructionsSaveInput.Type;

export const OpenBotBotErrorReason = Schema.Literals([
  "not-found",
  "changed",
  "too-large",
  "outside",
  "failed",
]);
export type OpenBotBotErrorReason = typeof OpenBotBotErrorReason.Type;

export class OpenBotBotError extends Schema.TaggedError<OpenBotBotError>()("OpenBotBotError", {
  reason: OpenBotBotErrorReason,
  message: Schema.String,
}) {}
