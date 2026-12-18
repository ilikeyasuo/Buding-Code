import * as Schema from "effect/Schema";

export const T3ImportCategorySummary = Schema.Struct({
  available: Schema.Boolean,
  itemCount: Schema.Number,
});
export type T3ImportCategorySummary = typeof T3ImportCategorySummary.Type;

export const T3ImportStatus = Schema.Struct({
  /** True when a distinct `~/.t3/userdata` directory exists with importable data. */
  available: Schema.Boolean,
  sourceDir: Schema.String,
  targetDir: Schema.String,
  alreadyImported: Schema.Boolean,
  dismissed: Schema.Boolean,
  /** True when the current Bud Code install has no prior settings or bots yet. */
  targetIsFresh: Schema.Boolean,
  categories: Schema.Struct({
    settings: T3ImportCategorySummary,
    history: T3ImportCategorySummary,
    bots: T3ImportCategorySummary,
  }),
});
export type T3ImportStatus = typeof T3ImportStatus.Type;

export const T3ImportInput = Schema.Struct({
  includeSettings: Schema.Boolean,
  includeHistory: Schema.Boolean,
  includeBots: Schema.Boolean,
});
export type T3ImportInput = typeof T3ImportInput.Type;

export const T3ImportResult = Schema.Struct({
  importedItems: Schema.Array(Schema.String),
  backupDir: Schema.NullOr(Schema.String),
  requiresRestart: Schema.Boolean,
  autoRestarting: Schema.optionalKey(Schema.Boolean),
});
export type T3ImportResult = typeof T3ImportResult.Type;

export class T3ImportError extends Schema.TaggedError<T3ImportError>()("T3ImportError", {
  message: Schema.String,
}) {}
