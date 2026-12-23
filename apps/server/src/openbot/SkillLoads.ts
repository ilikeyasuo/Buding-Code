import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pure synchronous skill path resolution.
import * as NodePath from "node:path";
import { agentProviderDescriptor, type OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

type OpenBotSqlConnection = OpenBotDatabase["connection"];

export const HOME_SKILL_FOLDER = ".agents/skills";
export const SKILL_LOAD_BYTES_PER_TOKEN = 4;
export const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/u;

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const PLUGIN_SKILL_NAME = /^(?=.{1,128}$)[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const OPENBOT_SKILL_PLUGINS = /^(?:openbot|agents):/u;
const SKILL_PATH = /^(?:.*[\\/])?skills[\\/]([^\\/]+)[\\/]SKILL\.md$/u;
const SKILL_FILE_IN_COMMAND =
  /(?<![^\s'"`;|&<>()=])(?:[^\s'"`;|&<>()]*[\\/])?skills[\\/]([^\\/\s'"`;|&<>()]+)[\\/]SKILL\.md(?![\w.])/gu;
const READ_COMMAND =
  /(?:^|[\s;&|('"])(?:cat|sed|head|tail|nl|bat|less|more|awk|type|Get-Content|gc)\s/u;
const SED_IN_PLACE = /(?:^|[\s;&|('"])sed\s(?:.*\s)?-(?:[A-Za-z]*i|-in-place)/u;

/** Matches OpenBot migration 0058 (`agent_usage_skill_loads`). */
export const AGENT_SKILL_LOADS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS agent_usage_skill_loads (
    agent_id TEXT NOT NULL,
    load_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    skill TEXT NOT NULL CHECK(length(skill) BETWEEN 1 AND 128),
    tokens INTEGER CHECK(tokens IS NULL OR tokens >= 0),
    estimated_cost_usd REAL CHECK(estimated_cost_usd IS NULL OR estimated_cost_usd >= 0),
    occurred_at TEXT NOT NULL,
    PRIMARY KEY(agent_id, load_id)
  );
  CREATE INDEX IF NOT EXISTS agent_usage_skill_loads_date ON agent_usage_skill_loads(agent_id, occurred_at);
  CREATE INDEX IF NOT EXISTS agent_usage_skill_loads_occurred ON agent_usage_skill_loads(occurred_at);
`;

const KNOWN_OPENBOT_PROVIDERS = new Set([
  "codex",
  "claude",
  "grok",
  "opencode",
  "antigravity",
  "cursor",
  "cline",
  "kimi",
  "devin",
  "copilot",
  "mistral",
  "pi",
  "muse",
  "inception",
  "deepseek",
  "openrouter",
  "hermes",
  "acp",
]);

export interface SkillLoad {
  readonly skill: string;
  readonly path: string | null;
}

export interface SkillLoadPlace {
  readonly cwd: string | null;
  readonly workspace: string | null;
  readonly provider: string;
  readonly homeDir?: string;
}

export interface SkillLoadSample {
  readonly agentId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly provider: string;
  readonly model: string;
  readonly skill: string;
  readonly tokens: number | null;
  readonly estimatedCostUsd?: number | null;
  readonly occurredAt?: string;
}

export interface SkillLoadRecord {
  readonly agentId: string;
  readonly loadId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly provider: string;
  readonly model: string;
  readonly skill: string;
  readonly tokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly occurredAt: string;
}

export interface SkillLoadQuery {
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly turnId?: string;
  readonly skill?: string;
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
}

export interface SkillLoadAnalyticsRow {
  readonly skill: string;
  readonly loads: number;
  readonly tokens: number;
  readonly estimatedCostUsd: number | null;
  readonly agents: number;
  readonly share: number;
}

export interface SkillLoadSummary {
  readonly totalLoads: number;
  readonly totalTokens: number;
  readonly totalEstimatedCostUsd: number | null;
  readonly skills: readonly SkillLoadAnalyticsRow[];
}

export class SkillLoadsError extends Schema.TaggedError<SkillLoadsError>()("SkillLoadsError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Skill load ${this.operation} failed.`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function getRecord(record: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = record[key];
  return isRecord(value) ? value : null;
}

export function homeSkillRoot(home = NodeOS.homedir()): string {
  return NodePath.join(home, HOME_SKILL_FOLDER);
}

export function shellCommand(item: Record<string, unknown>): string | null {
  const command = getString(item, "command");
  if (command) return command;
  const toolKind = getString(item, "toolKind");
  const name = item.type === "toolCall" ? getString(item, "name") : null;
  if (toolKind !== "execute" && name !== "Bash") return null;
  const input = getRecord(item, "arguments") ?? getRecord(item, "input");
  const value = input?.command ?? input?.cmd;
  if (typeof value === "string") return value;
  return Array.isArray(value) && value.every((entry): entry is string => typeof entry === "string")
    ? value.join(" ")
    : null;
}

export function shownFileCommands(line: string): string[] {
  return line
    .split(COMMAND_SEPARATOR)
    .filter((command) => READ_COMMAND.test(command) && !SED_IN_PLACE.test(command))
    .map((command) => command.split(">", 1)[0] ?? "");
}

export function skillLoads(item: unknown, filePaths: readonly unknown[] = []): SkillLoad[] {
  if (!isRecord(item)) return [];
  const status = getString(item, "status");
  if (status === "failed" || status === "declined") return [];

  const name = item.type === "toolCall" ? getString(item, "name") : null;
  if (name === "Skill") {
    const args = getRecord(item, "arguments") ?? getRecord(item, "input");
    const rawSkill = getString(item, "skill") ?? (args ? getString(args, "skill") : null) ?? "";
    const skill = rawSkill.replace(OPENBOT_SKILL_PLUGINS, "");
    return SKILL_NAME.test(skill) || PLUGIN_SKILL_NAME.test(skill) ? [{ skill, path: null }] : [];
  }

  const loads = new Map<string, SkillLoad>();
  const add = (skill: string, path: string) => {
    if (SKILL_NAME.test(skill) && !loads.has(skill)) {
      loads.set(skill, { skill, path });
    }
  };

  if (
    item.type === "commandExecution" ||
    name === "Bash" ||
    getString(item, "toolKind") === "execute"
  ) {
    for (const command of shownFileCommands(shellCommand(item) ?? "")) {
      for (const match of command.matchAll(SKILL_FILE_IN_COMMAND)) {
        add(match[1] ?? "", match[0]);
      }
    }
  } else if (
    name === "Read" ||
    (item.type === "toolCall" && getString(item, "toolKind") === "read")
  ) {
    const args = getRecord(item, "arguments") ?? getRecord(item, "input") ?? {};
    const paths = [...filePaths, ...Object.values(args)];
    for (const candidate of paths) {
      if (typeof candidate !== "string") continue;
      const match = SKILL_PATH.exec(candidate);
      if (match) add(match[1] ?? "", candidate);
    }
  }

  return [...loads.values()];
}

function providerSkillFolders(provider: string): readonly string[] {
  if (!KNOWN_OPENBOT_PROVIDERS.has(provider)) return [];
  return agentProviderDescriptor(provider as Parameters<typeof agentProviderDescriptor>[0])
    .skillFolders;
}

export function skillFileCandidates(load: SkillLoad, place: SkillLoadPlace): string[] {
  const home = place.homeDir ?? NodeOS.homedir();
  if (load.path !== null) {
    const resolved = load.path.startsWith("~/")
      ? NodePath.join(home, load.path.slice(2))
      : load.path;
    if (NodePath.isAbsolute(resolved)) return [resolved];
    const base = place.cwd ?? place.workspace;
    return base ? [NodePath.join(base, resolved)] : [];
  }
  if (load.skill.includes(":")) return [];
  const folders = providerSkillFolders(place.provider);
  return [
    ...(place.workspace
      ? folders.map((folder) =>
          NodePath.join(place.workspace ?? "", folder, load.skill, "SKILL.md"),
        )
      : []),
    NodePath.join(homeSkillRoot(home), load.skill, "SKILL.md"),
    NodePath.join(home, ".claude", "skills", load.skill, "SKILL.md"),
  ];
}

export const skillLoadTokens = Effect.fn("SkillLoads.tokens")(function* (
  load: SkillLoad,
  place: SkillLoadPlace,
): Effect.fn.Return<number | null, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  for (const file of skillFileCandidates(load, place)) {
    const info = yield* fs.stat(file).pipe(Effect.option);
    if (Option.isSome(info) && info.value.type === "File") {
      return Math.ceil(Number(info.value.size) / SKILL_LOAD_BYTES_PER_TOKEN);
    }
  }
  return null;
});

export function ensureSkillLoadsTable(db: OpenBotSqlConnection): void {
  db.exec(AGENT_SKILL_LOADS_SCHEMA_SQL);
}

export function recordSkillLoad(
  db: OpenBotSqlConnection,
  sample: SkillLoadSample,
  estimateInputCostUsd?: (input: {
    readonly provider: string;
    readonly model: string;
    readonly tokens: number;
    readonly occurredAt: string;
  }) => number | null,
): SkillLoadRecord {
  ensureSkillLoadsTable(db);
  const occurredAt = sample.occurredAt ?? DateTime.formatIso(DateTime.nowUnsafe());
  const loadId = JSON.stringify([sample.sessionId, sample.itemId, sample.skill]);
  const estimatedCostUsd =
    sample.estimatedCostUsd !== undefined
      ? sample.estimatedCostUsd
      : sample.tokens === null
        ? null
        : (estimateInputCostUsd?.({
            provider: sample.provider,
            model: sample.model,
            tokens: sample.tokens,
            occurredAt,
          }) ?? null);

  db.prepare(
    `INSERT OR IGNORE INTO agent_usage_skill_loads
     (agent_id, load_id, session_id, turn_id, provider, model, skill, tokens, estimated_cost_usd, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sample.agentId,
    loadId,
    sample.sessionId,
    sample.turnId,
    sample.provider,
    sample.model,
    sample.skill,
    sample.tokens,
    estimatedCostUsd,
    occurredAt,
  );

  return {
    agentId: sample.agentId,
    loadId,
    sessionId: sample.sessionId,
    turnId: sample.turnId,
    provider: sample.provider,
    model: sample.model,
    skill: sample.skill,
    tokens: sample.tokens,
    estimatedCostUsd,
    occurredAt,
  };
}

export interface RecordItemSkillLoadsInput {
  readonly db: OpenBotSqlConnection;
  readonly item: unknown;
  readonly filePaths?: readonly unknown[];
  readonly agentId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly provider: string;
  readonly model: string;
  readonly cwd: string | null;
  readonly workspace: string | null;
  readonly homeDir?: string;
  readonly occurredAt?: string;
  readonly estimateInputCostUsd?: (input: {
    readonly provider: string;
    readonly model: string;
    readonly tokens: number;
    readonly occurredAt: string;
  }) => number | null;
}

export const recordItemSkillLoads = Effect.fn("SkillLoads.recordItem")(function* (
  input: RecordItemSkillLoadsInput,
): Effect.fn.Return<
  {
    readonly records: readonly SkillLoadRecord[];
    readonly totalTokens: number;
  },
  SkillLoadsError,
  FileSystem.FileSystem
> {
  const detected = skillLoads(input.item, input.filePaths ?? []);
  if (detected.length === 0) {
    return { records: [], totalTokens: 0 };
  }
  const place: SkillLoadPlace = {
    cwd: input.cwd,
    workspace: input.workspace,
    provider: input.provider,
    ...(input.homeDir !== undefined ? { homeDir: input.homeDir } : {}),
  };
  const records: SkillLoadRecord[] = [];
  let totalTokens = 0;

  for (const load of detected) {
    const tokens = yield* skillLoadTokens(load, place);
    const recorded = yield* Effect.try({
      try: () =>
        recordSkillLoad(
          input.db,
          {
            agentId: input.agentId,
            sessionId: input.sessionId,
            turnId: input.turnId,
            itemId: input.itemId,
            provider: input.provider,
            model: input.model,
            skill: load.skill,
            tokens,
            ...(input.occurredAt !== undefined ? { occurredAt: input.occurredAt } : {}),
          },
          input.estimateInputCostUsd,
        ),
      catch: (cause) => new SkillLoadsError({ operation: "record", cause }),
    });
    records.push(recorded);
    if (tokens !== null) totalTokens += tokens;
  }

  return { records, totalTokens };
});

function buildWhereClause(query: SkillLoadQuery): {
  readonly sql: string;
  readonly params: Array<string | number>;
} {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (query.agentId !== undefined) {
    conditions.push("agent_id = ?");
    params.push(query.agentId);
  }
  if (query.sessionId !== undefined) {
    conditions.push("session_id = ?");
    params.push(query.sessionId);
  }
  if (query.turnId !== undefined) {
    conditions.push("turn_id = ?");
    params.push(query.turnId);
  }
  if (query.skill !== undefined) {
    conditions.push("skill = ?");
    params.push(query.skill);
  }
  if (query.since !== undefined) {
    conditions.push("occurred_at >= ?");
    params.push(query.since);
  }
  if (query.until !== undefined) {
    conditions.push("occurred_at <= ?");
    params.push(query.until);
  }
  return {
    sql: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
    params,
  };
}

export function listSkillLoads(
  db: OpenBotSqlConnection,
  query: SkillLoadQuery = {},
): SkillLoadRecord[] {
  ensureSkillLoadsTable(db);
  const { sql, params } = buildWhereClause(query);
  const limitSql = query.limit !== undefined ? " LIMIT ?" : "";
  if (query.limit !== undefined) params.push(query.limit);
  const rows = db
    .prepare(
      `SELECT agent_id, load_id, session_id, turn_id, provider, model, skill, tokens, estimated_cost_usd, occurred_at
       FROM agent_usage_skill_loads
       ${sql}
       ORDER BY occurred_at DESC, load_id ASC${limitSql}`,
    )
    .all(...params) as Array<{
    agent_id: string;
    load_id: string;
    session_id: string;
    turn_id: string;
    provider: string;
    model: string;
    skill: string;
    tokens: number | null;
    estimated_cost_usd: number | null;
    occurred_at: string;
  }>;
  return rows.map((row) => ({
    agentId: row.agent_id,
    loadId: row.load_id,
    sessionId: row.session_id,
    turnId: row.turn_id,
    provider: row.provider,
    model: row.model,
    skill: row.skill,
    tokens: row.tokens,
    estimatedCostUsd: row.estimated_cost_usd,
    occurredAt: row.occurred_at,
  }));
}

export function turnSkillLoadTokens(
  db: OpenBotSqlConnection,
  input: { readonly agentId: string; readonly turnId: string; readonly sessionId?: string },
): number {
  ensureSkillLoadsTable(db);
  const { sql, params } = buildWhereClause({
    agentId: input.agentId,
    turnId: input.turnId,
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
  });
  const row = db
    .prepare(`SELECT COALESCE(SUM(tokens), 0) AS total FROM agent_usage_skill_loads ${sql}`)
    .get(...params) as { total?: unknown } | undefined;
  return typeof row?.total === "number" ? row.total : 0;
}

export function summarizeSkillLoads(
  db: OpenBotSqlConnection,
  query: Omit<SkillLoadQuery, "limit"> = {},
): SkillLoadSummary {
  const rows = listSkillLoads(db, query);
  const bySkill = new Map<
    string,
    {
      loads: number;
      tokens: number;
      estimatedCostUsd: number | null;
      agents: Set<string>;
    }
  >();

  let totalLoads = 0;
  let totalTokens = 0;
  let totalEstimatedCostUsd: number | null = null;

  for (const row of rows) {
    totalLoads += 1;
    const tokens = row.tokens ?? 0;
    totalTokens += tokens;
    if (row.estimatedCostUsd !== null) {
      totalEstimatedCostUsd = (totalEstimatedCostUsd ?? 0) + row.estimatedCostUsd;
    }

    let entry = bySkill.get(row.skill);
    if (!entry) {
      entry = { loads: 0, tokens: 0, estimatedCostUsd: null, agents: new Set() };
      bySkill.set(row.skill, entry);
    }
    entry.loads += 1;
    entry.tokens += tokens;
    if (row.estimatedCostUsd !== null) {
      entry.estimatedCostUsd = (entry.estimatedCostUsd ?? 0) + row.estimatedCostUsd;
    }
    entry.agents.add(row.agentId);
  }

  const skills: SkillLoadAnalyticsRow[] = [...bySkill.entries()]
    .map(([skill, entry]) => ({
      skill,
      loads: entry.loads,
      tokens: entry.tokens,
      estimatedCostUsd: entry.estimatedCostUsd,
      agents: entry.agents.size,
      share: totalTokens > 0 ? entry.tokens / totalTokens : 0,
    }))
    .toSorted(
      (left, right) =>
        right.tokens - left.tokens ||
        right.loads - left.loads ||
        left.skill.localeCompare(right.skill),
    );

  return {
    totalLoads,
    totalTokens,
    totalEstimatedCostUsd,
    skills,
  };
}
