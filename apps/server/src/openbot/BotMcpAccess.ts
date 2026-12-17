import * as NodeNet from "node:net";
import { OpenBotChannelError } from "@t3tools/contracts";
import {
  digest,
  McpAccess,
  mcpTaskSenderId,
  OpenBotMcpRemote,
  OpenBotMcpServer,
  OpenBotMcpTools,
  redeemOpenBotMcpInvite,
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
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";

import {
  OPENBOT_MCP_ACCESS_ACTIONS,
  OPENBOT_MCP_ACCESS_GRANT_AGENT_LIMIT,
  type OpenBotMcpAccessAction,
  type OpenBotMcpAccessKey,
  OpenBotMcpAccessPermissionAction,
  type OpenBotMcpAccessResult,
  type OpenBotMcpAccessState,
  OpenBotMcpServerLink,
} from "@t3tools/contracts";

const GRANT_NAME_PATTERN = /^[A-Za-z0-9-]{1,48}$/;
const HOST_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const BEARER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_HOST_ID = "local-host";
const DEFAULT_RUNS_PER_HOUR = 30;
const MAX_RUNS_PER_HOUR = 1000;
const MAX_CONCURRENT = 1000;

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
}

export interface BotMcpAccessOptions {
  readonly agents?: OpenBotMcpOptions["agents"];
  readonly listAgents?: () => readonly BotMcpAccessAgentDescriptor[];
  readonly mailbox?: OpenBotMcpOptions["mailbox"];
  readonly turnAnswer?: OpenBotMcpOptions["turnAnswer"];
  readonly files?: OpenBotMcpOptions["files"];
  readonly cost?: OpenBotMcpOptions["cost"];
  readonly actions?: OpenBotMcpOptions["actions"];
  readonly resources?: OpenBotMcpOptions["resources"];
  readonly cli?: string;
  readonly publicOrigin?: string | null;
  readonly preferredPort?: number;
  readonly hostId?: () => string | null;
  readonly savePeer?: OpenBotMcpOptions["savePeer"];
  readonly removeServer?: OpenBotMcpOptions["removeServer"];
  readonly listServers?: OpenBotMcpOptions["listServers"];
  readonly linkRequest?: OpenBotMcpOptions["linkRequest"];
  readonly redeemInvite?: (
    link: string,
    name: string,
  ) => Effect.Effect<
    Parameters<NonNullable<OpenBotMcpOptions["savePeer"]>>[0],
    OpenBotChannelError
  >;
}

interface PersistedConfig {
  enabled: boolean;
  publicOrigin: string | null;
  serverLinks: OpenBotMcpServerLink[];
  peerServers: StoredPeerMcpServer[];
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
  computerUse: false,
  threadId: null,
  workspacePath: "",
  preview: "",
  updatedAt: null,
  avatarSeed: agent.id,
  avatarHue: null,
  avatarUrl: null,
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

export const makeBotMcpAccess = Effect.fn("OpenBot.mcpAccess")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotMcpAccessOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const lock = Semaphore.makeUnsafe(1);

  const mcpRoot = path.join(stateDir, "openbot-mcp");
  const configPath = path.join(stateDir, "openbot-mcp-access.json");

  let config: PersistedConfig = {
    enabled: false,
    publicOrigin: options?.publicOrigin ?? null,
    serverLinks: [],
    peerServers: [],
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
      };
    }
  }

  const defaultAgents: OpenBotMcpOptions["agents"] = {
    listAgents: () => (options?.listAgents?.() ?? []).map(toVendorAgentSummary),
    listQueue: () => ({ deliveries: [] }),
    startTask: () => Effect.die(new Error("MCP task dispatch is not configured on this host.")),
    sendMessage: () =>
      Effect.die(new Error("MCP message dispatch is not configured on this host.")),
    stopTask: () => Effect.void,
    closeTask: () => Effect.void,
    reopenTask: () => {},
    taskWaitsForPerson: () => false,
    on: () => defaultAgents as ReturnType<OpenBotMcpOptions["agents"]["on"]>,
    off: () => defaultAgents as ReturnType<OpenBotMcpOptions["agents"]["off"]>,
  };

  const defaultMailbox: OpenBotMcpOptions["mailbox"] = {
    getDelivery: () => null,
    deliveryForKey: () => null,
    taskIdForDelivery: () => null,
    senderMember: () => undefined,
    deliveriesForMember: () => [],
    prepareImportedAttachments: () => Effect.succeed([]),
    discardDraft: () => Effect.void,
    resolveAttachment: () => Effect.succeed(null),
  };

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

  const defaultLinkRequest: NonNullable<OpenBotMcpOptions["linkRequest"]> = () =>
    Effect.succeed({ status: 503, body: "" });

  const buildVendorOptions = (): OpenBotMcpOptions => ({
    agents: options?.agents ?? defaultAgents,
    mailbox: options?.mailbox ?? defaultMailbox,
    turnAnswer: options?.turnAnswer ?? (() => null),
    ...(options?.files ? { files: options.files } : {}),
    ...(options?.cost ? { cost: options.cost } : {}),
    ...(options?.actions ? { actions: options.actions } : {}),
    ...(options?.resources ? { resources: options.resources } : {}),
    ...(options?.cli ? { cli: options.cli } : {}),
    ...(config.publicOrigin ? { publicOrigin: config.publicOrigin } : {}),
    hostId: options?.hostId ?? (() => DEFAULT_HOST_ID),
    savePeer: options?.savePeer ?? defaultSavePeer,
    removeServer: options?.removeServer ?? defaultRemoveServer,
    listServers: options?.listServers ?? defaultListServers,
    linkRequest: options?.linkRequest ?? defaultLinkRequest,
  });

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
    const nextServer = new OpenBotMcpServer(mcpRoot, buildVendorOptions());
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
    hostId: options?.hostId?.() ?? DEFAULT_HOST_ID,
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

    const endpointUrl = running && port !== null ? `http://127.0.0.1:${port}/mcp` : null;
    const nextState: OpenBotMcpAccessState = {
      enabled: config.enabled,
      running,
      endpointUrl,
      port: running ? port : port,
      publicOrigin: config.publicOrigin,
      hostId: managed.hostId ?? options?.hostId?.() ?? DEFAULT_HOST_ID,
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
    };
    cachedState = nextState;
    return nextState;
  });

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
        .writeFileString(existing.grantPath, encodeStoredGrantFile(updatedGrant))
        .pipe(Effect.mapError(() => failed("Could not persist updated MCP key permissions."))),
    );
    access.remote?.invalidate(input.name);
    yield* access.audit(input.name, "update", "ok").pipe(Effect.ignore);
    const nextState = yield* refreshInternal();
    changed();
    return nextState;
  });

  const action = Effect.fn("OpenBot.mcpAccessAction")(function* (
    input: OpenBotMcpAccessAction,
  ): Effect.fn.Return<OpenBotMcpAccessResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "list": {
            const state = yield* refreshInternal();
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
            changed();
            return {
              _tag: "inviteCreated" as const,
              state,
              invite: managed.invite,
            };
          }
          case "redeemInvite": {
            const peerName = input.name?.trim() || `peer-${(yield* random.uuidV4()).slice(0, 8)}`;
            const redeemFn = options?.redeemInvite ?? redeemOpenBotMcpInvite;
            const savedInput = yield* redeemFn(input.invite, peerName).pipe(
              Effect.mapError(mapMcpError("Could not redeem MCP invite link.")),
            );
            const savePeer = options?.savePeer ?? defaultSavePeer;
            const saved = yield* savePeer(savedInput).pipe(
              Effect.mapError(mapMcpError("Could not save redeemed MCP peer server.")),
            );
            yield* access.audit(saved.name, "redeem", "ok").pipe(Effect.ignore);
            const state = yield* refreshInternal();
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
            changed();
            return { _tag: "state" as const, state };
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

  const createToolsServer = (
    grant: McpTaskGrant,
    senderId: string,
    active: () => Effect.Effect<boolean>,
    label?: string,
  ) => tools.server(grant, senderId, active, label);

  const peerServers = (): readonly StoredPeerMcpServer[] =>
    config.peerServers.map((entry) => ({ ...entry }));

  return {
    mcpRoot,
    snapshot,
    refresh,
    action,
    handleLink,
    linkAllowed,
    createToolsServer,
    peerServers,
  };
});
