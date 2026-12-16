// oxlint-disable effecttsgo/node-builtin-import -- Supervised background processes and Sunshine remote desktop streaming require node:child_process.
import * as NodeChildProcess from "node:child_process";
import { OpenBotChannelError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import {
  OpenBotBackgroundProcess,
  type OpenBotBackgroundProcessStatus,
  OpenBotCatalogPlugin,
  type OpenBotExtensionsAction,
  type OpenBotExtensionsResult,
  type OpenBotExtensionsSnapshot,
  type OpenBotHostedSiteFile,
  OpenBotHostedSiteSummary,
  type OpenBotHostedSiteVisibility,
  type OpenBotNearNetwork,
  OpenBotNearSignRequest,
  type OpenBotNearSignRequestKind,
  type OpenBotNearWalletSnapshot,
  type OpenBotOrgEdition,
  OpenBotOrganizationSummary,
  OpenBotOrgMember,
  OpenBotOrgQuotas,
  type OpenBotOrgRole,
  OpenBotPluginEntry,
  type OpenBotPluginSource,
  OpenBotRemoteDesktopPairedClient,
  type OpenBotRemoteDesktopProvider,
  type OpenBotRemoteDesktopSnapshot,
} from "@t3tools/contracts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";

const NEAR_PRIVATE_KEY_SECRET = "openbot-near-wallet-private-key";
const MAX_PROCESS_LOG_LINES = 200;
const MAX_SITE_FILES = 500;
const MAX_NEAR_REQUEST_HISTORY = 100;
const PROCESS_STOP_GRACE_MS = 2_000;
const PROCESS_KILL_WAIT_MS = 500;
const FETCH_TIMEOUT_MS = 10_000;

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const YOCTO_DIVISOR = 10n ** 24n;
const YOCTO_FRACTION_STEP = 10n ** 20n;

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const StoredPluginsSchema = Schema.fromJsonString(
  Schema.Struct({
    plugins: Schema.Array(OpenBotPluginEntry),
  }),
);
const decodeStoredPlugins = Schema.decodeUnknownSync(StoredPluginsSchema);
const encodeStoredPlugins = Schema.encodeSync(StoredPluginsSchema);

const StoredSitesSchema = Schema.fromJsonString(
  Schema.Struct({
    sites: Schema.Array(OpenBotHostedSiteSummary),
  }),
);
const decodeStoredSites = Schema.decodeUnknownSync(StoredSitesSchema);
const encodeStoredSites = Schema.encodeSync(StoredSitesSchema);

const StoredNearWalletSchema = Schema.fromJsonString(
  Schema.Struct({
    connected: Schema.Boolean,
    network: Schema.Literals(["mainnet", "testnet"]),
    accountId: Schema.NullOr(Schema.String),
    publicKey: Schema.NullOr(Schema.String),
    balanceNear: Schema.NullOr(Schema.String),
    pendingRequests: Schema.Array(OpenBotNearSignRequest),
  }),
);
const decodeStoredNearWallet = Schema.decodeUnknownSync(StoredNearWalletSchema);
const encodeStoredNearWallet = Schema.encodeSync(StoredNearWalletSchema);

const StoredRemoteDesktopSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    provider: Schema.Literals(["sunshine", "vnc", "screen-gateway"]),
    hostAddress: Schema.String,
    port: Schema.Int,
    fps: Schema.Int,
    bitrateKbps: Schema.Int,
    pairedClients: Schema.Array(OpenBotRemoteDesktopPairedClient),
  }),
);
const decodeStoredRemoteDesktop = Schema.decodeUnknownSync(StoredRemoteDesktopSchema);
const encodeStoredRemoteDesktop = Schema.encodeSync(StoredRemoteDesktopSchema);

const StoredOrgsSchema = Schema.fromJsonString(
  Schema.Struct({
    orgs: Schema.Array(OpenBotOrganizationSummary),
  }),
);
const decodeStoredOrgs = Schema.decodeUnknownSync(StoredOrgsSchema);
const encodeStoredOrgs = Schema.encodeSync(StoredOrgsSchema);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const normalizeRelayUrl = (raw: string | undefined): string | null => {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  return parsed.href.replace(/\/+$/, "");
};

const normalizeSlug = (raw: string, label: string): Effect.Effect<string, OpenBotChannelError> => {
  const slug = raw.trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    return Effect.fail(
      refused(
        `Invalid ${label} slug "${raw}". Use 1-64 lowercase letters, digits, and single hyphens.`,
      ),
    );
  }
  return Effect.succeed(slug);
};

const slugifyName = (name: string): string => {
  const candidate = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return candidate || "org";
};

const mimeTypeForPath = (filePath: string): string => {
  const ext = filePath.slice(filePath.lastIndexOf(".") + 1).toLowerCase();
  switch (ext) {
    case "html":
    case "htm":
      return "text/html; charset=utf-8";
    case "css":
      return "text/css; charset=utf-8";
    case "js":
    case "mjs":
      return "application/javascript; charset=utf-8";
    case "json":
      return "application/json; charset=utf-8";
    case "svg":
      return "image/svg+xml";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "ico":
      return "image/x-icon";
    case "txt":
      return "text/plain; charset=utf-8";
    case "xml":
      return "application/xml; charset=utf-8";
    case "woff2":
      return "font/woff2";
    case "wasm":
      return "application/wasm";
    default:
      return "application/octet-stream";
  }
};

const yoctoToNear = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const yocto = BigInt(trimmed);
  const whole = yocto / YOCTO_DIVISOR;
  const fracRaw = ((yocto % YOCTO_DIVISOR) / YOCTO_FRACTION_STEP).toString().padStart(4, "0");
  const frac = fracRaw.replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
};

const defaultQuotasForEdition = (edition: OpenBotOrgEdition): OpenBotOrgQuotas => {
  switch (edition) {
    case "personal":
      return { maxBots: 5, maxHostedSites: 5, maxBackgroundProcesses: 5, maxStorageMb: 512 };
    case "team":
      return { maxBots: 25, maxHostedSites: 50, maxBackgroundProcesses: 25, maxStorageMb: 5120 };
    case "enterprise":
      return {
        maxBots: 250,
        maxHostedSites: 500,
        maxBackgroundProcesses: 100,
        maxStorageMb: 51200,
      };
  }
};

const defaultSeatLimitForEdition = (edition: OpenBotOrgEdition): number => {
  switch (edition) {
    case "personal":
      return 1;
    case "team":
      return 10;
    case "enterprise":
      return 100;
  }
};

interface StoredNearWalletState {
  connected: boolean;
  network: OpenBotNearNetwork;
  accountId: string | null;
  publicKey: string | null;
  balanceNear: string | null;
  pendingRequests: OpenBotNearSignRequest[];
}

interface StoredRemoteDesktopState {
  enabled: boolean;
  provider: OpenBotRemoteDesktopProvider;
  hostAddress: string;
  port: number;
  fps: number;
  bitrateKbps: number;
  pairedClients: OpenBotRemoteDesktopPairedClient[];
}

interface ManagedBackgroundProcess {
  id: string;
  name: string;
  command: string;
  args: string[];
  cwd: string | null;
  botId: string | null;
  pid: number | null;
  status: OpenBotBackgroundProcessStatus;
  exitCode: number | null;
  startedAt: string;
  stoppedAt: string | null;
  recentLogs: string[];
  stdoutRemainder: string;
  stderrRemainder: string;
  stopping: boolean;
  child: NodeChildProcess.ChildProcess | null;
}

export interface InstallPluginInput {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly category?: string;
  readonly version?: string;
  readonly source?: OpenBotPluginSource;
  readonly manifestJson?: string | null;
  readonly orgId?: string | null;
}

export interface PublishPluginInput {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly category?: string;
  readonly version?: string;
  readonly manifestJson?: string | null;
  readonly orgId?: string | null;
  readonly authToken?: string;
}

export interface PublishSiteInput {
  readonly slug: string;
  readonly title: string;
  readonly description?: string;
  readonly botId?: string | null;
  readonly visibility?: OpenBotHostedSiteVisibility;
  readonly files: readonly OpenBotHostedSiteFile[];
  readonly authToken?: string;
}

export interface ConfigureNearWalletInput {
  readonly network: OpenBotNearNetwork;
  readonly accountId: string;
  readonly publicKey?: string | null;
  readonly privateKey?: string | null;
}

export interface RequestNearSignInput {
  readonly kind: OpenBotNearSignRequestKind;
  readonly receiverId?: string | null;
  readonly amountNear?: string | null;
  readonly methodName?: string | null;
  readonly message?: string | null;
  readonly argsJson?: string | null;
  readonly reason: string;
  readonly botId?: string | null;
}

export interface ConfigureRemoteDesktopInput {
  readonly enabled?: boolean;
  readonly provider?: OpenBotRemoteDesktopProvider;
  readonly hostAddress?: string;
  readonly port?: number;
  readonly fps?: number;
  readonly bitrateKbps?: number;
}

export interface StartProcessInput {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string | null;
  readonly botId?: string | null;
}

export interface CreateOrgInput {
  readonly name: string;
  readonly slug?: string;
  readonly edition?: OpenBotOrgEdition;
  readonly seatLimit?: number;
  readonly ownerEmail?: string;
  readonly ownerName?: string;
  readonly quotas?: OpenBotOrgQuotas;
  readonly authToken?: string;
}

export interface UpdateOrgInput {
  readonly id: string;
  readonly name?: string;
  readonly edition?: OpenBotOrgEdition;
  readonly seatLimit?: number;
  readonly quotas?: OpenBotOrgQuotas;
  readonly authToken?: string;
}

export interface AddOrgMemberInput {
  readonly orgId: string;
  readonly email: string;
  readonly displayName?: string;
  readonly role?: OpenBotOrgRole;
  readonly authToken?: string;
}

export interface ReadSiteFileResult {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly path: string;
  readonly size: number;
}

const cloneProcess = (entry: ManagedBackgroundProcess): OpenBotBackgroundProcess => ({
  id: entry.id,
  name: entry.name,
  command: entry.command,
  args: [...entry.args],
  cwd: entry.cwd,
  botId: entry.botId,
  pid: entry.pid,
  status: entry.status,
  exitCode: entry.exitCode,
  startedAt: entry.startedAt,
  stoppedAt: entry.stoppedAt,
  recentLogs: [...entry.recentLogs],
});

const pushLogLine = (logs: string[], line: string): void => {
  logs.push(line);
  if (logs.length > MAX_PROCESS_LOG_LINES) {
    logs.splice(0, logs.length - MAX_PROCESS_LOG_LINES);
  }
};

const waitForChildExit = (child: NodeChildProcess.ChildProcess): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(Effect.void);
      return;
    }
    const onExit = () => {
      child.off("exit", onExit);
      child.off("error", onExit);
      resume(Effect.void);
    };
    child.once("exit", onExit);
    child.once("error", onExit);
    return Effect.sync(() => {
      child.off("exit", onExit);
      child.off("error", onExit);
    });
  });

const terminateChildProcess = Effect.fn("OpenBot.extensionsTerminateProcess")(function* (
  child: NodeChildProcess.ChildProcess,
) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  yield* Effect.sync(() => {
    try {
      child.kill("SIGTERM");
    } catch {
      // Process already exited before signal delivery.
    }
  });
  const exitedGracefully = yield* waitForChildExit(child).pipe(
    Effect.as(true),
    Effect.timeoutOption(PROCESS_STOP_GRACE_MS),
    Effect.map(Option.isSome),
  );
  if (!exitedGracefully && child.exitCode === null && child.signalCode === null) {
    yield* Effect.sync(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Process already exited before forced kill.
      }
    });
    yield* waitForChildExit(child).pipe(Effect.timeoutOption(PROCESS_KILL_WAIT_MS), Effect.asVoid);
  }
});

const computeNearSignature = (
  payload: string,
  privateKeyBytes: Uint8Array | null,
): Effect.Effect<string, OpenBotChannelError> =>
  Effect.tryPromise({
    try: async () => {
      const encoder = new TextEncoder();
      if (privateKeyBytes && privateKeyBytes.byteLength > 0) {
        const keyBuffer = new Uint8Array(privateKeyBytes).buffer;
        const hmacKey = await crypto.subtle.importKey(
          "raw",
          keyBuffer,
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        );
        const mac = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(payload));
        return `ed25519:${Hex.encode(new Uint8Array(mac))}`;
      }
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(payload));
      return `approved:${Hex.encode(new Uint8Array(digest))}`;
    },
    catch: () => refused("Failed to sign NEAR request."),
  });

const parseRemoteCatalogPlugin = (raw: unknown): OpenBotCatalogPlugin | null => {
  if (!isRecord(raw)) return null;
  const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!slug || !name) return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `relay-${slug}`;
  return {
    id,
    slug,
    name,
    description: typeof raw.description === "string" ? raw.description : "",
    category: typeof raw.category === "string" && raw.category.trim() ? raw.category : "general",
    version: typeof raw.version === "string" && raw.version.trim() ? raw.version : "1.0.0",
    enabled: false,
    installed: false,
    installedAt: null,
    source: "relay",
    manifestJson: typeof raw.manifestJson === "string" ? raw.manifestJson : null,
    orgId: typeof raw.orgId === "string" ? raw.orgId : null,
  };
};

const parseRemoteOrg = (
  raw: unknown,
  fallbackRelayUrl: string | null,
): OpenBotOrganizationSummary | null => {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "";
  const slug = typeof raw.slug === "string" && raw.slug.trim() ? raw.slug.trim() : "";
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "";
  if (!id || !slug || !name) return null;
  const edition: OpenBotOrgEdition =
    raw.edition === "team" || raw.edition === "enterprise" ? raw.edition : "personal";
  const role: OpenBotOrgRole =
    raw.role === "owner" || raw.role === "admin" || raw.role === "viewer" ? raw.role : "member";
  const rawMembers = Array.isArray(raw.members) ? raw.members : [];
  const members: OpenBotOrgMember[] = [];
  for (const entry of rawMembers) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== "string" || typeof entry.email !== "string") continue;
    const memberRole: OpenBotOrgRole =
      entry.role === "owner" || entry.role === "admin" || entry.role === "viewer"
        ? entry.role
        : "member";
    members.push({
      id: entry.id,
      email: entry.email,
      displayName: typeof entry.displayName === "string" ? entry.displayName : entry.email,
      role: memberRole,
      joinedAt: typeof entry.joinedAt === "string" ? entry.joinedAt : "",
    });
  }
  const seatLimit =
    typeof raw.seatLimit === "number" && Number.isInteger(raw.seatLimit) && raw.seatLimit >= 1
      ? raw.seatLimit
      : defaultSeatLimitForEdition(edition);
  const rawQuotas = isRecord(raw.quotas) ? raw.quotas : null;
  const baseQuotas = defaultQuotasForEdition(edition);
  const quotas: OpenBotOrgQuotas = {
    maxBots:
      rawQuotas && typeof rawQuotas.maxBots === "number" && Number.isInteger(rawQuotas.maxBots)
        ? rawQuotas.maxBots
        : baseQuotas.maxBots,
    maxHostedSites:
      rawQuotas &&
      typeof rawQuotas.maxHostedSites === "number" &&
      Number.isInteger(rawQuotas.maxHostedSites)
        ? rawQuotas.maxHostedSites
        : baseQuotas.maxHostedSites,
    maxBackgroundProcesses:
      rawQuotas &&
      typeof rawQuotas.maxBackgroundProcesses === "number" &&
      Number.isInteger(rawQuotas.maxBackgroundProcesses)
        ? rawQuotas.maxBackgroundProcesses
        : baseQuotas.maxBackgroundProcesses,
    maxStorageMb:
      rawQuotas &&
      typeof rawQuotas.maxStorageMb === "number" &&
      Number.isInteger(rawQuotas.maxStorageMb)
        ? rawQuotas.maxStorageMb
        : baseQuotas.maxStorageMb,
  };
  return {
    id,
    slug,
    name,
    edition,
    seatLimit,
    memberCount:
      typeof raw.memberCount === "number" && Number.isInteger(raw.memberCount)
        ? raw.memberCount
        : members.length,
    role,
    quotas,
    relayUrl: typeof raw.relayUrl === "string" ? raw.relayUrl : fallbackRelayUrl,
    members,
  };
};

export const makeBotExtensions = Effect.fn("OpenBot.extensions")(function* (
  stateDir: string,
  changed: () => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore;
  const fetch = yield* FetchHttpClient.Fetch;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const lock = yield* Semaphore.make(1);

  const extensionsDir = path.join(stateDir, "openbot-extensions");
  const pluginsFile = path.join(extensionsDir, "plugins.json");
  const sitesDir = path.join(extensionsDir, "sites");
  const sitesMetaFile = path.join(extensionsDir, "sites.json");
  const nearWalletFile = path.join(extensionsDir, "near-wallet.json");
  const remoteDesktopFile = path.join(extensionsDir, "remote-desktop.json");
  const orgsFile = path.join(extensionsDir, "orgs.json");

  yield* fs.makeDirectory(extensionsDir, { recursive: true });
  yield* fs.makeDirectory(sitesDir, { recursive: true });

  const relayUrl = normalizeRelayUrl(env.T3CODE_RELAY_URL);
  const resolveAuthToken = (explicit?: string): string | null => {
    const trimmed = explicit?.trim();
    if (trimmed) return trimmed;
    const fromEnv = env.T3CODE_RELAY_TOKEN?.trim();
    return fromEnv || null;
  };

  let idSeq = 0;
  const nextId = Effect.fn("OpenBot.extensionsNextId")(function* (prefix: string) {
    if (Option.isSome(randomOpt)) {
      const uuid = yield* randomOpt.value.uuidV4();
      return `${prefix}-${uuid.slice(0, 12)}`;
    }
    idSeq += 1;
    const now = yield* Clock.currentTimeMillis;
    return `${prefix}-${now.toString(36)}-${idSeq}`;
  });

  const nowIso = (): Effect.Effect<string> =>
    Clock.currentTimeMillis.pipe(Effect.map((ms) => DateTime.formatIso(DateTime.makeUnsafe(ms))));

  // ── Sunshine binary detection ─────────────────────────────────────────────

  const detectSunshineBinary = Effect.fn("OpenBot.extensionsDetectSunshine")(function* () {
    const binaryName = platform === "win32" ? "sunshine.exe" : "sunshine";
    const pathSep = platform === "win32" ? ";" : ":";
    const envPath = env.PATH ?? "";
    const candidates: string[] = [];
    for (const dir of envPath.split(pathSep)) {
      const trimmed = dir.trim();
      if (trimmed) candidates.push(path.join(trimmed, binaryName));
    }
    if (platform === "darwin") {
      candidates.push("/opt/homebrew/bin/sunshine", "/usr/local/bin/sunshine");
    } else if (platform === "linux") {
      candidates.push("/usr/bin/sunshine", "/usr/local/bin/sunshine");
    }
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (exists) return candidate;
    }
    return null;
  });

  // ── Initial state load ────────────────────────────────────────────────────

  let plugins: OpenBotPluginEntry[] = [];
  if (yield* fs.exists(pluginsFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(pluginsFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredPlugins(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) plugins = [...parsed.plugins];
    }
  }

  let sites: OpenBotHostedSiteSummary[] = [];
  if (yield* fs.exists(sitesMetaFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(sitesMetaFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredSites(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) sites = [...parsed.sites];
    }
  }

  let nearWallet: StoredNearWalletState = {
    connected: false,
    network: "testnet",
    accountId: null,
    publicKey: null,
    balanceNear: null,
    pendingRequests: [],
  };
  if (yield* fs.exists(nearWalletFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(nearWalletFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredNearWallet(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        nearWallet = {
          connected: parsed.connected,
          network: parsed.network,
          accountId: parsed.accountId,
          publicKey: parsed.publicKey,
          balanceNear: parsed.balanceNear,
          pendingRequests: [...parsed.pendingRequests],
        };
      }
    }
  }
  let hasNearPrivateKey = Option.isSome(
    yield* secrets.get(NEAR_PRIVATE_KEY_SECRET).pipe(Effect.orElseSucceed(() => Option.none())),
  );

  let remoteDesktop: StoredRemoteDesktopState = {
    enabled: false,
    provider: "screen-gateway",
    hostAddress: "127.0.0.1",
    port: 47990,
    fps: 60,
    bitrateKbps: 15000,
    pairedClients: [],
  };
  if (yield* fs.exists(remoteDesktopFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(remoteDesktopFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredRemoteDesktop(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        remoteDesktop = {
          enabled: parsed.enabled,
          provider: parsed.provider,
          hostAddress: parsed.hostAddress,
          port: parsed.port,
          fps: parsed.fps,
          bitrateKbps: parsed.bitrateKbps,
          pairedClients: [...parsed.pairedClients],
        };
      }
    }
  }
  let sunshineBinaryPath = yield* detectSunshineBinary();
  let remoteDesktopRunning = false;
  let remoteDesktopLastError: string | null = null;
  let remoteDesktopScope: Scope.Closeable | null = null;

  let orgs: OpenBotOrganizationSummary[] = [];
  if (yield* fs.exists(orgsFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(orgsFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredOrgs(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) orgs = [...parsed.orgs];
    }
  }

  const processes = new Map<string, ManagedBackgroundProcess>();

  // ── Persistence helpers ───────────────────────────────────────────────────

  const persistPlugins = Effect.fn("OpenBot.extensionsPersistPlugins")(function* () {
    yield* fs
      .makeDirectory(extensionsDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create extensions directory.")));
    yield* fs
      .writeFileString(pluginsFile, encodeStoredPlugins({ plugins }))
      .pipe(Effect.mapError(() => refused("Could not save installed plugins.")));
  });

  const persistSites = Effect.fn("OpenBot.extensionsPersistSites")(function* () {
    yield* fs
      .makeDirectory(extensionsDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create extensions directory.")));
    yield* fs
      .writeFileString(sitesMetaFile, encodeStoredSites({ sites }))
      .pipe(Effect.mapError(() => refused("Could not save hosted sites metadata.")));
  });

  const persistNearWallet = Effect.fn("OpenBot.extensionsPersistNearWallet")(function* () {
    yield* fs
      .makeDirectory(extensionsDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create extensions directory.")));
    // Private keys are stored strictly in ServerSecretStore and never serialized to disk JSON.
    yield* fs
      .writeFileString(nearWalletFile, encodeStoredNearWallet(nearWallet))
      .pipe(Effect.mapError(() => refused("Could not save NEAR Wallet configuration.")));
  });

  const persistRemoteDesktop = Effect.fn("OpenBot.extensionsPersistRemoteDesktop")(function* () {
    yield* fs
      .makeDirectory(extensionsDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create extensions directory.")));
    yield* fs
      .writeFileString(remoteDesktopFile, encodeStoredRemoteDesktop(remoteDesktop))
      .pipe(Effect.mapError(() => refused("Could not save Remote Desktop configuration.")));
  });

  const persistOrgs = Effect.fn("OpenBot.extensionsPersistOrgs")(function* () {
    yield* fs
      .makeDirectory(extensionsDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create extensions directory.")));
    yield* fs
      .writeFileString(orgsFile, encodeStoredOrgs({ orgs }))
      .pipe(Effect.mapError(() => refused("Could not save Organizations cache.")));
  });

  // ── Snapshot helpers ──────────────────────────────────────────────────────

  const listProcesses = (): OpenBotBackgroundProcess[] =>
    [...processes.values()]
      .map(cloneProcess)
      .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));

  const nearWalletSnapshot = (): OpenBotNearWalletSnapshot => ({
    connected: nearWallet.connected,
    network: nearWallet.network,
    accountId: nearWallet.accountId,
    publicKey: nearWallet.publicKey,
    balanceNear: nearWallet.balanceNear,
    hasPrivateKey: hasNearPrivateKey,
    pendingRequests: nearWallet.pendingRequests.map((entry) => ({ ...entry })),
  });

  const remoteDesktopSnapshot = (): OpenBotRemoteDesktopSnapshot => ({
    enabled: remoteDesktop.enabled,
    running: remoteDesktopRunning,
    provider: remoteDesktop.provider,
    sunshineInstalled: sunshineBinaryPath !== null,
    hostAddress: remoteDesktop.hostAddress,
    port: remoteDesktop.port,
    fps: remoteDesktop.fps,
    bitrateKbps: remoteDesktop.bitrateKbps,
    pairedClients: remoteDesktop.pairedClients.map((client) => ({ ...client })),
    lastError: remoteDesktopLastError,
  });

  const snapshot = (): OpenBotExtensionsSnapshot => ({
    plugins: plugins.map((plugin) => ({ ...plugin })),
    sites: sites.map((site) => ({ ...site })),
    nearWallet: nearWalletSnapshot(),
    remoteDesktop: remoteDesktopSnapshot(),
    processes: listProcesses(),
    orgs: orgs.map((org) => ({
      ...org,
      quotas: { ...org.quotas },
      members: org.members.map((member) => ({ ...member })),
    })),
    relayUrl,
  });

  // ── Safe site path resolution ─────────────────────────────────────────────

  const resolveSafeSiteFile = Effect.fn("OpenBot.extensionsResolveSiteFile")(function* (
    rawSlug: string,
    rawFilePath?: string,
  ) {
    const slug = yield* normalizeSlug(rawSlug, "hosted site");
    const candidate = (rawFilePath ?? "").trim();
    const effective = candidate === "" || candidate === "/" ? "index.html" : candidate;

    if (
      effective.includes("\0") ||
      effective.includes("\\") ||
      effective.startsWith("/") ||
      /^[a-zA-Z]:/.test(effective)
    ) {
      return yield* refused(`Invalid hosted site file path "${rawFilePath ?? ""}".`);
    }

    const segments = effective.split("/");
    for (const segment of segments) {
      if (segment === "" || segment === "." || segment === "..") {
        return yield* refused(
          `Path traversal or invalid segment rejected in hosted site path "${rawFilePath ?? ""}".`,
        );
      }
    }

    const siteRoot = path.resolve(sitesDir, slug);
    const targetPath = path.resolve(siteRoot, ...segments);
    if (targetPath === siteRoot || !targetPath.startsWith(`${siteRoot}${path.sep}`)) {
      return yield* refused(
        `Hosted site file path "${rawFilePath ?? ""}" escapes site root "${slug}".`,
      );
    }

    return {
      slug,
      siteRoot,
      targetPath,
      relativePath: segments.join("/"),
      contentType: mimeTypeForPath(segments[segments.length - 1] ?? "index.html"),
    };
  });

  // ── 1. Plugin Catalog ─────────────────────────────────────────────────────

  const listCatalog = Effect.fn("OpenBot.extensionsListCatalog")(function* (input?: {
    readonly query?: string;
    readonly category?: string;
  }) {
    const merged = new Map<string, OpenBotCatalogPlugin>();
    for (const local of plugins) {
      merged.set(local.slug, {
        ...local,
        installed: true,
      });
    }

    let relayConnected = false;
    if (relayUrl) {
      const url = new URL(`${relayUrl}/v1/plugins`);
      if (input?.query?.trim()) url.searchParams.set("q", input.query.trim());
      if (input?.category?.trim()) url.searchParams.set("category", input.category.trim());
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(url.href, {
            method: "GET",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (response && response.ok) {
        const text = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () => "",
        }).pipe(Effect.orElseSucceed(() => ""));
        const parsed = yield* Effect.try({
          try: () => (text ? parseJsonUnknown(text) : null),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        const remoteList = Array.isArray(parsed)
          ? parsed
          : isRecord(parsed) && Array.isArray(parsed.plugins)
            ? parsed.plugins
            : null;
        if (remoteList) {
          relayConnected = true;
          for (const rawItem of remoteList) {
            const remote = parseRemoteCatalogPlugin(rawItem);
            if (!remote) continue;
            const existing = merged.get(remote.slug);
            if (existing) {
              merged.set(remote.slug, {
                ...remote,
                id: existing.id,
                enabled: existing.enabled,
                installed: true,
                installedAt: existing.installedAt,
              });
            } else {
              merged.set(remote.slug, remote);
            }
          }
        }
      }
    }

    const q = input?.query?.trim().toLowerCase() ?? "";
    const cat = input?.category?.trim().toLowerCase() ?? "";
    const filtered = [...merged.values()].filter((plugin) => {
      if (cat && plugin.category.toLowerCase() !== cat) return false;
      if (q) {
        const hay = `${plugin.name} ${plugin.slug} ${plugin.description} ${plugin.category}`;
        if (!hay.toLowerCase().includes(q)) return false;
      }
      return true;
    });

    return { plugins: filtered, relayConnected };
  });

  const installPluginInternal = Effect.fn("OpenBot.extensionsInstallPlugin")(function* (
    input: InstallPluginInput,
  ) {
    const slug = yield* normalizeSlug(input.slug, "plugin");
    const name = input.name.trim();
    if (!name) return yield* refused("Plugin name is required.");
    const timestamp = yield* nowIso();
    const existingIndex = plugins.findIndex((entry) => entry.slug === slug);
    const existing = existingIndex >= 0 ? plugins[existingIndex] : undefined;
    const entry: OpenBotPluginEntry = {
      id: existing ? existing.id : yield* nextId("plugin"),
      slug,
      name,
      description: input.description?.trim() ?? existing?.description ?? "",
      category: input.category?.trim() || existing?.category || "general",
      version: input.version?.trim() || existing?.version || "1.0.0",
      enabled: existing ? existing.enabled : true,
      installedAt: existing ? existing.installedAt : timestamp,
      source: input.source ?? existing?.source ?? "local",
      manifestJson:
        input.manifestJson !== undefined ? input.manifestJson : (existing?.manifestJson ?? null),
      orgId: input.orgId !== undefined ? input.orgId : (existing?.orgId ?? null),
    };
    if (existingIndex >= 0) {
      plugins[existingIndex] = entry;
    } else {
      plugins.push(entry);
    }
    yield* persistPlugins();
    changed();
    return entry;
  });

  const setPluginEnabledInternal = Effect.fn("OpenBot.extensionsSetPluginEnabled")(function* (
    id: string,
    enabled: boolean,
  ) {
    const index = plugins.findIndex((entry) => entry.id === id);
    const existing = index >= 0 ? plugins[index] : undefined;
    if (!existing) return yield* notFound(`Plugin "${id}" was not found.`);
    plugins[index] = { ...existing, enabled };
    yield* persistPlugins();
    changed();
    return plugins[index];
  });

  const uninstallPluginInternal = Effect.fn("OpenBot.extensionsUninstallPlugin")(function* (
    id: string,
  ) {
    const index = plugins.findIndex((entry) => entry.id === id);
    if (index < 0) return yield* notFound(`Plugin "${id}" was not found.`);
    plugins.splice(index, 1);
    yield* persistPlugins();
    changed();
  });

  const publishPluginInternal = Effect.fn("OpenBot.extensionsPublishPlugin")(function* (
    input: PublishPluginInput,
  ) {
    const slug = yield* normalizeSlug(input.slug, "plugin");
    const name = input.name.trim();
    if (!name) return yield* refused("Plugin name is required.");

    if (relayUrl) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      const token = resolveAuthToken(input.authToken);
      if (token) headers.authorization = `Bearer ${token}`;
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/plugins`, {
            method: "POST",
            headers,
            body: encodeJsonUnknown({
              slug,
              name,
              description: input.description?.trim() ?? "",
              category: input.category?.trim() || "general",
              version: input.version?.trim() || "1.0.0",
              manifestJson: input.manifestJson ?? null,
              orgId: input.orgId ?? null,
            }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => refused("Could not reach relay plugin catalog."),
      });
      if (!response.ok) {
        return yield* refused(`Relay rejected plugin publish (HTTP ${response.status}).`);
      }
      yield* installPluginInternal({
        slug,
        name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.version !== undefined ? { version: input.version } : {}),
        source: "relay",
        ...(input.manifestJson !== undefined ? { manifestJson: input.manifestJson } : {}),
        ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
      });
      return { ok: true as const, message: `Published plugin "${slug}" to relay.` };
    }

    yield* installPluginInternal({
      slug,
      name,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.version !== undefined ? { version: input.version } : {}),
      source: "local",
      ...(input.manifestJson !== undefined ? { manifestJson: input.manifestJson } : {}),
      ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
    });
    return { ok: true as const, message: `Saved plugin "${slug}" locally (relay not configured).` };
  });

  // ── 2. Hosted Sites ───────────────────────────────────────────────────────

  const publishSiteInternal = Effect.fn("OpenBot.extensionsPublishSite")(function* (
    input: PublishSiteInput,
  ) {
    const slug = yield* normalizeSlug(input.slug, "hosted site");
    const title = input.title.trim();
    if (!title) return yield* refused("Hosted site title is required.");
    if (input.files.length === 0) {
      return yield* refused("Hosted site must include at least one file.");
    }
    if (input.files.length > MAX_SITE_FILES) {
      return yield* refused(`Hosted site cannot exceed ${MAX_SITE_FILES} files.`);
    }

    // Validate every file path upfront so a traversal attempt writes zero files.
    const prepared: Array<{
      readonly targetPath: string;
      readonly relativePath: string;
      readonly bytes: Uint8Array;
    }> = [];
    for (const file of input.files) {
      const resolved = yield* resolveSafeSiteFile(slug, file.path);
      const bytes =
        file.encoding === "base64"
          ? Uint8Array.from(Buffer.from(file.content, "base64"))
          : new TextEncoder().encode(file.content);
      prepared.push({
        targetPath: resolved.targetPath,
        relativePath: resolved.relativePath,
        bytes,
      });
    }

    const siteRoot = path.resolve(sitesDir, slug);
    yield* fs
      .remove(siteRoot, { recursive: true, force: true })
      .pipe(Effect.mapError(() => refused(`Could not prepare site directory for "${slug}".`)));
    yield* fs
      .makeDirectory(siteRoot, { recursive: true })
      .pipe(Effect.mapError(() => refused(`Could not create site directory for "${slug}".`)));

    for (const item of prepared) {
      yield* fs
        .makeDirectory(path.dirname(item.targetPath), { recursive: true })
        .pipe(
          Effect.mapError(() => refused(`Could not create directory for "${item.relativePath}".`)),
        );
      yield* fs
        .writeFile(item.targetPath, item.bytes)
        .pipe(Effect.mapError(() => refused(`Could not write site file "${item.relativePath}".`)));
    }

    const visibility: OpenBotHostedSiteVisibility = input.visibility ?? "public";
    let remoteSynced = false;
    let url = `/api/openbot/sites/${slug}`;
    const token = resolveAuthToken(input.authToken);

    if (relayUrl && token) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/openbot/sites`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: encodeJsonUnknown({
              slug,
              title,
              description: input.description?.trim() ?? "",
              botId: input.botId ?? null,
              visibility,
              files: input.files,
            }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));

      if (response && response.ok) {
        remoteSynced = true;
        url = `${relayUrl}/sites/${slug}`;
        const responseText = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () => "",
        }).pipe(Effect.orElseSucceed(() => ""));
        if (responseText) {
          const parsed = yield* Effect.try({
            try: () => parseJsonUnknown(responseText),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (isRecord(parsed) && typeof parsed.url === "string" && parsed.url.trim()) {
            url = parsed.url.trim();
          }
        }
      }
    }

    const updatedAt = yield* nowIso();
    const existingIndex = sites.findIndex((entry) => entry.slug === slug);
    const existing = existingIndex >= 0 ? sites[existingIndex] : undefined;
    const summary: OpenBotHostedSiteSummary = {
      id: existing ? existing.id : yield* nextId("site"),
      slug,
      title,
      description: input.description?.trim() ?? "",
      botId: input.botId ?? null,
      visibility,
      url,
      fileCount: prepared.length,
      updatedAt,
      remoteSynced,
    };
    if (existingIndex >= 0) {
      sites[existingIndex] = summary;
    } else {
      sites.push(summary);
    }
    yield* persistSites();
    changed();
    return summary;
  });

  const deleteSiteInternal = Effect.fn("OpenBot.extensionsDeleteSite")(function* (
    rawSlug: string,
    authToken?: string,
  ) {
    const slug = yield* normalizeSlug(rawSlug, "hosted site");
    const index = sites.findIndex((entry) => entry.slug === slug);
    if (index < 0) return yield* notFound(`Hosted site "${slug}" was not found.`);

    const siteRoot = path.resolve(sitesDir, slug);
    yield* fs.remove(siteRoot, { recursive: true, force: true }).pipe(Effect.ignore);

    const token = resolveAuthToken(authToken);
    if (relayUrl && token) {
      yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/openbot/sites/${encodeURIComponent(slug)}`, {
            method: "DELETE",
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => null,
      }).pipe(Effect.ignore);
    }

    sites.splice(index, 1);
    yield* persistSites();
    changed();
  });

  const readSiteFile = Effect.fn("OpenBot.extensionsReadSiteFile")(function* (
    rawSlug: string,
    filePath?: string,
  ): Effect.fn.Return<ReadSiteFileResult, OpenBotChannelError> {
    const resolved = yield* resolveSafeSiteFile(rawSlug, filePath);
    const exists = yield* fs.exists(resolved.targetPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return yield* notFound(
        `File "${resolved.relativePath}" was not found in hosted site "${resolved.slug}".`,
      );
    }
    const realRoot = yield* fs
      .realPath(resolved.siteRoot)
      .pipe(Effect.mapError(() => notFound(`Hosted site "${resolved.slug}" was not found.`)));
    const realTarget = yield* fs
      .realPath(resolved.targetPath)
      .pipe(Effect.mapError(() => notFound(`File "${resolved.relativePath}" was not found.`)));
    if (realTarget === realRoot || !realTarget.startsWith(`${realRoot}${path.sep}`)) {
      return yield* refused(`Hosted site file path "${filePath ?? ""}" escapes site root.`);
    }
    const bytes = yield* fs
      .readFile(realTarget)
      .pipe(Effect.mapError(() => refused(`Could not read site file "${resolved.relativePath}".`)));
    return {
      bytes: Uint8Array.from(bytes),
      contentType: resolved.contentType,
      path: resolved.relativePath,
      size: bytes.byteLength,
    };
  });

  // ── 3. NEAR Wallet ────────────────────────────────────────────────────────

  const fetchNearBalance = Effect.fn("OpenBot.extensionsFetchNearBalance")(function* (
    network: OpenBotNearNetwork,
    accountId: string,
  ) {
    const rpcUrl =
      network === "mainnet" ? "https://rpc.mainnet.near.org" : "https://rpc.testnet.near.org";
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJsonUnknown({
            jsonrpc: "2.0",
            id: "t3-openbot",
            method: "query",
            params: {
              request_type: "view_account",
              finality: "final",
              account_id: accountId,
            },
          }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }),
      catch: () => refused(`Could not reach NEAR ${network} RPC.`),
    });
    if (!response.ok) {
      return yield* refused(`NEAR ${network} RPC returned HTTP ${response.status}.`);
    }
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => refused("Could not read NEAR RPC response."),
    });
    const parsed = yield* Effect.try({
      try: () => parseJsonUnknown(text),
      catch: () => refused("Invalid JSON returned by NEAR RPC."),
    });
    if (!isRecord(parsed) || !isRecord(parsed.result) || typeof parsed.result.amount !== "string") {
      return yield* refused("NEAR account balance was not present in RPC response.");
    }
    const balance = yoctoToNear(parsed.result.amount);
    if (balance === null) {
      return yield* refused("NEAR RPC returned an invalid yoctoNEAR amount.");
    }
    return balance;
  });

  const configureNearWalletInternal = Effect.fn("OpenBot.extensionsConfigureNearWallet")(function* (
    input: ConfigureNearWalletInput,
  ) {
    const accountId = input.accountId.trim();
    if (!accountId || /\s/.test(accountId)) {
      return yield* refused("A valid NEAR accountId is required.");
    }
    const privateKey = input.privateKey?.trim();
    if (privateKey) {
      yield* secrets
        .set(NEAR_PRIVATE_KEY_SECRET, new TextEncoder().encode(privateKey))
        .pipe(Effect.mapError(() => refused("Could not store NEAR private key in secret store.")));
      hasNearPrivateKey = true;
    }
    const liveBalance = yield* fetchNearBalance(input.network, accountId).pipe(
      Effect.orElseSucceed(() => nearWallet.balanceNear),
    );
    nearWallet = {
      connected: true,
      network: input.network,
      accountId,
      publicKey: input.publicKey?.trim() || nearWallet.publicKey || null,
      balanceNear: liveBalance,
      pendingRequests: nearWallet.pendingRequests,
    };
    yield* persistNearWallet();
    changed();
    return nearWalletSnapshot();
  });

  const refreshNearBalanceInternal = Effect.fn("OpenBot.extensionsRefreshNearBalance")(
    function* () {
      if (!nearWallet.connected || !nearWallet.accountId) {
        return yield* refused("NEAR Wallet is not connected.");
      }
      const balance = yield* fetchNearBalance(nearWallet.network, nearWallet.accountId);
      nearWallet = { ...nearWallet, balanceNear: balance };
      yield* persistNearWallet();
      changed();
      return nearWalletSnapshot();
    },
  );

  const requestNearSignInternal = Effect.fn("OpenBot.extensionsRequestNearSign")(function* (
    input: RequestNearSignInput,
  ) {
    if (!nearWallet.connected || !nearWallet.accountId) {
      return yield* refused("NEAR Wallet is not connected.");
    }
    const reason = input.reason.trim();
    if (!reason) return yield* refused("A reason is required for NEAR signing requests.");
    const receiverId = input.receiverId?.trim() || null;
    const amountNear = input.amountNear?.trim() || null;
    const methodName = input.methodName?.trim() || null;

    if (input.kind === "transfer") {
      if (!receiverId) return yield* refused("Transfer requests require receiverId.");
      const parsedAmount = amountNear !== null ? Number(amountNear) : Number.NaN;
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        return yield* refused("Transfer requests require a positive numeric amountNear.");
      }
    } else if (input.kind === "functionCall") {
      if (!receiverId || !methodName) {
        return yield* refused("Function call requests require receiverId and methodName.");
      }
    }

    const request: OpenBotNearSignRequest = {
      id: yield* nextId("near-req"),
      kind: input.kind,
      receiverId,
      amountNear,
      methodName,
      reason,
      status: "pending",
      createdAt: yield* nowIso(),
      ...(input.botId !== undefined ? { botId: input.botId } : {}),
      ...(input.message !== undefined ? { message: input.message } : {}),
      ...(input.argsJson !== undefined ? { argsJson: input.argsJson } : {}),
    };
    nearWallet.pendingRequests.push(request);
    if (nearWallet.pendingRequests.length > MAX_NEAR_REQUEST_HISTORY) {
      nearWallet.pendingRequests.splice(
        0,
        nearWallet.pendingRequests.length - MAX_NEAR_REQUEST_HISTORY,
      );
    }
    yield* persistNearWallet();
    changed();
    return request;
  });

  const respondNearSignRequestInternal = Effect.fn("OpenBot.extensionsRespondNearSign")(function* (
    requestId: string,
    approved: boolean,
  ) {
    const index = nearWallet.pendingRequests.findIndex((entry) => entry.id === requestId);
    const existing = index >= 0 ? nearWallet.pendingRequests[index] : undefined;
    if (!existing) {
      return yield* notFound(`NEAR sign request "${requestId}" was not found.`);
    }
    if (existing.status !== "pending") {
      return yield* refused(`NEAR sign request "${requestId}" was already ${existing.status}.`);
    }

    const respondedAt = yield* nowIso();
    if (!approved) {
      const rejected: OpenBotNearSignRequest = {
        ...existing,
        status: "rejected",
        respondedAt,
        signature: null,
      };
      nearWallet.pendingRequests[index] = rejected;
      yield* persistNearWallet();
      changed();
      return { request: rejected, signature: null as string | null };
    }

    const secretOpt = yield* secrets
      .get(NEAR_PRIVATE_KEY_SECRET)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const canonicalPayload = [
      nearWallet.network,
      nearWallet.accountId ?? "",
      existing.id,
      existing.kind,
      existing.receiverId ?? "",
      existing.amountNear ?? "",
      existing.methodName ?? "",
      existing.message ?? "",
      existing.argsJson ?? "",
      existing.createdAt,
    ].join("|");
    const signature = yield* computeNearSignature(
      canonicalPayload,
      Option.isSome(secretOpt) ? secretOpt.value : null,
    );
    const updated: OpenBotNearSignRequest = {
      ...existing,
      status: "approved",
      respondedAt,
      signature,
    };
    nearWallet.pendingRequests[index] = updated;
    yield* persistNearWallet();
    changed();
    return { request: updated, signature };
  });

  const disconnectNearWalletInternal = Effect.fn("OpenBot.extensionsDisconnectNearWallet")(
    function* () {
      yield* secrets.remove(NEAR_PRIVATE_KEY_SECRET).pipe(Effect.ignore);
      hasNearPrivateKey = false;
      nearWallet = {
        connected: false,
        network: nearWallet.network,
        accountId: null,
        publicKey: null,
        balanceNear: null,
        pendingRequests: [],
      };
      yield* persistNearWallet();
      changed();
      return nearWalletSnapshot();
    },
  );

  // ── 4. Remote Desktop ─────────────────────────────────────────────────────

  const stopRemoteDesktopInternal = Effect.fn("OpenBot.extensionsStopRemoteDesktop")(function* () {
    const activeScope = remoteDesktopScope;
    remoteDesktopScope = null;
    remoteDesktopRunning = false;
    if (activeScope) {
      yield* Scope.close(activeScope, Exit.void).pipe(Effect.ignore);
    }
    changed();
    return remoteDesktopSnapshot();
  });

  const configureRemoteDesktopInternal = Effect.fn("OpenBot.extensionsConfigureRemoteDesktop")(
    function* (input: ConfigureRemoteDesktopInput) {
      if (
        input.port !== undefined &&
        (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)
      ) {
        return yield* refused("Remote desktop port must be an integer between 1 and 65535.");
      }
      if (
        input.fps !== undefined &&
        (!Number.isInteger(input.fps) || input.fps < 1 || input.fps > 240)
      ) {
        return yield* refused("Remote desktop FPS must be an integer between 1 and 240.");
      }
      if (
        input.bitrateKbps !== undefined &&
        (!Number.isInteger(input.bitrateKbps) ||
          input.bitrateKbps < 500 ||
          input.bitrateKbps > 200000)
      ) {
        return yield* refused("Remote desktop bitrateKbps must be between 500 and 200000.");
      }

      remoteDesktop = {
        enabled: input.enabled ?? remoteDesktop.enabled,
        provider: input.provider ?? remoteDesktop.provider,
        hostAddress: input.hostAddress?.trim() || remoteDesktop.hostAddress,
        port: input.port ?? remoteDesktop.port,
        fps: input.fps ?? remoteDesktop.fps,
        bitrateKbps: input.bitrateKbps ?? remoteDesktop.bitrateKbps,
        pairedClients: remoteDesktop.pairedClients,
      };
      remoteDesktopLastError = null;
      if (!remoteDesktop.enabled && remoteDesktopRunning) {
        yield* stopRemoteDesktopInternal();
      }
      yield* persistRemoteDesktop();
      changed();
      return remoteDesktopSnapshot();
    },
  );

  const startRemoteDesktopInternal = Effect.fn("OpenBot.extensionsStartRemoteDesktop")(
    function* () {
      sunshineBinaryPath = yield* detectSunshineBinary();
      remoteDesktopLastError = null;

      if (remoteDesktopRunning) {
        return remoteDesktopSnapshot();
      }

      if (remoteDesktop.provider === "sunshine") {
        if (!sunshineBinaryPath) {
          const message = "Sunshine binary was not found in PATH.";
          remoteDesktopLastError = message;
          changed();
          return yield* refused(message);
        }
        const binaryPath = sunshineBinaryPath;
        const scope = yield* Scope.make();
        const acquired = yield* Effect.acquireRelease(
          Effect.try({
            try: () => {
              const child = NodeChildProcess.spawn(binaryPath, [], {
                stdio: "ignore",
              });
              child.once("exit", () => {
                if (remoteDesktopScope === scope) {
                  remoteDesktopScope = null;
                  remoteDesktopRunning = false;
                  changed();
                }
              });
              child.once("error", (error) => {
                if (remoteDesktopScope === scope) {
                  remoteDesktopScope = null;
                  remoteDesktopRunning = false;
                  remoteDesktopLastError = error.message;
                  changed();
                }
              });
              return child;
            },
            catch: (error) =>
              refused(
                error instanceof Error
                  ? `Could not launch Sunshine: ${error.message}`
                  : "Could not launch Sunshine.",
              ),
          }),
          (child) => terminateChildProcess(child),
        ).pipe(Scope.provide(scope), Effect.result);

        if (acquired._tag === "Failure") {
          yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
          remoteDesktopLastError = acquired.failure.message;
          changed();
          return yield* acquired.failure;
        }
        remoteDesktopScope = scope;
      }

      remoteDesktop = { ...remoteDesktop, enabled: true };
      remoteDesktopRunning = true;
      yield* persistRemoteDesktop();
      changed();
      return remoteDesktopSnapshot();
    },
  );

  const pairRemoteDesktopInternal = Effect.fn("OpenBot.extensionsPairRemoteDesktop")(function* (
    pin: string,
    clientName?: string,
  ) {
    const trimmedPin = pin.trim();
    if (!trimmedPin) return yield* refused("Pairing PIN is required.");
    if (!remoteDesktop.enabled && !remoteDesktopRunning) {
      return yield* refused("Enable or start Remote Desktop before pairing a client.");
    }

    if (remoteDesktop.provider === "sunshine" && remoteDesktopRunning) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`https://localhost:${remoteDesktop.port}/api/pin`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: encodeJsonUnknown({ pin: trimmedPin }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => refused("Could not reach local Sunshine pairing API."),
      });
      if (!response.ok) {
        const message = `Sunshine rejected pairing PIN (HTTP ${response.status}).`;
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
    }

    const client: OpenBotRemoteDesktopPairedClient = {
      id: yield* nextId("rd-client"),
      name: clientName?.trim() || `Client ${remoteDesktop.pairedClients.length + 1}`,
      pairedAt: yield* nowIso(),
    };
    remoteDesktop.pairedClients.push(client);
    remoteDesktopLastError = null;
    yield* persistRemoteDesktop();
    changed();
    return remoteDesktopSnapshot();
  });

  // ── 5. Background Processes ───────────────────────────────────────────────

  const appendProcessChunk = (
    entry: ManagedBackgroundProcess,
    stream: "stdout" | "stderr",
    chunk: string,
  ): void => {
    const combined = (stream === "stdout" ? entry.stdoutRemainder : entry.stderrRemainder) + chunk;
    const parts = combined.split(/\r?\n/);
    const remainder = parts.pop() ?? "";
    if (stream === "stdout") {
      entry.stdoutRemainder = remainder;
    } else {
      entry.stderrRemainder = remainder;
    }
    let appended = false;
    for (const line of parts) {
      pushLogLine(entry.recentLogs, stream === "stderr" ? `[stderr] ${line}` : line);
      appended = true;
    }
    if (appended) changed();
  };

  const flushProcessRemainders = (entry: ManagedBackgroundProcess): void => {
    if (entry.stdoutRemainder.length > 0) {
      pushLogLine(entry.recentLogs, entry.stdoutRemainder);
      entry.stdoutRemainder = "";
    }
    if (entry.stderrRemainder.length > 0) {
      pushLogLine(entry.recentLogs, `[stderr] ${entry.stderrRemainder}`);
      entry.stderrRemainder = "";
    }
  };

  const startProcessInternal = Effect.fn("OpenBot.extensionsStartProcess")(function* (
    input: StartProcessInput,
  ) {
    const name = input.name.trim();
    const command = input.command.trim();
    if (!name) return yield* refused("Process name is required.");
    if (!command) return yield* refused("Process command is required.");

    const cwd = input.cwd?.trim() || null;
    if (cwd) {
      const exists = yield* fs.exists(cwd).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return yield* refused(`Working directory "${cwd}" does not exist.`);
    }

    const id = yield* nextId("proc");
    const startedAt = yield* nowIso();
    const args = [...(input.args ?? [])];

    const child = yield* Effect.try({
      try: () =>
        NodeChildProcess.spawn(command, args, {
          ...(cwd ? { cwd } : {}),
          stdio: ["ignore", "pipe", "pipe"],
        }),
      catch: (error) =>
        refused(
          error instanceof Error
            ? `Failed to start process "${name}": ${error.message}`
            : `Failed to start process "${name}".`,
        ),
    });

    const entry: ManagedBackgroundProcess = {
      id,
      name,
      command,
      args,
      cwd,
      botId: input.botId ?? null,
      pid: child.pid ?? null,
      status: "running",
      exitCode: null,
      startedAt,
      stoppedAt: null,
      recentLogs: [],
      stdoutRemainder: "",
      stderrRemainder: "",
      stopping: false,
      child,
    };
    processes.set(id, entry);

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      appendProcessChunk(entry, "stdout", chunk);
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      appendProcessChunk(entry, "stderr", chunk);
    });
    child.once("error", (error) => {
      flushProcessRemainders(entry);
      pushLogLine(entry.recentLogs, `[error] ${error.message}`);
      entry.status = entry.stopping ? "stopped" : "failed";
      entry.stoppedAt = DateTime.formatIso(DateTime.nowUnsafe());
      entry.child = null;
      changed();
    });
    child.once("exit", (code) => {
      flushProcessRemainders(entry);
      entry.exitCode = code;
      entry.status = entry.stopping ? "stopped" : code === 0 ? "exited" : "failed";
      entry.stoppedAt = DateTime.formatIso(DateTime.nowUnsafe());
      entry.child = null;
      changed();
    });

    changed();
    return cloneProcess(entry);
  });

  const stopProcessInternal = Effect.fn("OpenBot.extensionsStopProcess")(function* (id: string) {
    const entry = processes.get(id);
    if (!entry) return yield* notFound(`Background process "${id}" was not found.`);
    const child = entry.child;
    if (!child || entry.status !== "running") {
      return cloneProcess(entry);
    }
    entry.stopping = true;
    yield* terminateChildProcess(child);
    flushProcessRemainders(entry);
    entry.status = "stopped";
    entry.stoppedAt = entry.stoppedAt ?? (yield* nowIso());
    entry.child = null;
    changed();
    return cloneProcess(entry);
  });

  const readProcessLogs = Effect.fn("OpenBot.extensionsReadProcessLogs")(function* (
    id: string,
    tail?: number,
  ) {
    const entry = processes.get(id);
    if (!entry) return yield* notFound(`Background process "${id}" was not found.`);
    const logs =
      tail !== undefined && Number.isInteger(tail) && tail >= 0
        ? entry.recentLogs.slice(-tail)
        : [...entry.recentLogs];
    return { id: entry.id, status: entry.status, logs };
  });

  const removeProcessInternal = Effect.fn("OpenBot.extensionsRemoveProcess")(function* (
    id: string,
  ) {
    const entry = processes.get(id);
    if (!entry) return yield* notFound(`Background process "${id}" was not found.`);
    if (entry.child && entry.status === "running") {
      yield* stopProcessInternal(id);
    }
    processes.delete(id);
    changed();
  });

  // ── 6. Organizations (Personal / Team / Enterprise) ───────────────────────

  const listOrgsInternal = Effect.fn("OpenBot.extensionsListOrgs")(function* (authToken?: string) {
    const token = resolveAuthToken(authToken);
    let relayConnected = false;
    if (relayUrl && token) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/openbot/orgs`, {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (response && response.ok) {
        const text = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () => "",
        }).pipe(Effect.orElseSucceed(() => ""));
        const parsed = yield* Effect.try({
          try: () => (text ? parseJsonUnknown(text) : null),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        const rawList = Array.isArray(parsed)
          ? parsed
          : isRecord(parsed) && Array.isArray(parsed.orgs)
            ? parsed.orgs
            : null;
        if (rawList) {
          relayConnected = true;
          const synced: OpenBotOrganizationSummary[] = [];
          for (const rawOrg of rawList) {
            const decoded = parseRemoteOrg(rawOrg, relayUrl);
            if (decoded) synced.push(decoded);
          }
          orgs = synced;
          yield* persistOrgs();
          changed();
        }
      }
    }
    return {
      orgs: orgs.map((org) => ({
        ...org,
        quotas: { ...org.quotas },
        members: org.members.map((member) => ({ ...member })),
      })),
      relayConnected,
    };
  });

  const createOrgInternal = Effect.fn("OpenBot.extensionsCreateOrg")(function* (
    input: CreateOrgInput,
  ) {
    const name = input.name.trim();
    if (!name) return yield* refused("Organization name is required.");
    const slug = yield* normalizeSlug(input.slug?.trim() || slugifyName(name), "organization");
    if (orgs.some((entry) => entry.slug === slug)) {
      return yield* refused(`An organization with slug "${slug}" already exists.`);
    }

    const edition: OpenBotOrgEdition = input.edition ?? "personal";
    const seatLimit = input.seatLimit ?? defaultSeatLimitForEdition(edition);
    if (!Number.isInteger(seatLimit) || seatLimit < 1) {
      return yield* refused("Organization seatLimit must be a positive integer.");
    }
    const quotas = input.quotas ?? defaultQuotasForEdition(edition);

    const token = resolveAuthToken(input.authToken);
    if (relayUrl && token) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/openbot/orgs`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: encodeJsonUnknown({
              name,
              slug,
              edition,
              seatLimit,
              quotas,
              ...(input.ownerEmail ? { ownerEmail: input.ownerEmail } : {}),
              ...(input.ownerName ? { ownerName: input.ownerName } : {}),
            }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => refused("Could not reach relay organization service."),
      });
      if (!response.ok) {
        return yield* refused(`Relay rejected organization creation (HTTP ${response.status}).`);
      }
      const text = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: () => "",
      }).pipe(Effect.orElseSucceed(() => ""));
      const parsed = yield* Effect.try({
        try: () => (text ? parseJsonUnknown(text) : null),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      const remoteOrg = parseRemoteOrg(
        isRecord(parsed) && isRecord(parsed.org) ? parsed.org : parsed,
        relayUrl,
      );
      if (remoteOrg) {
        orgs.push(remoteOrg);
        yield* persistOrgs();
        changed();
        return remoteOrg;
      }
    }

    const joinedAt = yield* nowIso();
    const members: OpenBotOrgMember[] = [];
    if (input.ownerEmail?.trim()) {
      members.push({
        id: yield* nextId("member"),
        email: input.ownerEmail.trim().toLowerCase(),
        displayName: input.ownerName?.trim() || input.ownerEmail.trim(),
        role: "owner",
        joinedAt,
      });
    }

    const created: OpenBotOrganizationSummary = {
      id: yield* nextId("org"),
      slug,
      name,
      edition,
      seatLimit,
      memberCount: members.length,
      role: "owner",
      quotas: { ...quotas },
      relayUrl,
      members,
    };
    orgs.push(created);
    yield* persistOrgs();
    changed();
    return created;
  });

  const updateOrgInternal = Effect.fn("OpenBot.extensionsUpdateOrg")(function* (
    input: UpdateOrgInput,
  ) {
    const index = orgs.findIndex((entry) => entry.id === input.id);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${input.id}" was not found.`);

    const nextSeatLimit = input.seatLimit ?? existing.seatLimit;
    if (!Number.isInteger(nextSeatLimit) || nextSeatLimit < 1) {
      return yield* refused("Organization seatLimit must be a positive integer.");
    }
    if (nextSeatLimit < existing.members.length) {
      return yield* refused(
        `Cannot reduce seatLimit to ${nextSeatLimit} while organization has ${existing.members.length} members.`,
      );
    }

    const nextEdition = input.edition ?? existing.edition;
    const nextName = input.name?.trim() || existing.name;
    const nextQuotas = input.quotas ?? existing.quotas;

    const token = resolveAuthToken(input.authToken);
    if (relayUrl && token) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/openbot/orgs/${encodeURIComponent(existing.id)}`, {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: encodeJsonUnknown({
              name: nextName,
              edition: nextEdition,
              seatLimit: nextSeatLimit,
              quotas: nextQuotas,
            }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => refused("Could not reach relay organization service."),
      });
      if (!response.ok) {
        return yield* refused(`Relay rejected organization update (HTTP ${response.status}).`);
      }
    }

    const updated: OpenBotOrganizationSummary = {
      ...existing,
      name: nextName,
      edition: nextEdition,
      seatLimit: nextSeatLimit,
      quotas: { ...nextQuotas },
    };
    orgs[index] = updated;
    yield* persistOrgs();
    changed();
    return updated;
  });

  const addOrgMemberInternal = Effect.fn("OpenBot.extensionsAddOrgMember")(function* (
    input: AddOrgMemberInput,
  ) {
    const index = orgs.findIndex((entry) => entry.id === input.orgId);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);

    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return yield* refused("A valid member email address is required.");
    }
    if (existing.members.some((member) => member.email.toLowerCase() === email)) {
      return yield* refused(`Member "${email}" is already in organization "${existing.name}".`);
    }
    if (existing.members.length >= existing.seatLimit) {
      return yield* refused(
        `Organization "${existing.name}" has reached its seat limit (${existing.seatLimit}).`,
      );
    }

    const role: OpenBotOrgRole = input.role ?? "member";
    const displayName = input.displayName?.trim() || email;

    const token = resolveAuthToken(input.authToken);
    if (relayUrl && token) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/openbot/orgs/${encodeURIComponent(existing.id)}/members`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: encodeJsonUnknown({ email, displayName, role }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => refused("Could not reach relay organization service."),
      });
      if (!response.ok) {
        return yield* refused(`Relay rejected adding member (HTTP ${response.status}).`);
      }
    }

    const member: OpenBotOrgMember = {
      id: yield* nextId("member"),
      email,
      displayName,
      role,
      joinedAt: yield* nowIso(),
    };
    const nextMembers = [...existing.members, member];
    const updated: OpenBotOrganizationSummary = {
      ...existing,
      members: nextMembers,
      memberCount: nextMembers.length,
    };
    orgs[index] = updated;
    yield* persistOrgs();
    changed();
    return updated;
  });

  const removeOrgMemberInternal = Effect.fn("OpenBot.extensionsRemoveOrgMember")(function* (
    orgId: string,
    memberId: string,
    authToken?: string,
  ) {
    const index = orgs.findIndex((entry) => entry.id === orgId);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${orgId}" was not found.`);

    const memberIndex = existing.members.findIndex((member) => member.id === memberId);
    if (memberIndex < 0) {
      return yield* notFound(`Member "${memberId}" was not found in organization "${orgId}".`);
    }

    const token = resolveAuthToken(authToken);
    if (relayUrl && token) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(
            `${relayUrl}/v1/openbot/orgs/${encodeURIComponent(existing.id)}/members/${encodeURIComponent(memberId)}`,
            {
              method: "DELETE",
              headers: { authorization: `Bearer ${token}` },
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            },
          ),
        catch: () => refused("Could not reach relay organization service."),
      });
      if (!response.ok) {
        return yield* refused(`Relay rejected removing member (HTTP ${response.status}).`);
      }
    }

    const nextMembers = existing.members.filter((member) => member.id !== memberId);
    const updated: OpenBotOrganizationSummary = {
      ...existing,
      members: nextMembers,
      memberCount: nextMembers.length,
    };
    orgs[index] = updated;
    yield* persistOrgs();
    changed();
    return updated;
  });

  // ── Shutdown finalizers ───────────────────────────────────────────────────

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* stopRemoteDesktopInternal().pipe(Effect.ignore);
      const runningIds = [...processes.values()]
        .filter((entry) => entry.child !== null && entry.status === "running")
        .map((entry) => entry.id);
      yield* Effect.forEach(runningIds, (id) => stopProcessInternal(id).pipe(Effect.ignore), {
        concurrency: "unbounded",
        discard: true,
      });
    }),
  );

  // ── Public locked service methods ─────────────────────────────────────────

  const installPlugin = (input: InstallPluginInput) =>
    lock.withPermit(installPluginInternal(input));
  const setPluginEnabled = (id: string, enabled: boolean) =>
    lock.withPermit(setPluginEnabledInternal(id, enabled));
  const uninstallPlugin = (id: string) => lock.withPermit(uninstallPluginInternal(id));
  const publishPlugin = (input: PublishPluginInput) =>
    lock.withPermit(publishPluginInternal(input));

  const publishSite = (input: PublishSiteInput) => lock.withPermit(publishSiteInternal(input));
  const deleteSite = (slug: string, authToken?: string) =>
    lock.withPermit(deleteSiteInternal(slug, authToken));

  const configureNearWallet = (input: ConfigureNearWalletInput) =>
    lock.withPermit(configureNearWalletInternal(input));
  const refreshNearBalance = () => lock.withPermit(refreshNearBalanceInternal());
  const requestNearSign = (input: RequestNearSignInput) =>
    lock.withPermit(requestNearSignInternal(input));
  const respondNearSignRequest = (requestId: string, approved: boolean) =>
    lock.withPermit(respondNearSignRequestInternal(requestId, approved));
  const disconnectNearWallet = () => lock.withPermit(disconnectNearWalletInternal());

  const configureRemoteDesktop = (input: ConfigureRemoteDesktopInput) =>
    lock.withPermit(configureRemoteDesktopInternal(input));
  const startRemoteDesktop = () => lock.withPermit(startRemoteDesktopInternal());
  const stopRemoteDesktop = () => lock.withPermit(stopRemoteDesktopInternal());
  const pairRemoteDesktop = (pin: string, clientName?: string) =>
    lock.withPermit(pairRemoteDesktopInternal(pin, clientName));

  const startProcess = (input: StartProcessInput) => lock.withPermit(startProcessInternal(input));
  const stopProcess = (id: string) => lock.withPermit(stopProcessInternal(id));
  const removeProcess = (id: string) => lock.withPermit(removeProcessInternal(id));

  const listOrgs = (authToken?: string) => lock.withPermit(listOrgsInternal(authToken));
  const createOrg = (input: CreateOrgInput) => lock.withPermit(createOrgInternal(input));
  const updateOrg = (input: UpdateOrgInput) => lock.withPermit(updateOrgInternal(input));
  const addOrgMember = (input: AddOrgMemberInput) => lock.withPermit(addOrgMemberInternal(input));
  const removeOrgMember = (orgId: string, memberId: string, authToken?: string) =>
    lock.withPermit(removeOrgMemberInternal(orgId, memberId, authToken));

  const action = Effect.fn("OpenBot.extensionsAction")(function* (
    input: OpenBotExtensionsAction,
  ): Effect.fn.Return<OpenBotExtensionsResult, OpenBotChannelError> {
    switch (input._tag) {
      case "getSnapshot":
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      case "listCatalog": {
        const res = yield* listCatalog({
          ...(input.query !== undefined ? { query: input.query } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
        });
        return { _tag: "catalog" as const, ...res };
      }
      case "installPlugin": {
        yield* installPlugin({
          slug: input.slug,
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.source !== undefined ? { source: input.source } : {}),
          ...(input.manifestJson !== undefined ? { manifestJson: input.manifestJson } : {}),
          ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "setPluginEnabled": {
        yield* setPluginEnabled(input.id, input.enabled);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "uninstallPlugin": {
        yield* uninstallPlugin(input.id);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "publishPlugin": {
        const res = yield* publishPlugin({
          slug: input.slug,
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.manifestJson !== undefined ? { manifestJson: input.manifestJson } : {}),
          ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
        });
        return { _tag: "ok" as const, ok: res.ok, message: res.message, snapshot: snapshot() };
      }
      case "publishSite": {
        const site = yield* publishSite({
          slug: input.slug,
          title: input.title,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
          ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
          files: input.files,
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
        });
        return { _tag: "sitePublished" as const, site, snapshot: snapshot() };
      }
      case "deleteSite": {
        yield* deleteSite(input.slug, input.authToken);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "configureNearWallet": {
        yield* configureNearWallet({
          network: input.network,
          accountId: input.accountId,
          ...(input.publicKey !== undefined ? { publicKey: input.publicKey } : {}),
          ...(input.privateKey !== undefined ? { privateKey: input.privateKey } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "refreshNearBalance": {
        yield* refreshNearBalance();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "requestNearSign": {
        const request = yield* requestNearSign({
          kind: input.kind,
          ...(input.receiverId !== undefined ? { receiverId: input.receiverId } : {}),
          ...(input.amountNear !== undefined ? { amountNear: input.amountNear } : {}),
          ...(input.methodName !== undefined ? { methodName: input.methodName } : {}),
          ...(input.message !== undefined ? { message: input.message } : {}),
          ...(input.argsJson !== undefined ? { argsJson: input.argsJson } : {}),
          reason: input.reason,
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
        });
        return {
          _tag: "nearSigned" as const,
          request,
          signature: null,
          snapshot: snapshot(),
        };
      }
      case "respondNearSignRequest": {
        const res = yield* respondNearSignRequest(input.requestId, input.approved);
        return {
          _tag: "nearSigned" as const,
          request: res.request,
          signature: res.signature,
          snapshot: snapshot(),
        };
      }
      case "disconnectNearWallet": {
        yield* disconnectNearWallet();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "configureRemoteDesktop": {
        yield* configureRemoteDesktop({
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.provider !== undefined ? { provider: input.provider } : {}),
          ...(input.hostAddress !== undefined ? { hostAddress: input.hostAddress } : {}),
          ...(input.port !== undefined ? { port: input.port } : {}),
          ...(input.fps !== undefined ? { fps: input.fps } : {}),
          ...(input.bitrateKbps !== undefined ? { bitrateKbps: input.bitrateKbps } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "startRemoteDesktop": {
        yield* startRemoteDesktop();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "stopRemoteDesktop": {
        yield* stopRemoteDesktop();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "pairRemoteDesktop": {
        yield* pairRemoteDesktop(input.pin, input.clientName);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "startProcess": {
        yield* startProcess({
          name: input.name,
          command: input.command,
          ...(input.args !== undefined ? { args: input.args } : {}),
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "stopProcess": {
        yield* stopProcess(input.id);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "readProcessLogs": {
        const res = yield* readProcessLogs(input.id, input.tail);
        return { _tag: "processLogs" as const, ...res };
      }
      case "removeProcess": {
        yield* removeProcess(input.id);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "listOrgs": {
        const res = yield* listOrgs(input.authToken);
        return { _tag: "orgs" as const, ...res };
      }
      case "createOrg": {
        yield* createOrg({
          name: input.name,
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
          ...(input.edition !== undefined ? { edition: input.edition } : {}),
          ...(input.seatLimit !== undefined ? { seatLimit: input.seatLimit } : {}),
          ...(input.ownerEmail !== undefined ? { ownerEmail: input.ownerEmail } : {}),
          ...(input.ownerName !== undefined ? { ownerName: input.ownerName } : {}),
          ...(input.quotas !== undefined ? { quotas: input.quotas } : {}),
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "updateOrg": {
        yield* updateOrg({
          id: input.id,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.edition !== undefined ? { edition: input.edition } : {}),
          ...(input.seatLimit !== undefined ? { seatLimit: input.seatLimit } : {}),
          ...(input.quotas !== undefined ? { quotas: input.quotas } : {}),
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "addOrgMember": {
        yield* addOrgMember({
          orgId: input.orgId,
          email: input.email,
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "removeOrgMember": {
        yield* removeOrgMember(input.orgId, input.memberId, input.authToken);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
    }
  });

  return {
    snapshot,
    action,
    listCatalog,
    installPlugin,
    setPluginEnabled,
    uninstallPlugin,
    publishPlugin,
    publishSite,
    deleteSite,
    readSiteFile,
    configureNearWallet,
    refreshNearBalance,
    requestNearSign,
    respondNearSignRequest,
    disconnectNearWallet,
    configureRemoteDesktop,
    startRemoteDesktop,
    stopRemoteDesktop,
    pairRemoteDesktop,
    startProcess,
    stopProcess,
    listProcesses,
    readProcessLogs,
    removeProcess,
    listOrgs,
    createOrg,
    updateOrg,
    addOrgMember,
    removeOrgMember,
  };
});
