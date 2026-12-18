// oxlint-disable effecttsgo/node-builtin-import -- Read-only SQLite lookups against openbot.db and statev2.sqlite for bot usage attribution.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export interface BotAttributionInfo {
  readonly botId: string;
  readonly botName: string;
  readonly avatarHue: number | null;
  readonly projectId: string;
  readonly workspacePath: string;
}

export interface BotAttributionSnapshot {
  readonly bots: readonly BotAttributionInfo[];
  readonly activeChannels: number;
  readonly resolveBot: (sessionId: string, filePath?: string) => BotAttributionInfo | undefined;
}

const EMPTY_SNAPSHOT: BotAttributionSnapshot = {
  bots: [],
  activeChannels: 0,
  resolveBot: () => undefined,
};

function normalizePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  const resolved = NodePath.resolve(trimmed);
  return resolved.length > 1 ? resolved.replace(/[/\\]+$/, "") : resolved;
}

function claudeProjectSlug(workspacePath: string): string {
  return workspacePath.replace(/[^A-Za-z0-9]/g, "-");
}

function piProjectSlug(workspacePath: string): string {
  return `--${workspacePath.replace(/^[/\\]+/, "").replace(/[/\\:]/g, "-")}--`;
}

function isWithinPath(filePath: string, root: string): boolean {
  if (root.length === 0) return false;
  const relative = NodePath.relative(root, filePath);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

function extractResumeCursorSessionIds(raw: string | null): readonly string[] {
  if (raw === null || raw.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const found: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 3 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (
        typeof entry === "string" &&
        entry.trim().length > 0 &&
        (key === "sessionId" ||
          key === "threadId" ||
          key === "claudeSessionId" ||
          key === "codexThreadId" ||
          key === "conversationId" ||
          key === "providerSessionId" ||
          key === "nativeId")
      ) {
        found.push(entry.trim());
      } else if (typeof entry === "object" && entry !== null) {
        visit(entry, depth + 1);
      }
    }
  };
  visit(parsed, 0);
  return found;
}

function openReadOnlySqlite(filePath: string): NodeSqlite.DatabaseSync | null {
  if (!NodeFS.existsSync(filePath)) return null;
  try {
    return new NodeSqlite.DatabaseSync(filePath, { readOnly: true });
  } catch {
    return null;
  }
}

function safeAll<Row extends Record<string, unknown>>(
  db: NodeSqlite.DatabaseSync,
  sql: string,
): readonly Row[] {
  try {
    return db.prepare(sql).all() as Row[];
  } catch {
    return [];
  }
}

function parseBotRow(id: string, botJson: string, stateDir: string): BotAttributionInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(botJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record["removedAt"] !== undefined && record["removedAt"] !== null) return null;
  const botId =
    typeof record["id"] === "string" && record["id"].trim().length > 0
      ? record["id"].trim()
      : id.trim();
  const botName =
    typeof record["name"] === "string" && record["name"].trim().length > 0
      ? record["name"].trim()
      : botId;
  if (botId.length === 0 || botName.length === 0) return null;
  const projectId = typeof record["projectId"] === "string" ? record["projectId"].trim() : "";
  const rawWorkspace =
    typeof record["workspacePath"] === "string" ? record["workspacePath"].trim() : "";
  const workspacePath = normalizePath(rawWorkspace || NodePath.join(stateDir, "bots", botId));
  const rawHue = record["avatarHue"];
  const avatarHue = typeof rawHue === "number" && Number.isFinite(rawHue) ? rawHue : null;
  return {
    botId,
    botName,
    avatarHue,
    projectId,
    workspacePath,
  };
}

/**
 * Reads active OpenBot bots, channel counts, and session/workspace correlation maps from
 * `openbot.db` and `statev2.sqlite` (both opened strictly read-only).
 */
export function readBotAttributionSnapshot(
  stateDir: string,
  dbPath: string,
): BotAttributionSnapshot {
  const openbotDbPath = NodePath.join(stateDir, "openbot.db");
  const openbotDb = openReadOnlySqlite(openbotDbPath);
  if (openbotDb === null) return EMPTY_SNAPSHOT;

  const bots: BotAttributionInfo[] = [];
  const botById = new Map<string, BotAttributionInfo>();
  const botByProjectId = new Map<string, BotAttributionInfo>();
  const botByWorkspacePath = new Map<string, BotAttributionInfo>();
  const slugToBot = new Map<string, BotAttributionInfo>();
  const sessionToBot = new Map<string, BotAttributionInfo>();
  const threadToBot = new Map<string, BotAttributionInfo>();
  let activeChannels = 0;

  const registerWorkspaceVariants = (bot: BotAttributionInfo, rawPath: string) => {
    const normalized = normalizePath(rawPath);
    if (normalized.length === 0) return;
    botByWorkspacePath.set(normalized, bot);
    slugToBot.set(claudeProjectSlug(normalized), bot);
    slugToBot.set(piProjectSlug(normalized), bot);
    try {
      const real = normalizePath(NodeFS.realpathSync(normalized));
      if (real.length > 0 && real !== normalized) {
        botByWorkspacePath.set(real, bot);
        slugToBot.set(claudeProjectSlug(real), bot);
        slugToBot.set(piProjectSlug(real), bot);
      }
    } catch {
      // Workspace directory may not exist yet on disk.
    }
  };

  try {
    const botRows = safeAll<{ id: unknown; bot_json: unknown }>(
      openbotDb,
      "SELECT id, bot_json FROM t3_bots WHERE json_extract(bot_json, '$.removedAt') IS NULL",
    );
    for (const row of botRows) {
      if (typeof row.id !== "string" || typeof row.bot_json !== "string") continue;
      const bot = parseBotRow(row.id, row.bot_json, stateDir);
      if (bot === null) continue;
      bots.push(bot);
      botById.set(bot.botId, bot);
      if (bot.projectId.length > 0) botByProjectId.set(bot.projectId, bot);
      if (bot.workspacePath.length > 0) registerWorkspaceVariants(bot, bot.workspacePath);
    }

    const channelRows = safeAll<{ count: unknown }>(
      openbotDb,
      "SELECT COUNT(*) AS count FROM projection_channels WHERE json_extract(channel_json, '$.archivedAt') IS NULL AND json_extract(channel_json, '$.deletedAt') IS NULL",
    );
    const channelCount = channelRows[0]?.count;
    if (typeof channelCount === "number" && Number.isFinite(channelCount) && channelCount > 0) {
      activeChannels = Math.trunc(channelCount);
    }

    if (bots.length > 0) {
      const contextRows = safeAll<{
        agent_id: unknown;
        thread_id: unknown;
        session_id: unknown;
      }>(openbotDb, "SELECT agent_id, thread_id, session_id FROM projection_channel_contexts");
      for (const row of contextRows) {
        if (typeof row.agent_id !== "string") continue;
        const bot = botById.get(row.agent_id);
        if (bot === undefined) continue;
        if (typeof row.thread_id === "string" && row.thread_id.length > 0) {
          threadToBot.set(row.thread_id, bot);
        }
        if (typeof row.session_id === "string" && row.session_id.length > 0) {
          sessionToBot.set(row.session_id, bot);
        }
      }
    }
  } finally {
    openbotDb.close();
  }

  if (bots.length === 0) {
    return {
      bots: [],
      activeChannels,
      resolveBot: () => undefined,
    };
  }

  const stateDb = openReadOnlySqlite(dbPath);
  if (stateDb !== null) {
    try {
      for (const table of ["orchestration_v2_projection_threads", "projection_threads"] as const) {
        const rows = safeAll<{ thread_id: unknown; project_id: unknown }>(
          stateDb,
          `SELECT thread_id, project_id FROM ${table}`,
        );
        for (const row of rows) {
          if (typeof row.thread_id !== "string" || typeof row.project_id !== "string") continue;
          const bot = botByProjectId.get(row.project_id);
          if (bot !== undefined) threadToBot.set(row.thread_id, bot);
        }
      }

      const providerThreads = safeAll<{
        provider_thread_id: unknown;
        thread_id: unknown;
        provider_session_id: unknown;
        native_id: unknown;
      }>(
        stateDb,
        `SELECT provider_thread_id, thread_id, provider_session_id, json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id FROM orchestration_v2_projection_provider_threads`,
      );
      for (const row of providerThreads) {
        if (typeof row.thread_id !== "string") continue;
        const bot = threadToBot.get(row.thread_id);
        if (bot === undefined) continue;
        if (typeof row.native_id === "string" && row.native_id.length > 0) {
          sessionToBot.set(row.native_id, bot);
        }
        if (typeof row.provider_thread_id === "string" && row.provider_thread_id.length > 0) {
          sessionToBot.set(row.provider_thread_id, bot);
        }
        if (typeof row.provider_session_id === "string" && row.provider_session_id.length > 0) {
          sessionToBot.set(row.provider_session_id, bot);
        }
      }

      const providerSessions = safeAll<{
        provider_session_id: unknown;
        thread_id: unknown;
        cwd: unknown;
      }>(
        stateDb,
        `SELECT provider_session_id, thread_id, json_extract(payload_json, '$.cwd') AS cwd FROM orchestration_v2_projection_provider_sessions`,
      );
      for (const row of providerSessions) {
        if (typeof row.provider_session_id !== "string" || row.provider_session_id.length === 0) {
          continue;
        }
        let bot = typeof row.thread_id === "string" ? threadToBot.get(row.thread_id) : undefined;
        if (bot === undefined && typeof row.cwd === "string" && row.cwd.length > 0) {
          bot = botByWorkspacePath.get(normalizePath(row.cwd));
        }
        if (bot !== undefined) {
          sessionToBot.set(row.provider_session_id, bot);
        }
      }

      const legacySessions = safeAll<{
        thread_id: unknown;
        provider_session_id: unknown;
        provider_thread_id: unknown;
      }>(
        stateDb,
        `SELECT thread_id, provider_session_id, provider_thread_id FROM projection_thread_sessions`,
      );
      for (const row of legacySessions) {
        if (typeof row.thread_id !== "string") continue;
        const bot = threadToBot.get(row.thread_id);
        if (bot === undefined) continue;
        if (typeof row.provider_session_id === "string" && row.provider_session_id.length > 0) {
          sessionToBot.set(row.provider_session_id, bot);
        }
        if (typeof row.provider_thread_id === "string" && row.provider_thread_id.length > 0) {
          sessionToBot.set(row.provider_thread_id, bot);
        }
      }

      const runtimes = safeAll<{
        thread_id: unknown;
        resume_cursor_json: unknown;
      }>(stateDb, `SELECT thread_id, resume_cursor_json FROM provider_session_runtime`);
      for (const row of runtimes) {
        if (typeof row.thread_id !== "string") continue;
        const bot = threadToBot.get(row.thread_id);
        if (bot === undefined) continue;
        const ids = extractResumeCursorSessionIds(
          typeof row.resume_cursor_json === "string" ? row.resume_cursor_json : null,
        );
        for (const id of ids) sessionToBot.set(id, bot);
      }
    } finally {
      stateDb.close();
    }
  }

  const workspaceEntries = [...botByWorkspacePath.entries()];
  const filePathCache = new Map<string, BotAttributionInfo | null>();

  const resolveFilePath = (filePath: string): BotAttributionInfo | undefined => {
    const cached = filePathCache.get(filePath);
    if (cached !== undefined) return cached ?? undefined;
    let matched: BotAttributionInfo | undefined;
    for (const segment of filePath.split(/[/\\]+/)) {
      if (segment.length === 0) continue;
      const bySlug = slugToBot.get(segment);
      if (bySlug !== undefined) {
        matched = bySlug;
        break;
      }
    }
    if (matched === undefined) {
      for (const [workspace, bot] of workspaceEntries) {
        if (isWithinPath(filePath, workspace)) {
          matched = bot;
          break;
        }
      }
    }
    filePathCache.set(filePath, matched ?? null);
    return matched;
  };

  return {
    bots,
    activeChannels,
    resolveBot: (sessionId: string, filePath?: string) => {
      if (sessionId.length > 0) {
        const direct = sessionToBot.get(sessionId);
        if (direct !== undefined) return direct;
      }
      if (filePath !== undefined && filePath.length > 0) {
        return resolveFilePath(filePath);
      }
      return undefined;
    },
  };
}
