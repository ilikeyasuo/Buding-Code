// oxlint-disable-next-line effecttsgo/node-builtin-import -- Type-only Node HTTP signature for handleIncomingLinkRequest.
import * as NodeHttp from "node:http";
import type { AppendAuditInput } from "./BotAdminPolicies.ts";
import * as NodeNet from "node:net";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import {
  digest,
  McpAccess,
  mcpTaskSenderId,
  OpenBotMcpRemote,
  OpenBotMcpServer,
  OpenBotMcpTools,
  redeemOpenBotMcpInvite,
  type McpActionHost,
  type McpLinkResponse,
  type McpManagementInput,
  type McpManagementState,
  type McpTaskGrant,
  type OpenBotMcpOptions,
} from "@t3tools/openbot-vendor/mcp-access";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import packageJson from "../../package.json" with { type: "json" };
import {
  DEFAULT_OPENBOT_MCP_SERVER_ACCESS,
  OPENBOT_MCP_ACCESS_ACTIONS,
  OPENBOT_MCP_ACCESS_GRANT_AGENT_LIMIT,
  OPENBOT_MCP_SERVER_ACCESS_AGENT_LIMIT,
  OPENBOT_MCP_SERVER_ACCESS_ROLE_LIMIT,
  OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT,
  openbotMcpServerAccessRank,
  type OpenBotMcpAccessAction,
  type OpenBotMcpAccessKey,
  OpenBotMcpAccessPermissionAction,
  type OpenBotMcpAccessResult,
  type OpenBotMcpAccessState,
  OpenBotMcpServerAccess,
  type OpenBotMcpServerAccessLevel,
  type OpenBotMcpServerAccessSnapshot,
  OpenBotMcpServerLink,
} from "@t3tools/contracts/openbotMcpAccess";

export interface BotMcpAccessMember {
  readonly id: string;
  readonly admin: boolean;
  readonly roleIds?: readonly string[];
  readonly addedServerIds?: ReadonlySet<string>;
}

export interface BotMcpAccessActionContext {
  readonly member?: BotMcpAccessMember;
  readonly actor?: string;
}

export const OPENBOT_MCP_LINK_ROUTE = "/v1/openbot-mcp/link";

const GRANT_NAME_PATTERN = /^[A-Za-z0-9-]{1,48}$/;
const HOST_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const BEARER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_HOST_ID = "local-host";
const DEFAULT_RUNS_PER_HOUR = 30;
const MAX_RUNS_PER_HOUR = 1000;
const MAX_CONCURRENT = 1000;
const MCP_LINK_REQUEST_LIMIT = 512 * 1024;
const MCP_LINK_RESPONSE_LIMIT = 1536 * 1024;
const DEFAULT_LINK_REQUEST_TIMEOUT_MS = 60_000;
const LINK_HOST_HEADER = "x-openbot-host-id";

const StoredPeerServerSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  enabled: Schema.Boolean,
});
export type StoredPeerMcpServer = typeof StoredPeerServerSchema.Type;

const StoredMcpAccessConfigSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    publicOrigin: Schema.NullOr(Schema.String),
    serverLinks: Schema.Array(OpenBotMcpServerLink),
    peerServers: Schema.optionalKey(Schema.Array(StoredPeerServerSchema)),
    serverAccessRevision: Schema.optionalKey(Schema.Int),
    serverAccess: Schema.optionalKey(Schema.Record(Schema.String, OpenBotMcpServerAccess)),
  }),
);
const decodeStoredConfig = Schema.decodeUnknownSync(StoredMcpAccessConfigSchema);
const encodeStoredConfig = Schema.encodeSync(StoredMcpAccessConfigSchema);

const StoredGrantFileSchema = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    agentIds: Schema.Array(Schema.String),
    resourceIds: Schema.Array(Schema.String),
    actions: Schema.Array(Schema.String),
    runsPerHour: Schema.Int,
    maxConcurrent: Schema.optionalKey(Schema.Int),
    budgetUsd: Schema.optionalKey(Schema.Number),
    remote: Schema.optionalKey(Schema.Boolean),
    remoteOrigin: Schema.optionalKey(Schema.String),
    expiresAt: Schema.NullOr(Schema.String),
    oauth: Schema.optionalKey(Schema.Literal(true)),
    peerHostId: Schema.optionalKey(Schema.String),
    allAgents: Schema.optionalKey(Schema.Literal(true)),
  }),
);
const decodeStoredGrantFile = Schema.decodeUnknownSync(StoredGrantFileSchema);
const encodeStoredGrantFile = Schema.encodeSync(StoredGrantFileSchema);

const IncomingLinkRequestSchema = Schema.fromJsonString(
  Schema.Struct({
    body: Schema.String,
    peerHostId: Schema.optionalKey(Schema.String),
  }),
);
const decodeIncomingLinkRequest = Schema.decodeUnknownSync(IncomingLinkRequestSchema);

const OutboundLinkRequestSchema = Schema.fromJsonString(
  Schema.Struct({
    body: Schema.String,
  }),
);
const encodeOutboundLinkRequest = Schema.encodeSync(OutboundLinkRequestSchema);

const OutboundLinkResultSchema = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.Int,
    body: Schema.String,
  }),
);
const decodeOutboundLinkResult = Schema.decodeUnknownSync(OutboundLinkResultSchema);
const encodeOutboundLinkResult = Schema.encodeSync(OutboundLinkResultSchema);
const encodeProxyError = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

const isPermissionAction = Schema.is(OpenBotMcpAccessPermissionAction);
const isOpenBotChannelError = Schema.is(OpenBotChannelError);

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const mapMcpError = (fallback: string) => (error: unknown) => {
  if (isOpenBotChannelError(error)) return error;
  if (error instanceof Error && error.message.trim().length > 0) {
    return refused(error.message.trim());
  }
  return failed(fallback);
};

export interface BotMcpAccessAgentDescriptor {
  readonly id: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly computerUse?: boolean;
}

export type OpenBotMcpChannelStoreAdapter = Partial<
  Pick<
    McpActionHost["agents"]["channels"]["store"],
    "get" | "ids" | "summaries" | "pageWithoutExtent" | "message" | "task"
  >
>;

export type OpenBotMcpCallerRole = "owner" | "admin" | "member";

export interface OpenBotMcpActorContext {
  readonly id: string;
  readonly name: string;
  readonly role: OpenBotMcpCallerRole;
}

export type OpenBotMcpUpdateMemberHandler = (
  input: Parameters<McpActionHost["team"]["updateMember"]>[0],
  actor: OpenBotMcpActorContext,
) => ReturnType<McpActionHost["team"]["updateMember"]>;

export interface OpenBotMcpActionsHostOptions {
  readonly routines?: Partial<
    Pick<
      McpActionHost["agents"],
      | "listRoutines"
      | "createRoutine"
      | "listRoutineRuns"
      | "testRoutine"
      | "stopRoutineRun"
      | "updateRoutine"
    >
  > & {
    readonly routineAnswer?: McpActionHost["routineAnswer"];
  };
  readonly workflows?: Partial<McpActionHost["workflows"]> &
    Partial<McpActionHost["workflowStore"]>;
  readonly chats?: Partial<
    Pick<McpActionHost["agents"], "searchConversationMessages" | "sendMessage">
  >;
  readonly memory?: Partial<
    Pick<McpActionHost["agents"], "listMemories" | "createMemory" | "updateMemory" | "deleteMemory">
  >;
  readonly channels?: {
    readonly store?: OpenBotMcpChannelStoreAdapter | McpActionHost["agents"]["channels"]["store"];
    readonly command?: McpActionHost["agents"]["channels"]["command"];
  };
  readonly agents?: Partial<
    Pick<
      McpActionHost["agents"],
      "listAgents" | "agentModels" | "createAgentProfile" | "updateAgent"
    >
  > & {
    readonly readInstructions?: McpActionHost["instructions"]["read"];
    readonly saveInstructions?: McpActionHost["instructions"]["save"];
  };
  readonly library?: Partial<McpActionHost["library"]>;
  readonly tables?: Partial<McpActionHost["tables"]> & {
    readonly listTables?: McpActionHost["agents"]["listTables"];
  };
  readonly dashboard?: Partial<McpActionHost["dashboard"]>;
  readonly crm?: Partial<McpActionHost["crm"]>;
  readonly admin?: {
    readonly listMembers?: McpActionHost["team"]["listMembers"];
    readonly resolveActorRole?: (
      actor: { readonly id: string; readonly name: string } | undefined,
    ) => Effect.Effect<OpenBotMcpCallerRole, OpenBotChannelError> | OpenBotMcpCallerRole;
    readonly updateMember?: OpenBotMcpUpdateMemberHandler;
    readonly update?: McpActionHost["update"];
    readonly releaseSnapshot?: McpActionHost["release"]["snapshot"];
    readonly releaseCheck?: McpActionHost["release"]["check"];
  };
}

const DEFAULT_HOST_UPDATE_STATUS: ReturnType<ReturnType<McpActionHost["update"]>["snapshot"]> = {
  phase: "unsupported",
  currentVersion: packageJson.version,
  availableVersion: null,
  progress: null,
  errorCode: null,
  remoteUpdates: "disabled",
  autoDownload: false,
  autoInstall: false,
  restart: null,
};

const DEFAULT_HOST_RELEASE_STATUS: ReturnType<McpActionHost["release"]["snapshot"]> = {
  currentVersion: packageJson.version,
  latestVersion: null,
  phase: "unavailable",
  method: "unavailable",
};

export const createOpenBotMcpActionsHost = (
  options?: OpenBotMcpActionsHostOptions,
): McpActionHost => {
  const defaultChannelStore: OpenBotMcpChannelStoreAdapter = {
    get: () => {
      throw new Error("Channel lookup is not configured on this host.");
    },
    ids: () => [],
    summaries: () => [],
    pageWithoutExtent: () => {
      throw new Error("Channel reading is not configured on this host.");
    },
    message: () => null,
    task: () => null,
  };
  const providedStore = options?.channels?.store;
  const channelStore = (providedStore && "database" in providedStore
    ? providedStore
    : {
        ...defaultChannelStore,
        ...providedStore,
      }) as unknown as McpActionHost["agents"]["channels"]["store"];
  const listMembers: McpActionHost["team"]["listMembers"] =
    options?.admin?.listMembers ?? (() => Effect.succeed([]));
  const resolveActorRoleOption = options?.admin?.resolveActorRole;
  const updateMemberHandler = options?.admin?.updateMember;
  const resolveCallerRole = Effect.fn("OpenBot.mcpResolveCallerRole")(function* (
    actor:
      | {
          readonly id: string;
          readonly name: string;
          readonly role?: OpenBotMcpCallerRole;
        }
      | undefined,
  ): Effect.fn.Return<OpenBotMcpCallerRole, OpenBotChannelError> {
    if (actor?.role === "owner" || actor?.role === "admin" || actor?.role === "member") {
      return actor.role;
    }
    if (resolveActorRoleOption !== undefined) {
      const resolved = resolveActorRoleOption(actor);
      return Effect.isEffect(resolved) ? yield* resolved : resolved;
    }
    if (actor?.id) {
      const members = yield* (
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendor HostService.listMembers returns Effect<TeamMemberSummary[], unknown>.
        listMembers().pipe(Effect.mapError(mapMcpError("Failed to list team members.")))
      );
      const matched = members.find((member) => member.id === actor.id);
      if (matched) {
        if (matched.disabled) {
          return yield* refused("Disabled team members cannot update member roles.");
        }
        return matched.role;
      }
    }
    return "member" as const;
  });

  return {
    agents: {
      listAgents: options?.agents?.listAgents ?? (() => []),
      agentModels: options?.agents?.agentModels ?? (() => []),
      createAgentProfile:
        options?.agents?.createAgentProfile ??
        (() => Effect.die(new Error("Agent creation is not configured on this host."))),
      updateAgent:
        options?.agents?.updateAgent ??
        (() => Effect.die(new Error("Agent updates are not configured on this host."))),
      listMemories: options?.memory?.listMemories ?? (() => []),
      createMemory:
        options?.memory?.createMemory ??
        (() => {
          throw new Error("Agent memory writes are not configured on this host.");
        }),
      updateMemory:
        options?.memory?.updateMemory ??
        (() => {
          throw new Error("Agent memory writes are not configured on this host.");
        }),
      deleteMemory:
        options?.memory?.deleteMemory ??
        (() => {
          throw new Error("Agent memory writes are not configured on this host.");
        }),
      listRoutines: options?.routines?.listRoutines ?? (() => []),
      createRoutine:
        options?.routines?.createRoutine ??
        (() => {
          throw new Error("Routine creation is not configured on this host.");
        }),
      listRoutineRuns: options?.routines?.listRoutineRuns ?? (() => []),
      testRoutine:
        options?.routines?.testRoutine ??
        (() => Effect.die(new Error("Routine execution is not configured on this host."))),
      stopRoutineRun:
        options?.routines?.stopRoutineRun ??
        (() => Effect.die(new Error("Routine stop is not configured on this host."))),
      updateRoutine:
        options?.routines?.updateRoutine ??
        (() => {
          throw new Error("Routine updates are not configured on this host.");
        }),
      searchConversationMessages:
        options?.chats?.searchConversationMessages ??
        (() => Effect.succeed({ results: [], nextCursor: null, total: 0 })),
      sendMessage:
        options?.chats?.sendMessage ??
        (() => Effect.die(new Error("Chat message delivery is not configured on this host."))),
      channels: {
        store: channelStore,
        command:
          options?.channels?.command ??
          (() => Effect.die(new Error("Channel commands are not configured on this host."))),
      },
      listTables: options?.tables?.listTables ?? (() => Effect.succeed([])),
    },
    workflows: {
      startRun:
        options?.workflows?.startRun ??
        (() => Effect.die(new Error("Workflow execution is not configured on this host."))),
      run:
        options?.workflows?.run ??
        (() => Effect.die(new Error("Workflow run lookup is not configured on this host."))),
      runs:
        options?.workflows?.runs ??
        (() => Effect.succeed({ runs: [], soloSteps: [], nextBefore: null })),
      workflowOf: options?.workflows?.workflowOf ?? (() => Effect.succeed(null)),
      stopRun:
        options?.workflows?.stopRun ??
        (() => Effect.die(new Error("Workflow stop is not configured on this host."))),
      setPaused:
        options?.workflows?.setPaused ??
        (() => Effect.die(new Error("Workflow pause is not configured on this host."))),
    },
    workflowStore: {
      list: options?.workflows?.list ?? (() => []),
      detail: options?.workflows?.detail ?? (() => null),
    },
    team: {
      listMembers,
      updateMember: updateMemberHandler
        ? (input, actor) =>
            resolveCallerRole(
              actor as
                | {
                    readonly id: string;
                    readonly name: string;
                    readonly role?: OpenBotMcpCallerRole;
                  }
                | undefined,
            ).pipe(
              Effect.flatMap((role) =>
                // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendor HostService.updateMember returns Effect<TeamMemberSummary, unknown>.
                updateMemberHandler(input, {
                  id: actor?.id ?? "",
                  name: actor?.name ?? "",
                  role,
                }),
              ),
            )
        : () => Effect.die(new Error("Team member updates are not configured on this host.")),
    },
    update:
      options?.admin?.update ??
      (() => ({
        snapshot: () => DEFAULT_HOST_UPDATE_STATUS,
        requestWhenIdle: () =>
          Effect.fail(refused("Server update scheduling is not configured on this host.")),
        cancel: () => DEFAULT_HOST_UPDATE_STATUS,
      })),
    routineAnswer: options?.routines?.routineAnswer ?? (() => null),
    release: {
      snapshot: options?.admin?.releaseSnapshot ?? (() => DEFAULT_HOST_RELEASE_STATUS),
      check: options?.admin?.releaseCheck ?? (() => Effect.succeed(DEFAULT_HOST_RELEASE_STATUS)),
    },
    library: {
      snapshot: options?.library?.snapshot ?? (() => ({ revision: 0, folders: [], placement: {} })),
      change:
        options?.library?.change ??
        (() => Effect.die(new Error("Library folder updates are not configured on this host."))),
    },
    dashboard: {
      snapshot: options?.dashboard?.snapshot ?? (() => ({ revision: 0, cards: [] })),
      change:
        options?.dashboard?.change ??
        (() => Effect.die(new Error("Dashboard updates are not configured on this host."))),
      forAgents:
        options?.dashboard?.forAgents ??
        (() => ({
          getSnapshot: () => ({ revision: 0, cards: [] }),
          mutate: () =>
            Effect.die(new Error("Dashboard mutations are not configured on this host.")),
          removeAgent: () =>
            Effect.die(new Error("Dashboard agent removal is not configured on this host.")),
          runRefresh: () =>
            Effect.die(new Error("Dashboard refresh is not configured on this host.")),
        })),
    },
    instructions: {
      read:
        options?.agents?.readInstructions ??
        (() => Promise.reject(new Error("Agent instructions are not configured on this host."))),
      save:
        options?.agents?.saveInstructions ??
        (() => Promise.reject(new Error("Agent instructions are not configured on this host."))),
    },
    tables: {
      query:
        options?.tables?.query ??
        (() => Effect.succeed({ ok: false as const, message: "Tables are not configured." })),
      execute:
        options?.tables?.execute ??
        (() => Effect.succeed({ ok: false as const, message: "Tables are not configured." })),
    },
    crm: {
      customers: options?.crm?.customers ?? (() => Effect.succeed({ customers: [], next: null })),
      customersByIds: options?.crm?.customersByIds ?? (() => Effect.succeed([])),
      settings: options?.crm?.settings ?? (() => Effect.succeed({ enabled: false })),
      apply:
        options?.crm?.apply ??
        (() => Effect.die(new Error("CRM writes are not configured on this host."))),
    },
  };
};

export interface BotMcpAccessRuntimeHooks {
  readonly agents?: Partial<OpenBotMcpOptions["agents"]>;
  readonly listAgents?: () => readonly BotMcpAccessAgentDescriptor[];
  readonly mailbox?: Partial<OpenBotMcpOptions["mailbox"]>;
  readonly turnAnswer?: OpenBotMcpOptions["turnAnswer"];
  readonly files?: OpenBotMcpOptions["files"];
  readonly cost?: OpenBotMcpOptions["cost"];
  readonly actions?: OpenBotMcpOptions["actions"] | McpActionHost;
  readonly actionsHost?: OpenBotMcpActionsHostOptions;
  readonly resources?: OpenBotMcpOptions["resources"];
  readonly cli?: string;
  readonly hostId?: () => string | null;
  readonly savePeer?: OpenBotMcpOptions["savePeer"];
  readonly removeServer?: OpenBotMcpOptions["removeServer"];
  readonly listServers?: OpenBotMcpOptions["listServers"];
  readonly linkRequest?: OpenBotMcpOptions["linkRequest"];
  readonly resolvePeerOrigin?: (hostId: string) => string | null;
  readonly peerOrigins?: Readonly<Record<string, string>>;
  readonly peerLinkHeaders?: (hostId: string) => Readonly<Record<string, string>>;
  readonly linkRequestTimeoutMs?: number;
  readonly linkFetch?: typeof fetch;
  readonly verifyLinkRequest?: (
    peerHostId: string,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ) => Effect.Effect<boolean>;
  readonly redeemInvite?: (
    link: string,
    name: string,
  ) => Effect.Effect<
    Parameters<NonNullable<OpenBotMcpOptions["savePeer"]>>[0],
    OpenBotChannelError
  >;
}

export interface BotMcpAccessOptions extends BotMcpAccessRuntimeHooks {
  readonly publicOrigin?: string | null;
  readonly preferredPort?: number;
  readonly onAudit?: (entry: AppendAuditInput) => Effect.Effect<void>;
}

interface PersistedConfig {
  enabled: boolean;
  publicOrigin: string | null;
  serverLinks: OpenBotMcpServerLink[];
  peerServers: StoredPeerMcpServer[];
  serverAccessRevision: number;
  serverAccess: Record<string, OpenBotMcpServerAccess>;
}

const redactApiKey = (token: string): string => {
  const trimmed = token.trim();
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
};

const toVendorAgentSummary = (
  agent: BotMcpAccessAgentDescriptor,
): ReturnType<OpenBotMcpOptions["agents"]["listAgents"]>[number] => ({
  id: agent.id,
  name: agent.name,
  title: agent.title ?? "",
  description: agent.description ?? "",
  notifications: false,
  provider: "codex",
  model: "gpt-5",
  reasoningEffort: "medium",
  access: "workspace",
  additionalFolders: [],
  computerUse: agent.computerUse ?? false,
  threadId: null,
  workspacePath: "",
  preview: "",
  updatedAt: null,
  avatarSeed: agent.id,
  avatarHue: null,
  avatarUrl: null,
});

const headerString = (
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | null => {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target || value === undefined) continue;
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  }
  return null;
};

const readResponseBodyWithin = async (
  response: Response,
  limitBytes: number,
): Promise<string | null> => {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > limitBytes) {
    return null;
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.byteLength <= limitBytes ? buffer.toString("utf8") : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
};

const readIncomingBodyWithin = (
  req: NodeHttp.IncomingMessage,
  limitBytes: number,
): Effect.Effect<Buffer | null> =>
  Effect.callback<Buffer | null>((resume) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (value: Buffer | null) => {
      if (settled) return;
      settled = true;
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onError);
      resume(Effect.succeed(value));
    };
    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > limitBytes) {
        finish(null);
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => finish(Buffer.concat(chunks));
    const onError = () => finish(null);
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
    req.once("aborted", onError);
    return Effect.sync(() => {
      settled = true;
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("aborted", onError);
    });
  });

const probeLoopbackPort = (port: number): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const server = NodeNet.createServer();
    let settled = false;
    const finish = (available: boolean) => {
      if (settled) return;
      settled = true;
      server.removeAllListeners();
      resume(Effect.succeed(available));
    };
    server.once("error", () => finish(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => finish(true));
    });
    return Effect.sync(() => {
      settled = true;
      server.removeAllListeners();
      server.close();
    });
  });

const allocateEphemeralLoopbackPort = (): Effect.Effect<number, OpenBotChannelError> =>
  Effect.callback<number, OpenBotChannelError>((resume) => {
    const server = NodeNet.createServer();
    let settled = false;
    const finish = (outcome: Effect.Effect<number, OpenBotChannelError>) => {
      if (settled) return;
      settled = true;
      server.removeAllListeners();
      resume(outcome);
    };
    server.once("error", () => finish(Effect.fail(failed("Could not allocate a loopback port."))));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null && typeof address.port === "number"
          ? address.port
          : 0;
      server.close(() => {
        if (port >= 1024 && port <= 65535) {
          finish(Effect.succeed(port));
        } else {
          finish(Effect.fail(failed("Allocated loopback port was out of range.")));
        }
      });
    });
    return Effect.sync(() => {
      settled = true;
      server.removeAllListeners();
      server.close();
    });
  });

const validatePublicOrigin = (
  raw: string | null,
): Effect.Effect<string | null, OpenBotChannelError> =>
  Effect.suspend(() => {
    if (raw === null) return Effect.succeed(null);
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (!trimmed) return Effect.succeed(null);
    const configured = OpenBotMcpRemote.configure(trimmed, () =>
      Effect.die(new Error("Validation-only remote origin probe.")),
    );
    if (!configured) {
      return Effect.fail(
        refused("Public origin must be a valid HTTPS origin (for example https://example.com)."),
      );
    }
    return Effect.succeed(configured.origin);
  });

const normalizeActions = (
  actions: readonly string[],
): Effect.Effect<OpenBotMcpAccessPermissionAction[], OpenBotChannelError> => {
  const unique: OpenBotMcpAccessPermissionAction[] = [];
  for (const action of actions) {
    if (!isPermissionAction(action)) {
      return Effect.fail(refused(`Unsupported MCP access action "${action}".`));
    }
    if (!unique.includes(action)) unique.push(action);
  }
  if (unique.length === 0) {
    return Effect.fail(refused("At least one permitted action is required."));
  }
  return Effect.succeed(unique);
};

export const handleIncomingLinkRequest = (
  mcpAccess: {
    readonly handleIncomingLinkRequest: (
      req: NodeHttp.IncomingMessage,
      res: NodeHttp.ServerResponse,
    ) => Effect.Effect<void>;
  },
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
): Effect.Effect<void> => mcpAccess.handleIncomingLinkRequest(req, res);

export const makeBotMcpAccess = Effect.fn("OpenBot.mcpAccess")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotMcpAccessOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const lock = Semaphore.makeUnsafe(1);
  const audit = (entry: AppendAuditInput) =>
    options?.onAudit ? options.onAudit(entry).pipe(Effect.ignore) : Effect.void;

  const mcpRoot = path.join(stateDir, "openbot-mcp");
  const configPath = path.join(stateDir, "openbot-mcp-access.json");

  let config: PersistedConfig = {
    enabled: false,
    publicOrigin: options?.publicOrigin ?? null,
    serverLinks: [],
    peerServers: [],
    serverAccessRevision: 0,
    serverAccess: {},
  };

  let runtime: BotMcpAccessRuntimeHooks = {
    ...(options?.agents ? { agents: options.agents } : {}),
    ...(options?.listAgents ? { listAgents: options.listAgents } : {}),
    ...(options?.mailbox ? { mailbox: options.mailbox } : {}),
    ...(options?.turnAnswer ? { turnAnswer: options.turnAnswer } : {}),
    ...(options?.files ? { files: options.files } : {}),
    ...(options?.cost ? { cost: options.cost } : {}),
    ...(options?.actions ? { actions: options.actions } : {}),
    ...(options?.actionsHost ? { actionsHost: options.actionsHost } : {}),
    ...(options?.resources ? { resources: options.resources } : {}),
    ...(options?.cli ? { cli: options.cli } : {}),
    ...(options?.hostId ? { hostId: options.hostId } : {}),
    ...(options?.savePeer ? { savePeer: options.savePeer } : {}),
    ...(options?.removeServer ? { removeServer: options.removeServer } : {}),
    ...(options?.listServers ? { listServers: options.listServers } : {}),
    ...(options?.linkRequest ? { linkRequest: options.linkRequest } : {}),
    ...(options?.resolvePeerOrigin ? { resolvePeerOrigin: options.resolvePeerOrigin } : {}),
    ...(options?.peerOrigins ? { peerOrigins: { ...options.peerOrigins } } : {}),
    ...(options?.peerLinkHeaders ? { peerLinkHeaders: options.peerLinkHeaders } : {}),
    ...(options?.linkRequestTimeoutMs !== undefined
      ? { linkRequestTimeoutMs: options.linkRequestTimeoutMs }
      : {}),
    ...(options?.linkFetch ? { linkFetch: options.linkFetch } : {}),
    ...(options?.verifyLinkRequest ? { verifyLinkRequest: options.verifyLinkRequest } : {}),
    ...(options?.redeemInvite ? { redeemInvite: options.redeemInvite } : {}),
  };

  let running = false;
  let boundPort: number | null = null;
  let server: OpenBotMcpServer | null = null;

  const persistConfig = Effect.fn("OpenBot.mcpAccessPersistConfig")(function* (
    next: PersistedConfig,
  ) {
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(configPath, encodeStoredConfig(next));
    config = next;
  });

  const existingConfigText = yield* fs
    .readFileString(configPath)
    .pipe(Effect.orElseSucceed(() => null));
  if (existingConfigText !== null) {
    const parsed = yield* Effect.try({
      try: () => decodeStoredConfig(existingConfigText),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (parsed !== null) {
      config = {
        enabled: parsed.enabled,
        publicOrigin: parsed.publicOrigin,
        serverLinks: [...parsed.serverLinks],
        peerServers: [...(parsed.peerServers ?? [])],
        serverAccessRevision: Math.max(0, parsed.serverAccessRevision ?? 0),
        serverAccess: parsed.serverAccess ? { ...parsed.serverAccess } : {},
      };
    }
  }

  const buildAgentsAdapter = (): OpenBotMcpOptions["agents"] => {
    const adapter: OpenBotMcpOptions["agents"] = {
      listAgents: () =>
        runtime.agents?.listAgents
          ? runtime.agents.listAgents()
          : (runtime.listAgents?.() ?? []).map(toVendorAgentSummary),
      listQueue: (agentId) => runtime.agents?.listQueue?.(agentId) ?? { deliveries: [] },
      startTask: (input, sender, timezone, privileged) =>
        runtime.agents?.startTask
          ? runtime.agents.startTask(input, sender, timezone, privileged)
          : Effect.die(new Error("MCP task dispatch is not configured on this host.")),
      sendMessage: (input, sender, timezone, fromChrome, privileged) =>
        runtime.agents?.sendMessage
          ? runtime.agents.sendMessage(input, sender, timezone, fromChrome, privileged)
          : Effect.die(new Error("MCP message dispatch is not configured on this host.")),
      stopTask: (input) => runtime.agents?.stopTask?.(input) ?? Effect.void,
      closeTask: (input) => runtime.agents?.closeTask?.(input) ?? Effect.void,
      reopenTask: (input) => {
        runtime.agents?.reopenTask?.(input);
      },
      taskWaitsForPerson: (agentId, taskId, turnId) =>
        runtime.agents?.taskWaitsForPerson?.(agentId, taskId, turnId) ?? false,
      on: (event, listener) => {
        runtime.agents?.on?.(event, listener);
        return adapter as ReturnType<OpenBotMcpOptions["agents"]["on"]>;
      },
      off: (event, listener) => {
        runtime.agents?.off?.(event, listener);
        return adapter as ReturnType<OpenBotMcpOptions["agents"]["off"]>;
      },
    };
    return adapter;
  };

  const buildMailboxAdapter = (): OpenBotMcpOptions["mailbox"] => ({
    getDelivery: (id) => runtime.mailbox?.getDelivery?.(id) ?? null,
    deliveryForKey: (key) => runtime.mailbox?.deliveryForKey?.(key) ?? null,
    taskIdForDelivery: (id) => runtime.mailbox?.taskIdForDelivery?.(id) ?? null,
    senderMember: (messageId) => runtime.mailbox?.senderMember?.(messageId),
    deliveriesForMember: (memberId) => runtime.mailbox?.deliveriesForMember?.(memberId) ?? [],
    prepareImportedAttachments: (existing, attachments) =>
      runtime.mailbox?.prepareImportedAttachments?.(existing, attachments) ?? Effect.succeed([]),
    discardDraft: (draftId) => runtime.mailbox?.discardDraft?.(draftId) ?? Effect.void,
    resolveAttachment: (attachmentId) =>
      runtime.mailbox?.resolveAttachment?.(attachmentId) ?? Effect.succeed(null),
  });

  const defaultListServers: NonNullable<OpenBotMcpOptions["listServers"]> = () =>
    config.peerServers.map((entry) => ({
      id: entry.id,
      name: entry.name,
      transport: "http" as const,
      enabled: entry.enabled,
      command: "",
      args: [],
      env: [],
      envPassthrough: [],
      workingDirectory: "",
      url: entry.url,
      headers: [],
    }));

  const defaultSavePeer: NonNullable<OpenBotMcpOptions["savePeer"]> = Effect.fn(
    "OpenBot.mcpAccessSavePeer",
  )(function* (input) {
    const id = input.config.id || (yield* random.uuidV4());
    const stored: StoredPeerMcpServer = {
      id,
      name: input.config.name,
      url: input.config.url,
      enabled: input.config.enabled,
    };
    const nextPeers = [...config.peerServers.filter((item) => item.id !== id), stored];
    yield* persistConfig({ ...config, peerServers: nextPeers }).pipe(Effect.ignore);
    return { ...input.config, id };
  });

  const defaultRemoveServer: NonNullable<OpenBotMcpOptions["removeServer"]> = Effect.fn(
    "OpenBot.mcpAccessRemoveServer",
  )(function* (input) {
    const nextPeers = config.peerServers.filter((item) => item.id !== input.mcpServerId);
    if (nextPeers.length !== config.peerServers.length) {
      yield* persistConfig({ ...config, peerServers: nextPeers }).pipe(Effect.ignore);
    }
  });

  const resolvePeerOrigin = (hostId: string): string | null => {
    const fromCallback = runtime.resolvePeerOrigin?.(hostId);
    if (fromCallback && fromCallback.trim().length > 0) return fromCallback.trim();
    const fromMap = runtime.peerOrigins?.[hostId];
    if (fromMap && fromMap.trim().length > 0) return fromMap.trim();
    const linkedName = config.serverLinks.find((entry) => entry.hostId === hostId)?.name;
    const savedPeer = config.peerServers.find(
      (entry) =>
        (entry.id === hostId ||
          entry.name === hostId ||
          (linkedName !== undefined && entry.name === linkedName)) &&
        entry.url.startsWith("https://"),
    );
    if (savedPeer) {
      const parsed = URL.parse(savedPeer.url);
      if (parsed?.protocol === "https:") return parsed.origin;
    }
    return null;
  };

  const defaultLinkRequest = Effect.fn("OpenBot.mcpAccessDefaultLinkRequest")(function* (
    hostId: string,
    body: string,
  ): Effect.fn.Return<McpLinkResponse> {
    if (!HOST_ID_PATTERN.test(hostId) || Buffer.byteLength(body, "utf8") > MCP_LINK_REQUEST_LIMIT) {
      return { status: 400, body: "" };
    }
    const rawOrigin = resolvePeerOrigin(hostId);
    if (rawOrigin === null) {
      return { status: 503, body: "" };
    }
    const parsedUrl = URL.parse(rawOrigin);
    if (parsedUrl?.protocol !== "https:" || parsedUrl.username || parsedUrl.password) {
      return { status: 400, body: "" };
    }
    const targetUrl =
      parsedUrl.pathname === OPENBOT_MCP_LINK_ROUTE
        ? parsedUrl.href
        : `${parsedUrl.origin}${OPENBOT_MCP_LINK_ROUTE}`;
    const ownHostId = runtime.hostId?.() ?? DEFAULT_HOST_ID;
    const timeoutMs = runtime.linkRequestTimeoutMs ?? DEFAULT_LINK_REQUEST_TIMEOUT_MS;
    const fetchImpl = runtime.linkFetch ?? globalThis.fetch;
    const extraHeaders = runtime.peerLinkHeaders?.(hostId) ?? {};
    const headers: Record<string, string> = {
      ...extraHeaders,
      "content-type": "application/json",
      accept: "application/json",
      ...(ownHostId ? { [LINK_HOST_HEADER]: ownHostId } : {}),
    };

    return yield* Effect.tryPromise({
      try: async (signal): Promise<McpLinkResponse> => {
        const response = await fetchImpl(targetUrl, {
          method: "POST",
          redirect: "error",
          headers,
          body: encodeOutboundLinkRequest({ body }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        });
        const responseText = await readResponseBodyWithin(response, MCP_LINK_RESPONSE_LIMIT);
        if (responseText === null) {
          return { status: 502, body: "" };
        }
        if (response.ok) {
          try {
            const decoded = decodeOutboundLinkResult(responseText);
            if (
              decoded.status >= 100 &&
              decoded.status <= 599 &&
              decoded.body.length <= MCP_LINK_RESPONSE_LIMIT
            ) {
              return { status: decoded.status, body: decoded.body };
            }
          } catch {
            // Fall through and return raw response status and body.
          }
        }
        return { status: response.status, body: responseText };
      },
      catch: (error): McpLinkResponse => {
        if (
          error instanceof Error &&
          (error.name === "TimeoutError" || error.name === "AbortError")
        ) {
          return { status: 504, body: "" };
        }
        return { status: 502, body: "" };
      },
    }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)));
  });

  const resolveActionsFactory = (
    agentsAdapter: OpenBotMcpOptions["agents"],
  ): OpenBotMcpOptions["actions"] | undefined => {
    if (runtime.actions !== undefined) {
      return typeof runtime.actions === "function"
        ? runtime.actions
        : () => runtime.actions as McpActionHost;
    }
    if (runtime.actionsHost !== undefined) {
      const hostOptions = runtime.actionsHost;
      return () =>
        createOpenBotMcpActionsHost({
          ...hostOptions,
          agents: {
            listAgents: () => agentsAdapter.listAgents(),
            ...hostOptions.agents,
          },
        });
    }
    return undefined;
  };

  const buildVendorOptions = (): OpenBotMcpOptions => {
    const agentsAdapter = buildAgentsAdapter();
    const actionsFactory = resolveActionsFactory(agentsAdapter);
    return {
      agents: agentsAdapter,
      mailbox: buildMailboxAdapter(),
      turnAnswer: runtime.turnAnswer ?? (() => null),
      ...(runtime.files ? { files: runtime.files } : {}),
      ...(runtime.cost ? { cost: runtime.cost } : {}),
      ...(actionsFactory ? { actions: actionsFactory } : {}),
      ...(runtime.resources ? { resources: runtime.resources } : {}),
      ...(runtime.cli ? { cli: runtime.cli } : {}),
      ...(config.publicOrigin
        ? { publicOrigin: config.publicOrigin, publicPathPrefix: "/openbot-mcp" }
        : {}),
      hostId: runtime.hostId ?? (() => DEFAULT_HOST_ID),
      savePeer: runtime.savePeer ?? defaultSavePeer,
      removeServer: runtime.removeServer ?? defaultRemoveServer,
      listServers: runtime.listServers ?? defaultListServers,
      linkRequest: runtime.linkRequest ?? defaultLinkRequest,
    };
  };

  let access = new McpAccess(mcpRoot, buildVendorOptions());
  let tools = new OpenBotMcpTools(access);

  const rebuildAccess = () => {
    access = new McpAccess(mcpRoot, buildVendorOptions());
    tools = new OpenBotMcpTools(access);
  };

  const readSavedPort = Effect.fn("OpenBot.mcpAccessReadPort")(function* () {
    const raw = yield* fs
      .readFileString(path.join(mcpRoot, "port"))
      .pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return null;
    const parsed = Number(raw.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) return null;
    return parsed;
  });

  const ensureDirectoriesAndPort = Effect.fn("OpenBot.mcpAccessEnsurePort")(function* (
    verifyBindable: boolean,
  ): Effect.fn.Return<number, OpenBotChannelError> {
    yield* fs
      .makeDirectory(mcpRoot, { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not create MCP access directory.")));
    yield* fs
      .makeDirectory(path.join(mcpRoot, "clients"), { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not create MCP clients directory.")));
    yield* fs
      .makeDirectory(path.join(mcpRoot, "grants"), { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not create MCP grants directory.")));

    const existing = yield* readSavedPort();
    if (existing !== null) {
      if (!verifyBindable || (yield* probeLoopbackPort(existing))) {
        return existing;
      }
    }

    let chosen: number | null = null;
    if (
      options?.preferredPort !== undefined &&
      Number.isInteger(options.preferredPort) &&
      options.preferredPort >= 1024 &&
      options.preferredPort <= 65535 &&
      (yield* probeLoopbackPort(options.preferredPort))
    ) {
      chosen = options.preferredPort;
    }
    if (chosen === null) {
      chosen = yield* allocateEphemeralLoopbackPort();
    }
    yield* fs
      .writeFileString(path.join(mcpRoot, "port"), String(chosen))
      .pipe(Effect.mapError(() => failed("Could not persist MCP access port.")));
    return chosen;
  });

  const stopServerInternal = Effect.fn("OpenBot.mcpAccessStopServer")(function* () {
    const activeServer = server;
    server = null;
    running = false;
    if (activeServer !== null) {
      yield* activeServer.stop();
    }
  });

  const startServerInternal = Effect.fn("OpenBot.mcpAccessStartServer")(function* () {
    if (server !== null && running) {
      return boundPort ?? (yield* ensureDirectoriesAndPort(false));
    }
    const port = yield* ensureDirectoriesAndPort(true);
    rebuildAccess();
    const nextServer = new OpenBotMcpServer(mcpRoot, buildVendorOptions(), access);
    yield* nextServer.start();
    server = nextServer;
    boundPort = port;
    running = true;
    return port;
  });

  const runManage = Effect.fn("OpenBot.mcpAccessManage")(function* (
    input: McpManagementInput,
  ): Effect.fn.Return<McpManagementState, OpenBotChannelError> {
    if (config.enabled) {
      if (server === null || !running) {
        yield* startServerInternal();
      }
      const activeServer = server;
      if (activeServer === null) {
        return yield* failed("MCP access server could not be started.");
      }
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendored OpenBotMcpServer.manage declares unknown in its error channel before mapError.
      return yield* activeServer
        .manage(input)
        .pipe(Effect.mapError(mapMcpError("MCP access operation failed.")));
    }
    return yield* (
      access.writes
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendored McpAccess.manage declares unknown in its error channel before mapError.
        .withPermit(access.manage(input, () => ensureDirectoriesAndPort(false)))
        .pipe(Effect.mapError(mapMcpError("MCP access operation failed.")))
    );
  });

  const readKeyPreview = Effect.fn("OpenBot.mcpAccessKeyPreview")(function* (name: string) {
    const raw = yield* fs
      .readFileString(path.join(mcpRoot, "clients", name))
      .pipe(Effect.orElseSucceed(() => null));
    return raw ? redactApiKey(raw) : "••••••••";
  });

  const readGrantDetails = Effect.fn("OpenBot.mcpAccessGrantDetails")(function* (name: string) {
    const token = (yield* fs
      .readFileString(path.join(mcpRoot, "clients", name))
      .pipe(Effect.orElseSucceed(() => null)))?.trim();
    if (!token || !BEARER_TOKEN_PATTERN.test(token)) return null;
    const tokenHash = digest(token);
    const grantPath = path.join(mcpRoot, "grants", `${tokenHash}.json`);
    const raw = yield* fs.readFileString(grantPath).pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return null;
    const decoded = yield* Effect.try({
      try: () => decodeStoredGrantFile(raw),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (decoded === null) return null;
    return { token, tokenHash, grantPath, grant: decoded };
  });

  let cachedState: OpenBotMcpAccessState = {
    enabled: config.enabled,
    running: false,
    endpointUrl: null,
    port: null,
    publicOrigin: config.publicOrigin,
    hostId: runtime.hostId?.() ?? DEFAULT_HOST_ID,
    grants: [],
    agents: [],
    resources: [],
    actions: [...OPENBOT_MCP_ACCESS_ACTIONS],
    activity: [],
    links: [...config.serverLinks],
    usage: {
      totalGrants: 0,
      activeRuns: 0,
      runsLastHour: 0,
      totalCostUsd: 0,
      linkedServers: config.serverLinks.filter((entry) => entry.enabled).length,
    },
  };

  const buildStateFromManagement = Effect.fn("OpenBot.mcpAccessBuildState")(function* (
    managed: McpManagementState,
  ) {
    const port = boundPort ?? (yield* readSavedPort());
    const grants: OpenBotMcpAccessKey[] = [];
    let activeRuns = 0;
    let runsLastHour = 0;
    let totalCostUsd = 0;

    for (const grant of managed.grants) {
      const details = yield* readGrantDetails(grant.name);
      const keyPreview = details ? redactApiKey(details.token) : yield* readKeyPreview(grant.name);
      const usage = details ? access.usage(mcpTaskSenderId(details.tokenHash)) : null;
      const filteredActions = grant.actions.filter(isPermissionAction);
      const used = grant.used;
      const active = usage?.active ?? 0;
      const costUsd = grant.costUsd ?? (usage && !usage.unknown ? usage.costUsd : undefined);

      activeRuns += active;
      runsLastHour += used;
      if (costUsd !== undefined) totalCostUsd += costUsd;

      grants.push({
        name: grant.name,
        agentIds: [...grant.agentIds],
        actions: filteredActions,
        resourceIds: [...grant.resourceIds],
        runsPerHour: grant.runsPerHour,
        ...(grant.maxConcurrent !== undefined ? { maxConcurrent: grant.maxConcurrent } : {}),
        ...(grant.budgetUsd !== undefined ? { budgetUsd: grant.budgetUsd } : {}),
        expiresAt: grant.expiresAt,
        used,
        active,
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(grant.remote !== undefined ? { remote: grant.remote } : {}),
        ...(details?.grant.oauth ? { oauth: true } : {}),
        ...(grant.url !== undefined ? { url: grant.url } : {}),
        ...(grant.config !== undefined ? { config: grant.config } : {}),
        keyPreview,
      });
    }

    const activeVendorLinks = new Map(
      (managed.links ?? []).map((entry) => [entry.hostId, entry] as const),
    );
    const mergedLinks = new Map<string, OpenBotMcpServerLink>();
    for (const saved of config.serverLinks) {
      const live = activeVendorLinks.get(saved.hostId);
      mergedLinks.set(saved.hostId, {
        hostId: saved.hostId,
        name: live?.name ?? saved.name,
        enabled: live !== undefined ? true : saved.enabled,
        ...(saved.connectedAt !== undefined ? { connectedAt: saved.connectedAt } : {}),
      });
    }
    for (const live of managed.links ?? []) {
      if (!mergedLinks.has(live.hostId)) {
        mergedLinks.set(live.hostId, {
          hostId: live.hostId,
          name: live.name,
          enabled: true,
        });
      }
    }
    const links = [...mergedLinks.values()];

    const publicEndpointUrl =
      running && config.publicOrigin ? `${config.publicOrigin}/openbot-mcp/mcp` : null;
    const endpointUrl =
      running && port !== null ? (publicEndpointUrl ?? `http://127.0.0.1:${port}/mcp`) : null;
    const nextState: OpenBotMcpAccessState = {
      enabled: config.enabled,
      running,
      endpointUrl,
      publicEndpointUrl,
      port: running ? port : port,
      publicOrigin: config.publicOrigin,
      hostId: managed.hostId ?? runtime.hostId?.() ?? DEFAULT_HOST_ID,
      grants,
      agents: managed.agents.map((agent) => ({ id: agent.id, name: agent.name })),
      resources: (managed.resources ?? []).map((resource) => ({
        id: resource.id,
        name: resource.name,
        action: resource.action,
      })),
      actions: managed.actions.filter(isPermissionAction),
      activity: managed.activity.map((entry) => ({
        at: entry.at,
        name: entry.name,
        action: entry.action,
        outcome: entry.outcome,
      })),
      links,
      usage: {
        totalGrants: grants.length,
        activeRuns,
        runsLastHour,
        totalCostUsd,
        linkedServers: links.filter((link) => link.enabled).length,
      },
      serverAccess: serverAccessSnapshot(),
    };
    cachedState = nextState;
    return nextState;
  });

  const copyServerAccess = (access: OpenBotMcpServerAccess): OpenBotMcpServerAccess => ({
    agents: access.agents === null ? null : [...new Set(access.agents)],
    everyone: access.everyone,
    roles: { ...access.roles },
  });

  const getServerAccess = (mcpServerId: string): OpenBotMcpServerAccess =>
    copyServerAccess(config.serverAccess[mcpServerId] ?? DEFAULT_OPENBOT_MCP_SERVER_ACCESS);

  const canAgentUseServer = (mcpServerId: string, agentId: string | null): boolean => {
    const entry = config.serverAccess[mcpServerId];
    if (!entry) return true;
    if (entry.agents === null) return true;
    return agentId !== null && entry.agents.includes(agentId);
  };

  const serverAccessLevelForMember = (
    mcpServerId: string,
    member?: BotMcpAccessMember,
  ): OpenBotMcpServerAccessLevel => {
    if (!member || member.admin || member.addedServerIds?.has(mcpServerId)) return "manage";
    const entry = getServerAccess(mcpServerId);
    let level: OpenBotMcpServerAccessLevel = entry.everyone;
    for (const roleId of member.roleIds ?? []) {
      if (level === "manage") break;
      const granted = entry.roles[roleId];
      if (granted && openbotMcpServerAccessRank(granted) > openbotMcpServerAccessRank(level)) {
        level = granted;
      }
    }
    return level;
  };

  const serverAccessSnapshot = (
    member?: BotMcpAccessMember,
    knownServerIds?: readonly string[],
  ): OpenBotMcpServerAccessSnapshot => {
    const ids = new Set<string>(Object.keys(config.serverAccess));
    for (const id of knownServerIds ?? []) ids.add(id);
    if (knownServerIds === undefined && runtime.listServers) {
      for (const server of runtime.listServers()) {
        if (server.id) ids.add(server.id);
      }
    }
    const mine: Record<string, OpenBotMcpServerAccessLevel> = {};
    const servers: Record<string, OpenBotMcpServerAccess> = {};
    for (const id of ids) {
      const access = getServerAccess(id);
      const level = serverAccessLevelForMember(id, member);
      if (level !== "none") mine[id] = level;
      servers[id] = access;
    }
    return member && !member.admin
      ? { revision: config.serverAccessRevision, mine }
      : { revision: config.serverAccessRevision, mine, servers };
  };

  const scopeStateForMember = (
    state: OpenBotMcpAccessState,
    member?: BotMcpAccessMember,
  ): OpenBotMcpAccessState =>
    member === undefined
      ? state
      : {
          ...state,
          serverAccess: serverAccessSnapshot(member),
        };

  const refreshInternal = Effect.fn("OpenBot.mcpAccessRefreshInternal")(function* () {
    const managed = yield* runManage({ action: "list" });
    return yield* buildStateFromManagement(managed);
  });

  if (config.enabled) {
    yield* startServerInternal().pipe(Effect.ignore);
  }
  yield* refreshInternal().pipe(Effect.ignore);

  yield* Effect.addFinalizer(() => stopServerInternal().pipe(Effect.ignore));

  const snapshot = (): OpenBotMcpAccessState => ({
    ...cachedState,
    grants: cachedState.grants.map((grant) => ({
      ...grant,
      agentIds: [...grant.agentIds],
      actions: [...grant.actions],
      resourceIds: [...grant.resourceIds],
    })),
    agents: cachedState.agents.map((agent) => ({ ...agent })),
    resources: cachedState.resources.map((resource) => ({ ...resource })),
    actions: [...cachedState.actions],
    activity: cachedState.activity.map((entry) => ({ ...entry })),
    links: cachedState.links.map((link) => ({ ...link })),
    usage: { ...cachedState.usage },
  });

  const refresh = () => lock.withPermit(refreshInternal());

  const bindRuntime = Effect.fn("OpenBot.mcpAccessBindRuntime")(function* (
    hooks: BotMcpAccessRuntimeHooks,
  ): Effect.fn.Return<OpenBotMcpAccessState, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        runtime = {
          ...runtime,
          ...(hooks.agents !== undefined ? { agents: { ...runtime.agents, ...hooks.agents } } : {}),
          ...(hooks.listAgents !== undefined ? { listAgents: hooks.listAgents } : {}),
          ...(hooks.mailbox !== undefined
            ? { mailbox: { ...runtime.mailbox, ...hooks.mailbox } }
            : {}),
          ...(hooks.turnAnswer !== undefined ? { turnAnswer: hooks.turnAnswer } : {}),
          ...(hooks.files !== undefined ? { files: hooks.files } : {}),
          ...(hooks.cost !== undefined ? { cost: hooks.cost } : {}),
          ...(hooks.actions !== undefined ? { actions: hooks.actions } : {}),
          ...(hooks.actionsHost !== undefined ? { actionsHost: hooks.actionsHost } : {}),
          ...(hooks.resources !== undefined ? { resources: hooks.resources } : {}),
          ...(hooks.cli !== undefined ? { cli: hooks.cli } : {}),
          ...(hooks.hostId !== undefined ? { hostId: hooks.hostId } : {}),
          ...(hooks.savePeer !== undefined ? { savePeer: hooks.savePeer } : {}),
          ...(hooks.removeServer !== undefined ? { removeServer: hooks.removeServer } : {}),
          ...(hooks.listServers !== undefined ? { listServers: hooks.listServers } : {}),
          ...(hooks.linkRequest !== undefined ? { linkRequest: hooks.linkRequest } : {}),
          ...(hooks.resolvePeerOrigin !== undefined
            ? { resolvePeerOrigin: hooks.resolvePeerOrigin }
            : {}),
          ...(hooks.peerOrigins !== undefined
            ? { peerOrigins: { ...runtime.peerOrigins, ...hooks.peerOrigins } }
            : {}),
          ...(hooks.peerLinkHeaders !== undefined
            ? { peerLinkHeaders: hooks.peerLinkHeaders }
            : {}),
          ...(hooks.linkRequestTimeoutMs !== undefined
            ? { linkRequestTimeoutMs: hooks.linkRequestTimeoutMs }
            : {}),
          ...(hooks.linkFetch !== undefined ? { linkFetch: hooks.linkFetch } : {}),
          ...(hooks.verifyLinkRequest !== undefined
            ? { verifyLinkRequest: hooks.verifyLinkRequest }
            : {}),
          ...(hooks.redeemInvite !== undefined ? { redeemInvite: hooks.redeemInvite } : {}),
        };

        const wasRunning = server !== null && running;
        if (wasRunning) {
          yield* stopServerInternal();
        }
        rebuildAccess();
        if (config.enabled) {
          yield* startServerInternal();
        }
        const state = yield* refreshInternal();
        changed();
        return state;
      }),
    );
  });

  const updateKeyInternal = Effect.fn("OpenBot.mcpAccessUpdateKey")(function* (
    input: Extract<OpenBotMcpAccessAction, { readonly _tag: "updateKey" }>,
  ) {
    if (!GRANT_NAME_PATTERN.test(input.name)) {
      return yield* refused("Invalid MCP key name.");
    }
    const existing = yield* readGrantDetails(input.name);
    if (existing === null) {
      return yield* notFound(`MCP key "${input.name}" was not found.`);
    }

    const eligibleAgents = new Set(
      buildVendorOptions()
        .agents.listAgents()
        .map((agent) => agent.id),
    );

    const nextAgentIds =
      input.agentIds !== undefined ? [...input.agentIds] : [...existing.grant.agentIds];
    if (nextAgentIds.length > OPENBOT_MCP_ACCESS_GRANT_AGENT_LIMIT) {
      return yield* refused(
        `A key may authorize at most ${OPENBOT_MCP_ACCESS_GRANT_AGENT_LIMIT} agents.`,
      );
    }
    for (const agentId of nextAgentIds) {
      if (!eligibleAgents.has(agentId)) {
        return yield* refused(`Agent "${agentId}" is not eligible for MCP access.`);
      }
    }

    const nextActions =
      input.actions !== undefined
        ? yield* normalizeActions(input.actions)
        : yield* normalizeActions(existing.grant.actions);

    const nextResourceIds =
      input.resourceIds !== undefined ? [...input.resourceIds] : [...existing.grant.resourceIds];

    const nextRunsPerHour = input.runsPerHour ?? existing.grant.runsPerHour;
    if (
      !Number.isInteger(nextRunsPerHour) ||
      nextRunsPerHour < 1 ||
      nextRunsPerHour > MAX_RUNS_PER_HOUR
    ) {
      return yield* refused(`runsPerHour must be an integer between 1 and ${MAX_RUNS_PER_HOUR}.`);
    }

    let nextMaxConcurrent: number | undefined;
    if (input.maxConcurrent === undefined) {
      nextMaxConcurrent = existing.grant.maxConcurrent;
    } else if (input.maxConcurrent === null) {
      nextMaxConcurrent = undefined;
    } else {
      if (
        !Number.isInteger(input.maxConcurrent) ||
        input.maxConcurrent < 1 ||
        input.maxConcurrent > MAX_CONCURRENT
      ) {
        return yield* refused(`maxConcurrent must be an integer between 1 and ${MAX_CONCURRENT}.`);
      }
      nextMaxConcurrent = input.maxConcurrent;
    }

    let nextBudgetUsd: number | undefined;
    if (input.budgetUsd === undefined) {
      nextBudgetUsd = existing.grant.budgetUsd;
    } else if (input.budgetUsd === null) {
      nextBudgetUsd = undefined;
    } else {
      if (!Number.isFinite(input.budgetUsd) || input.budgetUsd <= 0) {
        return yield* refused("budgetUsd must be a positive number.");
      }
      nextBudgetUsd = input.budgetUsd;
    }

    const updatedGrant = {
      name: existing.grant.name,
      agentIds: nextAgentIds,
      resourceIds: nextResourceIds,
      actions: nextActions,
      runsPerHour: nextRunsPerHour,
      ...(nextMaxConcurrent !== undefined ? { maxConcurrent: nextMaxConcurrent } : {}),
      ...(nextBudgetUsd !== undefined ? { budgetUsd: nextBudgetUsd } : {}),
      ...(existing.grant.remote !== undefined ? { remote: existing.grant.remote } : {}),
      ...(existing.grant.remoteOrigin !== undefined
        ? { remoteOrigin: existing.grant.remoteOrigin }
        : {}),
      expiresAt: existing.grant.expiresAt,
      ...(existing.grant.oauth !== undefined ? { oauth: existing.grant.oauth } : {}),
      ...(existing.grant.peerHostId !== undefined ? { peerHostId: existing.grant.peerHostId } : {}),
      ...(existing.grant.allAgents !== undefined ? { allAgents: existing.grant.allAgents } : {}),
    };

    yield* access.writes.withPermit(
      fs
        .writeFileString(existing.grantPath, encodeStoredGrantFile(updatedGrant), { mode: 0o600 })
        .pipe(
          Effect.andThen(fs.chmod(existing.grantPath, 0o600).pipe(Effect.ignore)),
          Effect.mapError(() => failed("Could not persist updated MCP key permissions.")),
        ),
    );
    access.remote?.invalidate(input.name);
    yield* access.audit(input.name, "update", "ok").pipe(Effect.ignore);
    const nextState = yield* refreshInternal();
    changed();
    return nextState;
  });

  const action = Effect.fn("OpenBot.mcpAccessAction")(function* (
    input: OpenBotMcpAccessAction,
    context?: BotMcpAccessActionContext,
  ): Effect.fn.Return<OpenBotMcpAccessResult, OpenBotChannelError> {
    const actor = context?.actor?.trim() || "owner";
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "list": {
            const state = scopeStateForMember(yield* refreshInternal(), context?.member);
            return { _tag: "state" as const, state };
          }
          case "setEnabled": {
            const nextPublicOrigin =
              input.publicOrigin !== undefined
                ? yield* validatePublicOrigin(input.publicOrigin)
                : config.publicOrigin;
            const originChanged = nextPublicOrigin !== config.publicOrigin;
            yield* persistConfig({
              ...config,
              enabled: input.enabled,
              publicOrigin: nextPublicOrigin,
            }).pipe(Effect.mapError(() => failed("Could not save MCP access settings.")));

            if (!input.enabled) {
              yield* stopServerInternal();
              rebuildAccess();
            } else {
              if (originChanged && server !== null) {
                yield* stopServerInternal();
              }
              yield* startServerInternal();
            }
            const state = yield* refreshInternal();
            yield* audit({
              actor: "owner",
              action: "mcp-access.enabled",
              target: "host",
              summary: `${input.enabled ? "Enabled" : "Disabled"} OpenBot MCP access`,
              outcome: "succeeded",
            });
            changed();
            return { _tag: "state" as const, state };
          }
          case "createKey": {
            if (!GRANT_NAME_PATTERN.test(input.name)) {
              return yield* refused("Key name must be 1-48 ASCII letters, numbers, or hyphens.");
            }
            if (input.name.startsWith("link-")) {
              return yield* refused('Key name may not start with "link-".');
            }
            const actions = yield* normalizeActions(input.actions);
            const runsPerHour = input.runsPerHour ?? DEFAULT_RUNS_PER_HOUR;
            const manageInput: Extract<McpManagementInput, { action: "create" }> = {
              action: "create",
              name: input.name,
              agentIds: [...input.agentIds],
              actions,
              resourceIds: [...(input.resourceIds ?? [])],
              runsPerHour,
              ...(input.maxConcurrent !== undefined ? { maxConcurrent: input.maxConcurrent } : {}),
              ...(input.budgetUsd !== undefined ? { budgetUsd: input.budgetUsd } : {}),
              ...(input.redirectUri !== undefined ? { redirectUri: input.redirectUri } : {}),
              ...(input.remoteKey !== undefined ? { remoteKey: input.remoteKey } : {}),
            };
            const managed = yield* runManage(manageInput);
            const state = yield* buildStateFromManagement(managed);
            yield* audit({
              actor: "owner",
              action: "mcp-access.key-create",
              target: input.name,
              summary: `Created MCP key "${input.name}" for ${input.agentIds.length} agent(s)`,
              outcome: "succeeded",
            });
            changed();
            return {
              _tag: "keyCreated" as const,
              state,
              connection: managed.connection
                ? { url: managed.connection.url, apiKey: managed.connection.apiKey }
                : null,
              config: managed.config ?? null,
            };
          }
          case "updateKey": {
            const state = yield* updateKeyInternal(input);
            yield* audit({
              actor: "owner",
              action: "mcp-access.key-update",
              target: input.name,
              summary: `Updated MCP key "${input.name}"`,
              outcome: "succeeded",
            });
            return { _tag: "state" as const, state };
          }
          case "revokeKey": {
            if (!GRANT_NAME_PATTERN.test(input.name)) {
              return yield* refused("Invalid MCP key name.");
            }
            const existing = yield* readGrantDetails(input.name);
            if (existing === null) {
              return yield* notFound(`MCP key "${input.name}" was not found.`);
            }
            const managed = yield* runManage({ action: "revoke", name: input.name });
            const state = yield* buildStateFromManagement(managed);
            yield* audit({
              actor: "owner",
              action: "mcp-access.key-revoke",
              target: input.name,
              summary: `Revoked MCP key "${input.name}"`,
              outcome: "succeeded",
            });
            changed();
            return { _tag: "state" as const, state };
          }
          case "createInvite": {
            if (!config.publicOrigin) {
              return yield* refused(
                "Configure a public HTTPS origin before creating remote MCP invites.",
              );
            }
            if (!config.enabled) {
              return yield* refused("Enable MCP access before creating remote invites.");
            }
            const managed = yield* runManage({ action: "invite", name: input.name });
            if (!managed.invite) {
              return yield* failed("Could not generate an MCP invite link.");
            }
            const state = yield* buildStateFromManagement(managed);
            yield* audit({
              actor: "owner",
              action: "mcp-access.invite-create",
              target: input.name,
              summary: `Created remote MCP invite for "${input.name}"`,
              outcome: "succeeded",
            });
            changed();
            return {
              _tag: "inviteCreated" as const,
              state,
              invite: managed.invite,
            };
          }
          case "redeemInvite": {
            const peerName = input.name?.trim() || `peer-${(yield* random.uuidV4()).slice(0, 8)}`;
            const redeemFn = runtime.redeemInvite ?? redeemOpenBotMcpInvite;
            const savedInput = yield* redeemFn(input.invite, peerName).pipe(
              Effect.mapError(mapMcpError("Could not redeem MCP invite link.")),
            );
            const savePeer = runtime.savePeer ?? defaultSavePeer;
            const saved = yield* savePeer(savedInput).pipe(
              Effect.mapError(mapMcpError("Could not save redeemed MCP peer server.")),
            );
            yield* access.audit(saved.name, "redeem", "ok").pipe(Effect.ignore);
            const state = yield* refreshInternal();
            yield* audit({
              actor: "owner",
              action: "mcp-access.invite-redeem",
              target: saved.name,
              summary: `Redeemed remote MCP invite as "${saved.name}"`,
              outcome: "succeeded",
            });
            changed();
            return {
              _tag: "inviteRedeemed" as const,
              state,
              serverName: saved.name,
              serverUrl: saved.url,
            };
          }
          case "toggleServerLink": {
            if (!HOST_ID_PATTERN.test(input.peerHostId)) {
              return yield* refused("Invalid peer host ID.");
            }
            const existingLink = config.serverLinks.find(
              (entry) => entry.hostId === input.peerHostId,
            );
            const peerName = input.peerName?.trim() || existingLink?.name || input.peerHostId;
            const nowIso = DateTime.formatIso(yield* DateTime.now);

            const managed = input.enabled
              ? yield* runManage({
                  action: "link",
                  peerHostId: input.peerHostId,
                  peerName,
                })
              : yield* runManage({
                  action: "unlink",
                  peerHostId: input.peerHostId,
                });

            const nextLink: OpenBotMcpServerLink = {
              hostId: input.peerHostId,
              name: peerName,
              enabled: input.enabled,
              connectedAt: input.enabled ? nowIso : (existingLink?.connectedAt ?? null),
            };
            const nextLinks = [
              ...config.serverLinks.filter((entry) => entry.hostId !== input.peerHostId),
              nextLink,
            ];
            yield* persistConfig({ ...config, serverLinks: nextLinks }).pipe(
              Effect.mapError(() => failed("Could not save MCP server link settings.")),
            );

            const state = yield* buildStateFromManagement(managed);
            yield* audit({
              actor: "owner",
              action: "mcp-access.server-link",
              target: input.peerHostId,
              summary: `${input.enabled ? "Enabled" : "Disabled"} MCP server link "${peerName}"`,
              outcome: "succeeded",
            });
            changed();
            return { _tag: "state" as const, state };
          }
          case "removeServerLink": {
            if (!HOST_ID_PATTERN.test(input.peerHostId)) {
              return yield* refused("Invalid peer host ID.");
            }
            const existingLink = config.serverLinks.find(
              (entry) => entry.hostId === input.peerHostId,
            );
            const liveGrant = yield* access.linkGrant(input.peerHostId);
            if (!existingLink && liveGrant === null) {
              return yield* notFound(`Server link "${input.peerHostId}" was not found.`);
            }
            const managed = yield* runManage({
              action: "unlink",
              peerHostId: input.peerHostId,
            });
            const nextLinks = config.serverLinks.filter(
              (entry) => entry.hostId !== input.peerHostId,
            );
            yield* persistConfig({ ...config, serverLinks: nextLinks }).pipe(
              Effect.mapError(() => failed("Could not remove MCP server link.")),
            );
            const state = yield* buildStateFromManagement(managed);
            yield* audit({
              actor: "owner",
              action: "mcp-access.server-link-remove",
              target: input.peerHostId,
              summary: `Removed MCP server link "${existingLink?.name ?? input.peerHostId}"`,
              outcome: "succeeded",
            });
            changed();
            return { _tag: "state" as const, state };
          }
          case "getServerAccess": {
            const state = scopeStateForMember(yield* refreshInternal(), context?.member);
            return {
              _tag: "serverAccess" as const,
              serverAccess: serverAccessSnapshot(context?.member),
              state,
            };
          }
          case "setServerAccess": {
            const mcpServerId = input.mcpServerId.trim();
            if (!mcpServerId) {
              return yield* refused("MCP server ID is required.");
            }
            if (
              input.access.agents !== null &&
              input.access.agents.length > OPENBOT_MCP_SERVER_ACCESS_AGENT_LIMIT
            ) {
              return yield* refused(
                `At most ${OPENBOT_MCP_SERVER_ACCESS_AGENT_LIMIT} agents are allowed per MCP server rule.`,
              );
            }
            if (Object.keys(input.access.roles).length > OPENBOT_MCP_SERVER_ACCESS_ROLE_LIMIT) {
              return yield* refused(
                `At most ${OPENBOT_MCP_SERVER_ACCESS_ROLE_LIMIT} role overrides are allowed per MCP server rule.`,
              );
            }
            if (
              !Object.hasOwn(config.serverAccess, mcpServerId) &&
              Object.keys(config.serverAccess).length >= OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT
            ) {
              return yield* refused(
                `At most ${OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT} MCP server access rules are allowed.`,
              );
            }
            if (input.revision !== config.serverAccessRevision) {
              return yield* refused("MCP server access changed concurrently; refresh and retry.");
            }
            const nextServerAccess: Record<string, OpenBotMcpServerAccess> = {
              ...config.serverAccess,
              [mcpServerId]: copyServerAccess(input.access),
            };
            yield* persistConfig({
              ...config,
              serverAccessRevision: config.serverAccessRevision + 1,
              serverAccess: nextServerAccess,
            }).pipe(Effect.mapError(() => failed("Could not save MCP server access rules.")));
            const state = scopeStateForMember(yield* refreshInternal(), context?.member);
            yield* audit({
              actor,
              action: "mcp-access.server-rbac",
              target: mcpServerId,
              summary: `Updated MCP server RBAC for "${mcpServerId}" (everyone=${input.access.everyone})`,
              outcome: "succeeded",
            });
            changed();
            return {
              _tag: "serverAccess" as const,
              serverAccess: serverAccessSnapshot(context?.member),
              state,
            };
          }
          case "removeServerAccess": {
            const mcpServerId = input.mcpServerId.trim();
            if (Object.hasOwn(config.serverAccess, mcpServerId)) {
              const nextServerAccess = { ...config.serverAccess };
              delete nextServerAccess[mcpServerId];
              yield* persistConfig({
                ...config,
                serverAccessRevision: config.serverAccessRevision + 1,
                serverAccess: nextServerAccess,
              }).pipe(Effect.mapError(() => failed("Could not remove MCP server access rules.")));
              yield* audit({
                actor,
                action: "mcp-access.server-rbac-remove",
                target: mcpServerId,
                summary: `Removed MCP server RBAC for "${mcpServerId}"`,
                outcome: "succeeded",
              });
              changed();
            }
            const state = scopeStateForMember(yield* refreshInternal(), context?.member);
            return {
              _tag: "serverAccess" as const,
              serverAccess: serverAccessSnapshot(context?.member),
              state,
            };
          }
        }
      }),
    );
  });

  const handleLink = Effect.fn("OpenBot.mcpAccessHandleLink")(function* (
    peerHostId: string,
    body: string,
  ): Effect.fn.Return<McpLinkResponse, OpenBotChannelError> {
    if (!config.enabled || server === null || !running) {
      return { status: 403, body: "" };
    }
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendored OpenBotMcpServer.handleLink declares unknown in its error channel before mapError.
    return yield* server
      .handleLink(peerHostId, body)
      .pipe(Effect.mapError(mapMcpError("Linked MCP server request failed.")));
  });

  const linkAllowed = (peerHostId: string): Effect.Effect<boolean> =>
    config.enabled && server !== null && running
      ? server.linkAllowed(peerHostId)
      : Effect.succeed(false);

  const receiveLinkRequest = Effect.fn("OpenBot.mcpAccessReceiveLinkRequest")(function* (
    headers: Readonly<Record<string, string | string[] | undefined>>,
    rawBody: Uint8Array | string,
    requestOptions?: { readonly authenticated?: boolean },
  ): Effect.fn.Return<{ readonly status: number; readonly body: McpLinkResponse | null }> {
    const byteLength =
      typeof rawBody === "string" ? Buffer.byteLength(rawBody, "utf8") : rawBody.byteLength;
    if (byteLength > MCP_LINK_REQUEST_LIMIT) {
      return { status: 413, body: null };
    }
    const text = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8");
    const parsed = yield* Effect.try({
      try: () => decodeIncomingLinkRequest(text),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (parsed === null || Buffer.byteLength(parsed.body, "utf8") > MCP_LINK_REQUEST_LIMIT) {
      return { status: 400, body: null };
    }
    const peerHostId = headerString(headers, LINK_HOST_HEADER) ?? parsed.peerHostId?.trim() ?? null;
    if (!peerHostId || !HOST_ID_PATTERN.test(peerHostId)) {
      return { status: 400, body: null };
    }
    if (runtime.verifyLinkRequest) {
      const verified = yield* runtime.verifyLinkRequest(peerHostId, headers);
      if (!verified) {
        return { status: 401, body: null };
      }
    } else if (requestOptions?.authenticated !== true) {
      return { status: 401, body: null };
    }
    if (!(yield* linkAllowed(peerHostId))) {
      return { status: 403, body: null };
    }
    const result = yield* handleLink(peerHostId, parsed.body).pipe(
      Effect.orElseSucceed((): McpLinkResponse | null => null),
    );
    if (result === null) {
      return { status: 502, body: null };
    }
    return { status: 200, body: result };
  });

  const handleIncomingLinkRequestMethod = Effect.fn("OpenBot.mcpAccessHandleIncomingLinkRequest")(
    function* (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) {
      res.setHeader("cache-control", "no-store");
      if (req.method !== "POST") {
        res.writeHead(405);
        res.end();
        return;
      }
      const rawBody = yield* readIncomingBodyWithin(req, MCP_LINK_REQUEST_LIMIT);
      if (rawBody === null) {
        res.writeHead(413);
        res.end();
        return;
      }
      const outcome = yield* receiveLinkRequest(req.headers, rawBody);
      if (outcome.body === null) {
        res.writeHead(outcome.status);
        res.end();
        return;
      }
      res.writeHead(outcome.status, { "content-type": "application/json" });
      res.end(encodeOutboundLinkResult(outcome.body));
    },
  );

  const linkRequest = (
    hostId: string,
    body: string,
  ): Effect.Effect<McpLinkResponse, OpenBotChannelError> => {
    const custom = runtime.linkRequest;
    if (!custom) return defaultLinkRequest(hostId, body);
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendored OpenBotMcpOptions.linkRequest declares unknown in its error channel before mapError.
    return custom(hostId, body).pipe(
      Effect.mapError(mapMcpError("Linked MCP server request failed.")),
    );
  };

  const createToolsServer = (
    grant: McpTaskGrant,
    senderId: string,
    active: () => Effect.Effect<boolean>,
    label?: string,
  ) => tools.server(grant, senderId, active, label);

  const peerServers = (): readonly StoredPeerMcpServer[] =>
    config.peerServers.map((entry) => ({ ...entry }));

  const loopbackBaseUrl = (): string | null =>
    running && boundPort !== null ? `http://127.0.0.1:${boundPort}` : null;

  const buildProxyRequestContext = (input: {
    readonly method: string;
    readonly targetPath: string;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly body: Uint8Array | null;
  }) => {
    const normalizedPath = input.targetPath.startsWith("/")
      ? input.targetPath
      : `/${input.targetPath}`;
    const forwardHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.headers)) {
      const lower = key.toLowerCase();
      if (
        lower === "host" ||
        lower === "connection" ||
        lower === "keep-alive" ||
        lower === "transfer-encoding" ||
        lower === "content-length" ||
        lower === "accept-encoding"
      ) {
        continue;
      }
      if (typeof value === "string") {
        forwardHeaders[key] = value;
      } else if (Array.isArray(value) && value.length > 0) {
        forwardHeaders[key] = value.join(", ");
      }
    }
    const publicHost = config.publicOrigin ? (URL.parse(config.publicOrigin)?.host ?? null) : null;
    const forwardedHost = headerString(input.headers, "x-forwarded-host")?.split(",")[0]?.trim();
    const incomingHost = forwardedHost || headerString(input.headers, "host");
    const isRemoteOnlyPath =
      normalizedPath.startsWith("/mcp/invite") ||
      normalizedPath.startsWith("/oauth/") ||
      normalizedPath.startsWith("/.well-known/");
    if (publicHost && (incomingHost === publicHost || isRemoteOnlyPath)) {
      forwardHeaders.host = publicHost;
    }
    const hasBody =
      input.body !== null &&
      input.body.byteLength > 0 &&
      input.method !== "GET" &&
      input.method !== "HEAD";
    if (hasBody && input.body) {
      forwardHeaders["content-length"] = String(input.body.byteLength);
    }
    return { normalizedPath, forwardHeaders, hasBody };
  };

  const collectProxyResponseHeaders = (headers: NodeHttp.IncomingHttpHeaders) => {
    const responseHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      const lower = k.toLowerCase();
      if (
        lower === "transfer-encoding" ||
        lower === "connection" ||
        lower === "content-length" ||
        v === undefined
      ) {
        continue;
      }
      responseHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    return responseHeaders;
  };

  const proxyHttpRequestStream = Effect.fn("OpenBot.mcpAccessProxyHttpStream")(function* (input: {
    readonly method: string;
    readonly targetPath: string;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly body: Uint8Array | null;
  }): Effect.fn.Return<
    | {
        readonly kind: "buffered";
        readonly status: number;
        readonly headers: Record<string, string>;
        readonly body: Uint8Array;
      }
    | {
        readonly kind: "stream";
        readonly status: number;
        readonly headers: Record<string, string>;
        readonly stream: Stream.Stream<Uint8Array>;
      }
  > {
    if (!running || boundPort === null) {
      return {
        kind: "buffered" as const,
        status: 503,
        headers: { "content-type": "application/json", "cache-control": "no-store" } as Record<
          string,
          string
        >,
        body: new TextEncoder().encode(
          encodeProxyError({ error: "OpenBot MCP access server is not running." }),
        ),
      };
    }
    const targetPort = boundPort;
    const { normalizedPath, forwardHeaders, hasBody } = buildProxyRequestContext(input);
    const proxied = yield* Effect.callback<
      | {
          readonly kind: "buffered";
          readonly status: number;
          readonly headers: Record<string, string>;
          readonly body: Uint8Array;
        }
      | {
          readonly kind: "stream";
          readonly status: number;
          readonly headers: Record<string, string>;
          readonly stream: Stream.Stream<Uint8Array>;
        }
      | null
    >((resume) => {
      let settled = false;
      const finish = (
        value:
          | {
              readonly kind: "buffered";
              readonly status: number;
              readonly headers: Record<string, string>;
              readonly body: Uint8Array;
            }
          | {
              readonly kind: "stream";
              readonly status: number;
              readonly headers: Record<string, string>;
              readonly stream: Stream.Stream<Uint8Array>;
            }
          | null,
      ) => {
        if (settled) return;
        settled = true;
        resume(Effect.succeed(value));
      };
      const req = NodeHttp.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: normalizedPath,
          method: input.method,
          headers: forwardHeaders,
        },
        (res) => {
          const responseHeaders = collectProxyResponseHeaders(res.headers);
          const contentType = (
            responseHeaders["content-type"] ??
            responseHeaders["Content-Type"] ??
            ""
          ).toLowerCase();
          if (contentType.includes("text/event-stream")) {
            res.pause();
            responseHeaders["cache-control"] = "no-store, no-transform";
            const stream = Stream.callback<Uint8Array>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  const onData = (chunk: Buffer | string) => {
                    const bytes =
                      typeof chunk === "string"
                        ? new TextEncoder().encode(chunk)
                        : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
                    Queue.offerUnsafe(queue, bytes);
                  };
                  const onEnd = () => {
                    Queue.endUnsafe(queue);
                  };
                  res.on("data", onData);
                  res.on("end", onEnd);
                  res.on("close", onEnd);
                  res.on("error", onEnd);
                  res.resume();
                  return () => {
                    res.off("data", onData);
                    res.off("end", onEnd);
                    res.off("close", onEnd);
                    res.off("error", onEnd);
                    res.destroy();
                    req.destroy();
                  };
                }),
                (cleanup) => Effect.sync(cleanup),
              ),
            );
            finish({
              kind: "stream" as const,
              status: res.statusCode ?? 200,
              headers: responseHeaders,
              stream,
            });
            return;
          }
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          });
          res.on("end", () => {
            finish({
              kind: "buffered" as const,
              status: res.statusCode ?? 502,
              headers: responseHeaders,
              body: new Uint8Array(Buffer.concat(chunks)),
            });
          });
          res.on("error", () => finish(null));
        },
      );
      req.on("error", () => finish(null));
      if (hasBody && input.body) {
        req.write(Buffer.from(input.body));
      }
      req.end();
      return Effect.sync(() => {
        if (!settled) {
          req.destroy();
        }
      });
    });
    if (!proxied) {
      return {
        kind: "buffered" as const,
        status: 502,
        headers: { "content-type": "application/json", "cache-control": "no-store" } as Record<
          string,
          string
        >,
        body: new TextEncoder().encode(
          encodeProxyError({ error: "Failed to reach local OpenBot MCP server." }),
        ),
      };
    }
    return proxied;
  });

  const proxyHttpRequest = Effect.fn("OpenBot.mcpAccessProxyHttp")(function* (input: {
    readonly method: string;
    readonly targetPath: string;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly body: Uint8Array | null;
  }) {
    const proxied = yield* proxyHttpRequestStream(input);
    if (proxied.kind === "buffered") {
      return {
        status: proxied.status,
        headers: proxied.headers,
        body: proxied.body,
      };
    }
    const collected = yield* Stream.runCollect(proxied.stream);
    return {
      status: proxied.status,
      headers: proxied.headers,
      body: new Uint8Array(Buffer.concat([...collected])),
    };
  });

  return {
    mcpRoot,
    snapshot,
    refresh,
    bindRuntime,
    action,
    handleLink,
    linkAllowed,
    linkRequest,
    receiveLinkRequest,
    handleIncomingLinkRequest: handleIncomingLinkRequestMethod,
    createToolsServer,
    peerServers,
    getServerAccess,
    canAgentUseServer,
    serverAccessLevelForMember,
    serverAccessSnapshot,
    loopbackBaseUrl,
    proxyHttpRequest,
    proxyHttpRequestStream,
  };
});
