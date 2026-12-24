import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

export const AGENT_ACCESS_FILE = "openbot-agent-access-v1.json";
export const LOCAL_ACCESS_SERVER_ID = "local";

export interface OpenBotViewer {
  readonly id: string;
  readonly name: string;
  readonly admin: boolean;
}

export const LOCAL_CHANNEL_VIEWER: OpenBotViewer = {
  id: OPENBOT_LOCAL_MEMBER_ID,
  name: "You",
  admin: true,
};

export const ChannelViewer = Context.Reference<OpenBotViewer>("openbot/ChannelViewer", {
  defaultValue: () => LOCAL_CHANNEL_VIEWER,
});

export type AgentAccessLevel = "none" | "view" | "chat" | "manage";
export type AgentAccessLevels = Record<string, AgentAccessLevel>;

export const AGENT_ACCESS_ROLE_LIMIT = 100;
export const AGENT_ACCESS_ROLE_NAME_LIMIT = 100;
export const AGENT_ACCESS_AGENT_LIMIT = 1_000;
export const AGENT_ACCESS_MEMBER_LIMIT = 1_000;

export interface AgentAccessRole {
  readonly id: string;
  readonly name: string;
  readonly memberIds: string[];
  readonly agents: AgentAccessLevels;
}

export interface AgentAccessState {
  readonly revision: number;
  readonly everyone: AgentAccessLevels;
  readonly roles: AgentAccessRole[];
}

export interface AgentAccessChange {
  readonly revision: number;
  readonly everyone: AgentAccessLevels;
  readonly roles: ReadonlyArray<AgentAccessRole>;
}

export interface AgentAccessSnapshot {
  readonly revision: number;
  readonly mine: AgentAccessLevels;
  readonly everyone?: AgentAccessLevels;
  readonly roles?: AgentAccessRole[];
}

export interface AgentAccessMember {
  readonly id: string;
  readonly role: "owner" | "admin" | "member";
}

export type AgentAccessAudit = (
  serverId: string,
  before: AgentAccessState,
  after: AgentAccessState,
  actor: string | null,
) => Effect.Effect<void>;

export class AgentAccessStale extends Schema.TaggedError<AgentAccessStale>()(
  "AgentAccessStale",
  {},
) {
  override get message(): string {
    return "Agent access rules changed concurrently. Refresh and try again.";
  }
}

export class AgentAccessStoreError extends Schema.TaggedError<AgentAccessStoreError>()(
  "AgentAccessStoreError",
  {
    path: Schema.String,
    operation: Schema.Literals(["read", "write"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} agent access store at ${this.path}.`;
  }
}

const EMPTY: AgentAccessState = { revision: 0, everyone: {}, roles: [] };
const ACCESS_RANK: Readonly<Record<AgentAccessLevel, number>> = {
  none: 0,
  view: 1,
  chat: 2,
  manage: 3,
};

export function agentAccessRank(level: AgentAccessLevel): number {
  return ACCESS_RANK[level];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAccessLevel = (value: unknown): value is AgentAccessLevel =>
  value === "none" || value === "view" || value === "chat" || value === "manage";

const parseLevels = (raw: unknown): AgentAccessLevels => {
  if (!isRecord(raw)) return {};
  const levels: AgentAccessLevels = {};
  for (const [agentId, level] of Object.entries(raw)) {
    const trimmed = agentId.trim();
    if (trimmed.length > 0 && isAccessLevel(level)) {
      levels[trimmed] = level;
    }
  }
  return levels;
};

const parseRoles = (raw: unknown): AgentAccessRole[] => {
  if (!Array.isArray(raw)) return [];
  const roles: AgentAccessRole[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") {
      continue;
    }
    const id = entry.id.trim();
    const name = entry.name.trim();
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const memberIds = Array.isArray(entry.memberIds)
      ? [
          ...new Set(
            entry.memberIds
              .filter((memberId): memberId is string => typeof memberId === "string")
              .map((memberId) => memberId.trim())
              .filter((memberId) => memberId.length > 0),
          ),
        ]
      : [];
    roles.push({
      id,
      name,
      memberIds,
      agents: parseLevels(entry.agents),
    });
  }
  return roles;
};

function parseAgentAccessChange(raw: unknown): AgentAccessChange {
  const record = isRecord(raw) ? raw : {};
  const revision =
    typeof record.revision === "number" && Number.isInteger(record.revision) && record.revision >= 0
      ? record.revision
      : 0;
  return {
    revision,
    everyone: parseLevels(record.everyone),
    roles: parseRoles(record.roles),
  };
}

/**
 * Resolves a member's effective access level for an agent.
 * Owners/admins always receive `"manage"`. A corrupted/closed store fails closed to `"none"`.
 */
export function agentAccessLevel(
  state: AgentAccessState | "closed",
  member: AgentAccessMember,
  agentId: string,
  defaultEveryoneLevel: AgentAccessLevel = "manage",
): AgentAccessLevel {
  if (member.role !== "member") return "manage";
  if (state === "closed") return "none";
  let level: AgentAccessLevel = state.everyone[agentId] ?? defaultEveryoneLevel;
  for (const role of state.roles) {
    if (level === "manage") break;
    if (!role.memberIds.includes(member.id)) continue;
    const granted = role.agents[agentId];
    if (granted && agentAccessRank(granted) > agentAccessRank(level)) {
      level = granted;
    }
  }
  return level;
}

export function agentAccessSnapshot(
  state: AgentAccessState | "closed",
  member: AgentAccessMember,
  shown: readonly string[],
  defaultEveryoneLevel: AgentAccessLevel = "manage",
): AgentAccessSnapshot {
  const mine: AgentAccessLevels = {};
  for (const agentId of shown) {
    const level = agentAccessLevel(state, member, agentId, defaultEveryoneLevel);
    if (level !== "none") mine[agentId] = level;
  }
  const stored = state === "closed" ? EMPTY : state;
  if (member.role === "member") return { revision: stored.revision, mine };
  const visible = new Set(shown);
  const only = (levels: AgentAccessLevels): AgentAccessLevels =>
    Object.fromEntries(Object.entries(levels).filter(([agentId]) => visible.has(agentId)));
  return {
    revision: stored.revision,
    mine,
    everyone: only(stored.everyone),
    roles: stored.roles.map((role) => ({
      ...role,
      agents: only(role.agents),
      memberIds: [...role.memberIds],
    })),
  };
}

function mergeShown(
  stored: AgentAccessLevels,
  sent: AgentAccessLevels,
  shown: ReadonlySet<string>,
  existing: ReadonlySet<string>,
): AgentAccessLevels {
  const merged: AgentAccessLevels = Object.fromEntries(
    Object.entries(stored).filter(([agentId]) => !shown.has(agentId) && existing.has(agentId)),
  );
  for (const [agentId, level] of Object.entries(sent)) {
    if (shown.has(agentId)) merged[agentId] = level;
  }
  return merged;
}

function onlyAgents(state: AgentAccessState, agents: ReadonlySet<string>): AgentAccessState {
  const only = (levels: AgentAccessLevels): AgentAccessLevels =>
    Object.fromEntries(Object.entries(levels).filter(([agentId]) => agents.has(agentId)));
  return {
    revision: state.revision,
    everyone: only(state.everyone),
    roles: state.roles.map((role) => ({
      ...role,
      agents: only(role.agents),
      memberIds: [...role.memberIds],
    })),
  };
}

function copyState(state: AgentAccessState): AgentAccessState {
  return {
    revision: state.revision,
    everyone: { ...state.everyone },
    roles: state.roles.map((role) => ({
      ...role,
      agents: { ...role.agents },
      memberIds: [...role.memberIds],
    })),
  };
}

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function decodeServers(rawText: string): Map<string, AgentAccessState> | null {
  let parsed: unknown;
  try {
    parsed = decodeUnknownJson(rawText);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.servers)) return null;
  const servers = new Map<string, AgentAccessState>();
  for (const [serverId, value] of Object.entries(parsed.servers)) {
    if (
      !isRecord(value) ||
      typeof value.revision !== "number" ||
      !Number.isInteger(value.revision)
    ) {
      return null;
    }
    const { everyone, roles } = parseAgentAccessChange({
      revision: value.revision,
      everyone: value.everyone,
      roles: value.roles,
    });
    servers.set(serverId, { revision: value.revision, everyone, roles: [...roles] });
  }
  return servers;
}

export interface AgentAccessStoreOptions {
  readonly filePath: string;
  readonly audit?: AgentAccessAudit;
  readonly defaultServerId?: string;
}

export const makeAgentAccessStore = Effect.fn("OpenBot.makeAgentAccessStore")(function* (
  options: AgentAccessStoreOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const defaultServerId = options.defaultServerId ?? LOCAL_ACCESS_SERVER_ID;

  let servers = new Map<string, AgentAccessState>();
  let closed = false;
  const writes = Semaphore.makeUnsafe(1);
  const listeners = new Set<(serverId: string, state: AgentAccessState) => void>();

  const load = Effect.fn("AgentAccessStore.load")(function* (): Effect.fn.Return<boolean> {
    const exists = yield* fs.exists(options.filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      closed = false;
      return true;
    }
    const read = yield* Effect.result(fs.readFileString(options.filePath));
    if (Result.isFailure(read)) {
      closed = true;
      return false;
    }
    const decoded = decodeServers(read.success);
    if (decoded === null) {
      closed = true;
      return false;
    }
    servers = decoded;
    closed = false;
    return true;
  });

  const persist = Effect.fn("AgentAccessStore.persist")(function* (
    nextServers: Map<string, AgentAccessState>,
  ): Effect.fn.Return<void, AgentAccessStoreError> {
    const encoded = yield* encodeUnknownJson({
      version: 1,
      servers: Object.fromEntries(nextServers),
    }).pipe(
      Effect.mapError(
        (cause) => new AgentAccessStoreError({ path: options.filePath, operation: "write", cause }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: options.filePath,
      contents: `${encoded}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) => new AgentAccessStoreError({ path: options.filePath, operation: "write", cause }),
      ),
    );
    yield* fs.chmod(options.filePath, 0o600).pipe(Effect.ignore);
  });

  const replace = (
    serverId: string,
    next: (current: AgentAccessState) => Omit<AgentAccessState, "revision"> | "unchanged" | null,
  ): Effect.Effect<AgentAccessState, AgentAccessStoreError | AgentAccessStale> =>
    writes.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const current = closed ? EMPTY : (servers.get(serverId) ?? EMPTY);
          const replacement = next(current);
          if (replacement === null) return yield* new AgentAccessStale();
          if (replacement === "unchanged") return copyState(current);
          const saved = copyState({ ...replacement, revision: current.revision + 1 });
          const nextServers = new Map(closed ? [] : servers);
          nextServers.set(serverId, saved);
          yield* persist(nextServers);
          servers = nextServers;
          closed = false;
          for (const listener of listeners) listener(serverId, copyState(saved));
          return copyState(saved);
        }),
      ),
    );

  const get = (serverId: string = defaultServerId): AgentAccessState =>
    copyState(closed ? EMPTY : (servers.get(serverId) ?? EMPTY));

  const levels = (serverId: string = defaultServerId): AgentAccessState | "closed" =>
    closed ? "closed" : (servers.get(serverId) ?? EMPTY);

  const levelForPerson = (
    personId: string,
    agentId: string,
    defaultEveryoneLevel: AgentAccessLevel = "manage",
    serverId: string = defaultServerId,
    role: AgentAccessMember["role"] = personId === "local" ? "owner" : "member",
  ): AgentAccessLevel =>
    agentAccessLevel(levels(serverId), { id: personId, role }, agentId, defaultEveryoneLevel);

  const set = Effect.fn("AgentAccessStore.set")(function* (
    serverId: string,
    change: AgentAccessChange,
    shown: ReadonlySet<string>,
    existing: ReadonlySet<string>,
    actor: string | null = null,
  ) {
    let before: AgentAccessState | undefined;
    const saved = yield* replace(serverId, (current) => {
      before = copyState(current);
      if (change.revision !== current.revision) return null;
      const storedRoles = new Map(current.roles.map((role) => [role.id, role]));
      return {
        everyone: mergeShown(current.everyone, change.everyone, shown, existing),
        roles: change.roles.map((role) => ({
          ...role,
          agents: mergeShown(storedRoles.get(role.id)?.agents ?? {}, role.agents, shown, existing),
          memberIds: [...role.memberIds],
        })),
      };
    });
    if (before && options.audit && saved.revision !== before.revision) {
      yield* options.audit(
        serverId,
        onlyAgents(before, existing),
        onlyAgents(saved, existing),
        actor,
      );
    }
    return saved;
  });

  const removeMember = Effect.fn("AgentAccessStore.removeMember")(function* (
    serverId: string,
    memberId: string,
  ) {
    yield* replace(serverId, (state) =>
      state.roles.some((role) => role.memberIds.includes(memberId))
        ? {
            everyone: state.everyone,
            roles: state.roles.map((role) => ({
              ...role,
              memberIds: role.memberIds.filter((id) => id !== memberId),
            })),
          }
        : "unchanged",
    );
  });

  const copyAgent = Effect.fn("AgentAccessStore.copyAgent")(function* (
    serverId: string,
    sourceAgentId: string,
    agentId: string,
  ) {
    yield* replace(serverId, (state) => {
      if (closed) return "unchanged";
      const copy = (currentLevels: AgentAccessLevels): AgentAccessLevels => {
        const level = currentLevels[sourceAgentId];
        return level ? { ...currentLevels, [agentId]: level } : currentLevels;
      };
      const everyone = copy(state.everyone);
      const roles = state.roles.map((role) => ({ ...role, agents: copy(role.agents) }));
      const changed =
        everyone !== state.everyone ||
        roles.some((role, index) => role.agents !== state.roles[index]?.agents);
      return changed ? { everyone, roles } : "unchanged";
    });
  });

  const subscribe = (
    listener: (serverId: string, state: AgentAccessState) => void,
  ): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    load,
    get,
    levels,
    levelForPerson,
    set,
    removeMember,
    copyAgent,
    subscribe,
  };
});

export type AgentAccessStoreHandle = Effect.Success<ReturnType<typeof makeAgentAccessStore>>;
