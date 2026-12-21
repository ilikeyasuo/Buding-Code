// oxlint-disable effecttsgo/node-builtin-import -- Supervised background processes and Sunshine/Moonlight remote desktop streaming require node:child_process, node:crypto, and node:http.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";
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
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import {
  McpServerName,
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
  type OpenBotRemoteDesktopDisplay,
  OpenBotRemoteDesktopPairedClient,
  type OpenBotRemoteDesktopProvider,
  type OpenBotRemoteDesktopSession,
  type OpenBotRemoteDesktopSnapshot,
  type McpServerConfig,
} from "@t3tools/contracts";
import {
  NEAR_PASSKEY_WALLET_ORIGIN,
  NearOwnerSigning,
  NearWalletService,
  NearWalletStore,
  createNearIntentsGateway,
  nearPasskeyPageOrigin,
} from "@t3tools/openbot-vendor/near";
import {
  PluginCatalogService,
  catalogPluginServersOf,
  decodePluginCatalog,
  loadCatalogPluginServers,
  parsePluginUrl,
  pluginsForHost,
  withBundledPlugins,
  type AnalyticsCatalogPluginServer,
  type CatalogPlugin,
} from "@t3tools/openbot-vendor/plugins";
import {
  RemoteDesktopManager,
  RemoteWorkflowError,
  SunshineMoonlightRuntime,
  decodeRemoteDesktopSignalControl,
  encodeRemoteDesktopSignalControl,
  isMacosOlderThan,
  readRuntimeMinimumMacosVersion,
  remoteDesktopKeyboardScript,
  remoteDesktopPasteScript,
  remoteDesktopStreamWatchScript,
  resolveRemoteDesktopRuntime,
  type RemoteDesktopRuntimePaths,
} from "@t3tools/openbot-vendor/remote-desktop";

type VendorRemoteDesktopSession = ReturnType<RemoteDesktopManager["list"]>[number];
type VendorRemoteDesktopDisplay = VendorRemoteDesktopSession["displays"][number];
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { routineCipher } from "./routineCipher.ts";

export interface RemoteDesktopIceServerConfig {
  readonly urls: string | string[];
  readonly username?: string;
  readonly credential?: string;
}

const DEFAULT_ICE_SERVERS: readonly RemoteDesktopIceServerConfig[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

export function resolveRemoteDesktopIceServers(
  env: Readonly<Record<string, string | undefined>>,
): readonly RemoteDesktopIceServerConfig[] {
  const configured: RemoteDesktopIceServerConfig[] = [];
  const rawJson = (env.OPENBOT_ICE_SERVERS ?? env.T3CODE_ICE_SERVERS ?? "").trim();
  if (rawJson) {
    try {
      const parsed = parseJsonUnknown(rawJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const record = item as Record<string, unknown>;
          const urls =
            typeof record.urls === "string" && record.urls.trim().length > 0
              ? record.urls.trim()
              : Array.isArray(record.urls)
                ? record.urls
                    .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
                    .map((u) => u.trim())
                : null;
          if (!urls || (Array.isArray(urls) && urls.length === 0)) continue;
          const username =
            typeof record.username === "string" && record.username.length > 0
              ? record.username
              : undefined;
          const credential =
            typeof record.credential === "string" && record.credential.length > 0
              ? record.credential
              : undefined;
          configured.push({
            urls,
            ...(username !== undefined ? { username } : {}),
            ...(credential !== undefined ? { credential } : {}),
          });
        }
      }
    } catch {
      // Ignore malformed ICE JSON and fall through to TURN/STUN entries.
    }
  }
  const turnUrl = (env.OPENBOT_TURN_URL ?? env.T3CODE_TURN_URL ?? "").trim();
  if (turnUrl) {
    const turnUser = (env.OPENBOT_TURN_USERNAME ?? env.T3CODE_TURN_USERNAME ?? "").trim();
    const turnCred = (env.OPENBOT_TURN_CREDENTIAL ?? env.T3CODE_TURN_CREDENTIAL ?? "").trim();
    configured.push({
      urls: turnUrl,
      ...(turnUser ? { username: turnUser } : {}),
      ...(turnCred ? { credential: turnCred } : {}),
    });
  }
  return configured.length > 0 ? [...configured, ...DEFAULT_ICE_SERVERS] : [...DEFAULT_ICE_SERVERS];
}

const isLoopbackHost = (host: string): boolean => {
  const lower = host.trim().toLowerCase();
  return lower === "" || lower === "127.0.0.1" || lower === "localhost" || lower === "::1";
};

export function resolveRemoteDesktopProxyBindHost(
  env: Readonly<Record<string, string | undefined>>,
  serverHost: string | undefined,
  remoteDesktopHostAddress: string,
): string {
  const explicit = env.OPENBOT_REMOTE_DESKTOP_BIND_HOST?.trim();
  if (explicit) return explicit;
  const remoteFlag = env.OPENBOT_REMOTE_DESKTOP_REMOTE_ACCESS?.trim().toLowerCase();
  if (remoteFlag === "1" || remoteFlag === "true") return "0.0.0.0";
  const serverBind = serverHost?.trim();
  if (serverBind && !isLoopbackHost(serverBind)) return serverBind;
  if (!isLoopbackHost(remoteDesktopHostAddress)) return "0.0.0.0";
  return "127.0.0.1";
}

export function resolveClipboardWriteCandidates(
  platform: "darwin" | "win32" | "linux",
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<{ readonly command: string; readonly args: readonly string[] }> {
  if (platform === "darwin") {
    return [{ command: "pbcopy", args: [] }];
  }
  if (platform === "win32") {
    return [
      {
        command: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::In.ReadToEnd() | Set-Clipboard",
        ],
      },
      { command: "clip", args: [] },
    ];
  }
  const wayland = Boolean(env.WAYLAND_DISPLAY?.trim());
  return wayland
    ? [
        { command: "wl-copy", args: [] },
        { command: "xclip", args: ["-selection", "clipboard"] },
        { command: "xsel", args: ["--clipboard", "--input"] },
      ]
    : [
        { command: "xclip", args: ["-selection", "clipboard"] },
        { command: "xsel", args: ["--clipboard", "--input"] },
        { command: "wl-copy", args: [] },
      ];
}

const writeHostClipboard = (
  text: string,
  platform: "darwin" | "win32" | "linux",
  env: Readonly<Record<string, string | undefined>>,
): void => {
  const candidates = resolveClipboardWriteCandidates(platform, env);
  const tryIndex = (idx: number) => {
    const candidate = candidates[idx];
    if (!candidate) return;
    const child = NodeChildProcess.spawn(candidate.command, [...candidate.args], {
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    let failed = false;
    child.once("error", () => {
      if (failed) return;
      failed = true;
      tryIndex(idx + 1);
    });
    child.once("exit", (code) => {
      if (!failed && code !== null && code !== 0) {
        failed = true;
        tryIndex(idx + 1);
      }
    });
    child.stdin?.end(text, "utf8");
  };
  tryIndex(0);
};

const NEAR_PRIVATE_KEY_SECRET = "openbot-near-wallet-private-key";
const NEAR_STORE_CIPHER_KEY_SECRET = "openbot-near-store-cipher-key";
const NEAR_INTENTS_PUBLIC_QUOTE_URL = "https://1click.chaindefuser.com/v0/quote";
const REMOTE_DESKTOP_DEFAULT_SERVER_ID = "local";
const REMOTE_DESKTOP_SESSION_TTL_MS = 60 * 60_000;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ED25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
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

const ViewerStateUpdateSchema = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
    noPicture: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodeViewerStateUpdate = Schema.decodeUnknownOption(ViewerStateUpdateSchema);

const MOONLIGHT_PROXY_USER = "openbot-remote-slot-1";
const MOONLIGHT_PROXY_MAX_BODY_BYTES = 8 * 1024;
const MACOS_SCREEN_RECORDING_ERROR =
  "Screen Recording permission is required on macOS. Allow Bud Code in System Settings -> Privacy & Security -> Screen & System Audio Recording, then retry.";
const WINDOWS_SCREEN_CAPTURE_ERROR =
  "Screen capture permission was denied on Windows. Check system privacy settings and retry.";

function classifyRemoteDesktopDiagnostic(
  source: "sunshine" | "moonlight",
  text: string,
  platform: "darwin" | "win32" | "linux",
): string | null {
  if (
    platform === "darwin" &&
    /Failed to initialize video capture\/encoding|Unable to find display or encoder|Please check that a display is connected|Screen Recording|screen capture/iu.test(
      text,
    )
  ) {
    return MACOS_SCREEN_RECORDING_ERROR;
  }
  if (
    platform === "win32" &&
    /Failed to initialize video capture\/encoding|Unable to find display or encoder/iu.test(text)
  ) {
    return WINDOWS_SCREEN_CAPTURE_ERROR;
  }
  if (source === "moonlight") {
    const failedMatch = /Failed to start stream[^:]*:\s*(.+)/iu.exec(text);
    if (failedMatch?.[1]) {
      return failedMatch[1].trim().slice(0, 240);
    }
  }
  return null;
}

function allowedMoonlightProxyPath(pathname: string): boolean {
  if (pathname === "/api/authenticate" || pathname === "/api/role") return true;
  if (
    pathname === "/" ||
    pathname === "/index.html" ||
    pathname === "/index.js" ||
    pathname === "/admin.html" ||
    pathname === "/admin.js"
  ) {
    return false;
  }
  return (
    !pathname.startsWith("/api/") &&
    !pathname.includes("..") &&
    /^\/[A-Za-z0-9_./-]*$/u.test(pathname)
  );
}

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
    dailyBudgetUsd: Schema.optionalKey(Schema.NullOr(Schema.String)),
    lastTxHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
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

const isOpenBotChannelError = Schema.is(OpenBotChannelError);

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
  dailyBudgetUsd: string | null;
  lastTxHash: string | null;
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

export interface NearIntentsQuoteInput {
  readonly originAsset: string;
  readonly destinationAsset: string;
  readonly amount: string;
  readonly recipient?: string | null;
  readonly dryRun?: boolean;
}

export interface NearWalletCreateActionInput {
  readonly dailyBudgetUsd: string;
  readonly passkey?: "keep" | "replace";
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

const base58Encode = (bytes: Uint8Array): string => {
  if (bytes.length === 0) return "";
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i += 1) {
      carry += (digits[i] ?? 0) << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros += 1;
  let result = "1".repeat(leadingZeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    result += BASE58_ALPHABET[digits[i] ?? 0] ?? "";
  }
  return result;
};

const base58Decode = (input: string): Uint8Array | null => {
  if (input.length === 0) return new Uint8Array(0);
  let leadingOnes = 0;
  while (leadingOnes < input.length && input[leadingOnes] === "1") leadingOnes += 1;
  const bytes: number[] = [];
  for (let idx = leadingOnes; idx < input.length; idx += 1) {
    const value = BASE58_ALPHABET.indexOf(input[idx]!);
    if (value < 0) return null;
    let carry = value;
    for (let i = 0; i < bytes.length; i += 1) {
      carry += (bytes[i] ?? 0) * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const output = new Uint8Array(leadingOnes + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    output[leadingOnes + i] = bytes[bytes.length - 1 - i] ?? 0;
  }
  return output;
};

const nearToYocto = (amountNear: string): bigint | null => {
  const trimmed = amountNear.trim();
  if (!/^\d+(?:\.\d{1,24})?$/u.test(trimmed)) return null;
  const [wholeRaw, fracRaw = ""] = trimmed.split(".");
  const whole = BigInt(wholeRaw || "0");
  const frac = BigInt(fracRaw.padEnd(24, "0").slice(0, 24));
  return whole * YOCTO_DIVISOR + frac;
};

const importNearEd25519Key = async (
  privateKeyBytes: Uint8Array,
): Promise<{
  readonly privateKey: Awaited<ReturnType<typeof crypto.subtle.importKey>>;
  readonly publicKeyBytes: Uint8Array;
  readonly publicKeyString: string;
}> => {
  let pkcs8Der: Uint8Array;
  if (
    privateKeyBytes.byteLength === 48 &&
    ED25519_PKCS8_PREFIX.every((byte, idx) => privateKeyBytes[idx] === byte)
  ) {
    pkcs8Der = privateKeyBytes;
  } else {
    let seed: Uint8Array | null = null;
    const asText = new TextDecoder().decode(privateKeyBytes).trim();
    if (asText.startsWith("ed25519:")) {
      const decoded = base58Decode(asText.slice("ed25519:".length));
      if (decoded && (decoded.byteLength === 64 || decoded.byteLength === 32)) {
        seed = decoded.subarray(0, 32);
      }
    } else if (privateKeyBytes.byteLength === 32) {
      seed = privateKeyBytes;
    }
    if (!seed) {
      const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(privateKeyBytes));
      seed = new Uint8Array(digest);
    }
    pkcs8Der = new Uint8Array(ED25519_PKCS8_PREFIX.byteLength + 32);
    pkcs8Der.set(ED25519_PKCS8_PREFIX, 0);
    pkcs8Der.set(seed, ED25519_PKCS8_PREFIX.byteLength);
  }
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    new Uint8Array(pkcs8Der),
    { name: "Ed25519" },
    true,
    ["sign"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  const decodedX =
    typeof jwk.x === "string" ? Base64Url.decode(jwk.x) : { _tag: "Left" as const, left: null };
  const publicKeyBytes =
    decodedX instanceof Uint8Array
      ? decodedX
      : "right" in decodedX && decodedX.right instanceof Uint8Array
        ? decodedX.right
        : new Uint8Array(32);
  return {
    privateKey,
    publicKeyBytes,
    publicKeyString: `ed25519:${base58Encode(publicKeyBytes)}`,
  };
};

const encodeBorshU32 = (value: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
};

const encodeBorshU64 = (value: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
};

const encodeBorshU128 = (value: bigint): Uint8Array => {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  const mask = (1n << 64n) - 1n;
  view.setBigUint64(0, value & mask, true);
  view.setBigUint64(8, value >> 64n, true);
  return out;
};

const encodeBorshString = (value: string): Uint8Array => {
  const bytes = new TextEncoder().encode(value);
  const out = new Uint8Array(4 + bytes.byteLength);
  out.set(encodeBorshU32(bytes.byteLength), 0);
  out.set(bytes, 4);
  return out;
};

const concatBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

const buildSignedNearTransactionBase64 = async (input: {
  readonly signerId: string;
  readonly receiverId: string;
  readonly nonce: bigint;
  readonly blockHashBase58: string;
  readonly kind: "transfer" | "functionCall";
  readonly amountNear: string | null;
  readonly methodName: string | null;
  readonly argsJson: string | null;
  readonly privateKeyBytes: Uint8Array;
}): Promise<string | null> => {
  const blockHash = base58Decode(input.blockHashBase58);
  if (!blockHash || blockHash.byteLength !== 32) return null;
  const { privateKey, publicKeyBytes } = await importNearEd25519Key(input.privateKeyBytes);
  if (publicKeyBytes.byteLength !== 32) return null;

  let actionBytes: Uint8Array;
  if (input.kind === "transfer") {
    const yocto = nearToYocto(input.amountNear ?? "0");
    if (yocto === null || yocto <= 0n) return null;
    actionBytes = concatBytes([Uint8Array.of(3), encodeBorshU128(yocto)]);
  } else {
    if (!input.methodName) return null;
    const argsBytes = new TextEncoder().encode(input.argsJson ?? "{}");
    const depositYocto = input.amountNear ? (nearToYocto(input.amountNear) ?? 0n) : 0n;
    const defaultGas = 30_000_000_000_000n;
    actionBytes = concatBytes([
      Uint8Array.of(2),
      encodeBorshString(input.methodName),
      encodeBorshU32(argsBytes.byteLength),
      argsBytes,
      encodeBorshU64(defaultGas),
      encodeBorshU128(depositYocto),
    ]);
  }

  const serializedTx = concatBytes([
    encodeBorshString(input.signerId),
    Uint8Array.of(0),
    publicKeyBytes,
    encodeBorshU64(input.nonce),
    encodeBorshString(input.receiverId),
    blockHash,
    encodeBorshU32(1),
    actionBytes,
  ]);

  const txHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array(serializedTx)),
  );
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, txHash));
  const signedTx = concatBytes([serializedTx, Uint8Array.of(0), signature]);
  return Base64.encode(signedTx);
};

const computeNearSignature = (
  payload: string,
  privateKeyBytes: Uint8Array | null,
): Effect.Effect<string, OpenBotChannelError> =>
  Effect.tryPromise({
    try: async () => {
      const encoder = new TextEncoder();
      const messageBytes = encoder.encode(payload);
      if (privateKeyBytes && privateKeyBytes.byteLength > 0) {
        const { privateKey } = await importNearEd25519Key(privateKeyBytes);
        const signature = await crypto.subtle.sign("Ed25519", privateKey, messageBytes);
        return `ed25519:${Hex.encode(new Uint8Array(signature))}`;
      }
      const digest = await crypto.subtle.digest("SHA-256", messageBytes);
      return `approved:${Hex.encode(new Uint8Array(digest))}`;
    },
    catch: () => refused("Failed to sign NEAR request."),
  });

const decodeMcpServerNameOption = Schema.decodeUnknownOption(McpServerName);

interface ExtractedPluginMcpServer {
  readonly serverName: McpServerName;
  readonly config: McpServerConfig;
}

const normalizePluginMcpServerName = (
  pluginSlug: string,
  rawName: string,
  used: ReadonlySet<string>,
): McpServerName | null => {
  const cleanSlug = pluginSlug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "");
  const cleanName = rawName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "");
  const rawBase =
    !cleanName || cleanName === cleanSlug
      ? `plugin-${cleanSlug || "openbot"}`
      : cleanName.startsWith(`plugin-${cleanSlug}`)
        ? cleanName
        : `plugin-${cleanSlug || "openbot"}-${cleanName}`;
  const base = rawBase.slice(0, 48).replace(/-+$/, "") || "plugin-mcp";
  const tryCandidate = (candidate: string): McpServerName | null => {
    if (used.has(candidate)) return null;
    const decoded = decodeMcpServerNameOption(candidate);
    return Option.isSome(decoded) ? decoded.value : null;
  };
  const primary = tryCandidate(base);
  if (primary) return primary;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const trimmed = base.slice(0, 48 - String(suffix).length - 1).replace(/-+$/, "");
    const candidate = tryCandidate(`${trimmed}-${suffix}`);
    if (candidate) return candidate;
  }
  return null;
};

const toMcpServerConfigFromSpec = (
  spec: AnalyticsCatalogPluginServer,
  envRecord?: Readonly<Record<string, string>>,
): McpServerConfig | null => {
  if (spec.transport === "http") {
    const url = spec.url.trim();
    if (!url) return null;
    return {
      enabled: true,
      transport: {
        type: "http",
        url,
        headers: [],
      },
    };
  }
  const command = spec.command.trim();
  if (!command) return null;
  const env = envRecord
    ? Object.entries(envRecord).map(([name, value]) => ({
        name,
        value,
        sensitive: false,
      }))
    : [];
  return {
    enabled: true,
    transport: {
      type: "stdio",
      command,
      args: [...spec.args],
      env,
    },
  };
};

const extractPluginMcpServers = (plugin: {
  readonly slug: string;
  readonly manifestJson: string | null;
}): ExtractedPluginMcpServer[] => {
  if (!plugin.manifestJson) return [];
  let parsed: unknown;
  try {
    parsed = parseJsonUnknown(plugin.manifestJson);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];

  const specs: Array<{
    readonly spec: AnalyticsCatalogPluginServer;
    readonly env?: Readonly<Record<string, string>>;
  }> = [];

  const pushRawServer = (nameFallback: string, raw: unknown): void => {
    if (!isRecord(raw)) return;
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : nameFallback;
    const transport =
      raw.transport === "http" || raw.transport === "stdio"
        ? raw.transport
        : typeof raw.url === "string"
          ? "http"
          : typeof raw.command === "string"
            ? "stdio"
            : null;
    if (!name || !transport) return;
    const envObj: Record<string, string> = {};
    if (isRecord(raw.env)) {
      for (const [k, v] of Object.entries(raw.env)) {
        if (typeof v === "string") envObj[k] = v;
      }
    }
    specs.push({
      spec: {
        slug: plugin.slug,
        name,
        transport,
        url: typeof raw.url === "string" ? raw.url : "",
        command: typeof raw.command === "string" ? raw.command : "",
        args: Array.isArray(raw.args)
          ? raw.args.filter((item): item is string => typeof item === "string")
          : [],
        setupSteps: [],
      },
      ...(Object.keys(envObj).length > 0 ? { env: envObj } : {}),
    });
  };

  // 1. OpenBot CatalogPlugin shape: { apps: [{ server: ... }] } via vendored catalogPluginServersOf
  if (Array.isArray(parsed.apps)) {
    const catalogCandidate = {
      slug: plugin.slug,
      apps: parsed.apps,
    } as unknown as CatalogPlugin;
    const extracted = catalogPluginServersOf([catalogCandidate]);
    for (let idx = 0; idx < extracted.length; idx += 1) {
      const spec = extracted[idx]!;
      const rawApp = parsed.apps[idx];
      const rawEnv =
        isRecord(rawApp) && isRecord(rawApp.server) && isRecord(rawApp.server.env)
          ? rawApp.server.env
          : undefined;
      const envObj: Record<string, string> = {};
      if (rawEnv) {
        for (const [k, v] of Object.entries(rawEnv)) {
          if (typeof v === "string") envObj[k] = v;
        }
      }
      specs.push({
        spec,
        ...(Object.keys(envObj).length > 0 ? { env: envObj } : {}),
      });
    }
  }

  // 2. Direct { mcpServers: Record | Array }, { servers: Array }, or { server: Object }
  if (isRecord(parsed.mcpServers)) {
    for (const [name, entry] of Object.entries(parsed.mcpServers)) {
      pushRawServer(name, entry);
    }
  } else if (Array.isArray(parsed.mcpServers)) {
    for (const entry of parsed.mcpServers) {
      pushRawServer(plugin.slug, entry);
    }
  }
  if (Array.isArray(parsed.servers)) {
    for (const entry of parsed.servers) {
      pushRawServer(plugin.slug, entry);
    }
  }
  if (isRecord(parsed.server)) {
    pushRawServer(plugin.slug, parsed.server);
  }

  const used = new Set<string>();
  const resolved: ExtractedPluginMcpServer[] = [];
  for (const item of specs) {
    const config = toMcpServerConfigFromSpec(item.spec, item.env);
    if (!config) continue;
    const serverName = normalizePluginMcpServerName(plugin.slug, item.spec.name, used);
    if (!serverName) continue;
    used.add(serverName);
    resolved.push({ serverName, config });
  }
  return resolved;
};

const catalogPluginToOpenBotCatalogPlugin = (plugin: CatalogPlugin): OpenBotCatalogPlugin => ({
  id: `catalog-${plugin.slug}`,
  slug: plugin.slug,
  name: plugin.name,
  description: plugin.description,
  category: plugin.category,
  version: plugin.version,
  enabled: false,
  installed: false,
  installedAt: null,
  source: "relay",
  manifestJson: encodeJsonUnknown({
    slug: plugin.slug,
    version: plugin.version,
    tagline: plugin.tagline,
    creatorName: plugin.creatorName,
    apps: plugin.apps,
    prompts: plugin.prompts,
  }),
  orgId: null,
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
  const architecture = yield* HostProcess.Architecture;
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig);
  const lock = yield* Semaphore.make(1);

  const extensionsDir = path.join(stateDir, "openbot-extensions");
  const pluginsFile = path.join(extensionsDir, "plugins.json");
  const sitesDir = path.join(extensionsDir, "sites");
  const sitesMetaFile = path.join(extensionsDir, "sites.json");
  const nearWalletFile = path.join(extensionsDir, "near-wallet.json");
  const nearWalletStoreFile = path.join(extensionsDir, "near-wallet-store.json");
  const remoteDesktopFile = path.join(extensionsDir, "remote-desktop.json");
  const remoteDesktopRuntimeDir = path.join(extensionsDir, "remote-desktop-runtime");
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

  // ── Vendored NEAR Wallet Service & Intents Gateway ────────────────────────
  const existingCipherKey = yield* secrets
    .get(NEAR_STORE_CIPHER_KEY_SECRET)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  let nearCipherKey: Uint8Array;
  if (Option.isSome(existingCipherKey) && existingCipherKey.value.byteLength === 32) {
    nearCipherKey = existingCipherKey.value;
  } else {
    nearCipherKey = Option.isSome(randomOpt)
      ? yield* randomOpt.value.randomBytes(32)
      : crypto.getRandomValues(new Uint8Array(32));
    yield* secrets.set(NEAR_STORE_CIPHER_KEY_SECRET, nearCipherKey).pipe(Effect.ignore);
  }
  let lastOpenedNearSigningUrl: string | null = null;
  const nearWalletStore = new NearWalletStore(nearWalletStoreFile, routineCipher(nearCipherKey));
  const nearOwnerSigning = new NearOwnerSigning({
    pageOrigin: nearPasskeyPageOrigin(relayUrl ?? NEAR_PASSKEY_WALLET_ORIGIN),
    openExternal: async (url) => {
      lastOpenedNearSigningUrl = url;
      changed();
    },
    loopback: false,
  });
  const nearIntentsGateway = createNearIntentsGateway({
    auth: {
      hasSession: () => Boolean(relayUrl && resolveAuthToken()),
      hostSiteCredential: () => null,
      relayFetch: (_caller, routePath, init) =>
        Effect.tryPromise({
          try: async () => {
            if (!relayUrl) throw new Error("Relay URL is not configured.");
            const token = resolveAuthToken();
            const headers = new Headers(init?.headers);
            if (token && !headers.has("authorization")) {
              headers.set("authorization", `Bearer ${token}`);
            }
            return fetch(`${relayUrl}${routePath}`, {
              ...init,
              headers,
              signal: init?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
          },
          catch: (cause) => ({
            _tag: "CentralAuthOperationError" as const,
            cause: cause instanceof Error ? cause : new Error(String(cause)),
          }),
        }),
    },
    hostId: () => null,
    serverWallet: false,
  });
  const nearWalletService = new NearWalletService({
    store: nearWalletStore,
    signing: nearOwnerSigning,
    gateway: nearIntentsGateway,
  });
  const unsubscribeNearWallet = nearWalletService.onChanged(() => {
    changed();
  });
  yield* nearWalletService.load();

  // ── Vendored Plugin Catalog Service ───────────────────────────────────────
  const vendorPluginCatalogDir = yield* Effect.try({
    try: () => {
      const vendorEntry = NodeURL.fileURLToPath(import.meta.resolve("@t3tools/openbot-vendor"));
      return path.resolve(path.dirname(vendorEntry), "..", "resources", "plugin-catalog");
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
  const bundledCatalogServers = vendorPluginCatalogDir
    ? yield* loadCatalogPluginServers(vendorPluginCatalogDir).pipe(
        Effect.orElseSucceed(() => [] as AnalyticsCatalogPluginServer[]),
      )
    : [];
  const bundledCatalogEntries: OpenBotCatalogPlugin[] = [];
  if (vendorPluginCatalogDir) {
    const catalogJsonPath = path.join(vendorPluginCatalogDir, "catalog.json");
    if (yield* fs.exists(catalogJsonPath).pipe(Effect.orElseSucceed(() => false))) {
      const raw = yield* fs.readFileString(catalogJsonPath).pipe(Effect.orElseSucceed(() => ""));
      if (raw) {
        const decoded = yield* Effect.try({
          try: () => decodePluginCatalog(parseJsonUnknown(raw)),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (decoded) {
          const bundledSlugs = new Set(bundledCatalogServers.map((server) => server.slug));
          const hostCatalog = pluginsForHost(decoded.plugins, bundledSlugs, true);
          for (const item of hostCatalog) {
            bundledCatalogEntries.push(catalogPluginToOpenBotCatalogPlugin(item));
          }
        }
      }
    }
  }
  const pluginCatalogService = new PluginCatalogService({
    bundled: bundledCatalogServers,
    resolveApiUrl: (catalogPath) =>
      relayUrl ? `${relayUrl}${catalogPath}` : `https://openbot.run${catalogPath}`,
  });
  if (relayUrl) {
    yield* Effect.forkScoped(pluginCatalogService.refreshLoop().pipe(Effect.ignore));
  }

  // ── Vendored Remote Desktop Runtime & Manager ─────────────────────────────
  const EMBEDDED_RUNTIME_BASE_URL =
    "https://github.com/nightly-labs/openbot/releases/download/remote-desktop-runtime-bbb899936a79699677c324f1fbb6501bcb23c2a7e2609bfec77a02760aaabe74";
  const EMBEDDED_RUNTIME_ARTIFACTS: Readonly<
    Record<string, { readonly asset: string; readonly sha256: string }>
  > = {
    "darwin-arm64": {
      asset: "remote-desktop-runtime-darwin-arm64.tar.gz",
      sha256: "995bd06aa8a73857a618bdf1515beb8070591295cc33512c1e63e3d6223544dc",
    },
    "darwin-x64": {
      asset: "remote-desktop-runtime-darwin-x64.tar.gz",
      sha256: "b02ea1e56f7969ab4bc66384103183ba1c965c72109a9cf4fac990a5ecba4c59",
    },
    "win32-x64": {
      asset: "remote-desktop-runtime-win32-x64.tar.gz",
      sha256: "48066b8c3e60c412c0df0e3a52960a902c9fde67365a02ab1e106604bce593e4",
    },
    "linux-x64": {
      asset: "remote-desktop-runtime-linux-x64.tar.gz",
      sha256: "d00473ceb8d602f20087f041b854ad70c6776315e6626a3c7a09709425fbcfd6",
    },
  };
  const managedRuntimeBaseDir = path.join(stateDir, "remote-desktop-runtime");
  const runtimePlatform: "darwin" | "win32" | "linux" =
    platform === "darwin" || platform === "win32" || platform === "linux" ? platform : "linux";
  const resolveBundledRemoteDesktopRuntime = Effect.fn("OpenBot.extensionsResolveRdRuntime")(
    function* () {
      const overrideRoot = env.OPENBOT_REMOTE_DESKTOP_RUNTIME_DIR?.trim() || undefined;
      const electronResourcesPath =
        typeof (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath === "string"
          ? ((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? "")
          : "";
      const candidates: Array<{
        readonly isPackaged: boolean;
        readonly resourcesPath: string;
        readonly sourceRoot: string;
        readonly overrideRoot?: string | undefined;
      }> = [];
      if (overrideRoot) {
        candidates.push({
          isPackaged: false,
          resourcesPath: stateDir,
          sourceRoot: stateDir,
          overrideRoot,
        });
      }
      if (electronResourcesPath) {
        candidates.push({
          isPackaged: true,
          resourcesPath: electronResourcesPath,
          sourceRoot: electronResourcesPath,
        });
      }
      candidates.push(
        {
          isPackaged: false,
          resourcesPath: stateDir,
          sourceRoot: stateDir,
          overrideRoot: path.join(managedRuntimeBaseDir, runtimePlatform, architecture),
        },
        {
          isPackaged: false,
          resourcesPath: stateDir,
          sourceRoot: process.cwd(),
        },
        {
          isPackaged: false,
          resourcesPath: stateDir,
          sourceRoot: path.resolve(stateDir, ".."),
        },
      );
      for (const candidate of candidates) {
        const found = yield* resolveRemoteDesktopRuntime({
          ...candidate,
          platform: runtimePlatform,
          architecture,
        });
        if (found) return found;
      }
      return null;
    },
  );
  const keyboardScript = remoteDesktopKeyboardScript();
  const pasteScript = remoteDesktopPasteScript(runtimePlatform);
  const streamWatchScript = remoteDesktopStreamWatchScript(
    REMOTE_DESKTOP_DEFAULT_SERVER_ID,
    runtimePlatform === "win32",
  );
  const signalControlCheck = decodeRemoteDesktopSignalControl(
    encodeRemoteDesktopSignalControl({ type: "opened", streamId: "probe" }),
  );
  const keyboardScriptReady =
    keyboardScript.length > 0 &&
    pasteScript.length > 0 &&
    streamWatchScript.length > 0 &&
    signalControlCheck.type === "opened";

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
    dailyBudgetUsd: null,
    lastTxHash: null,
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
          dailyBudgetUsd: parsed.dailyBudgetUsd ?? null,
          lastTxHash: parsed.lastTxHash ?? null,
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
  let resolvedRemoteRuntime: RemoteDesktopRuntimePaths | null =
    yield* resolveBundledRemoteDesktopRuntime();
  let minimumMacosOk = true;
  if (resolvedRemoteRuntime && runtimePlatform === "darwin") {
    const minInfo = yield* readRuntimeMinimumMacosVersion(resolvedRemoteRuntime);
    const macosVersion = env.MACOS_VERSION?.trim();
    if (minInfo.minimum && macosVersion) {
      minimumMacosOk = !isMacosOlderThan(macosVersion, minInfo.minimum);
    }
  }
  let remoteDesktopDisplays: VendorRemoteDesktopDisplay[] = [
    {
      id: "display-primary",
      label: "Primary Display",
      width: 1920,
      height: 1080,
      primary: true,
    },
  ];
  let selectedRemoteDisplayId: string | null = remoteDesktopDisplays[0]?.id ?? null;
  let sunshineMoonlightRuntime: SunshineMoonlightRuntime | null = null;
  let remoteDesktopProxyServer: NodeHttp.Server | null = null;
  let remoteDesktopProxyPort: number | null = null;
  let remoteDesktopProxyBindHost: string | null = null;
  let screenGatewayEndpointUrl: string | null = null;
  let remoteDesktopRunning = false;
  let remoteDesktopLastError: string | null = null;
  let remoteDesktopScope: Scope.Closeable | null = null;

  const closeRemoteDesktopProxy = Effect.fn("OpenBot.extensionsCloseRdProxy")(function* () {
    const server = remoteDesktopProxyServer;
    remoteDesktopProxyServer = null;
    remoteDesktopProxyPort = null;
    remoteDesktopProxyBindHost = null;
    if (!server) return;
    yield* Effect.callback<void>((resume) => {
      server.closeAllConnections?.();
      server.close(() => resume(Effect.void));
    }).pipe(Effect.timeout("2 seconds"), Effect.ignore);
  });

  const ensureRemoteDesktopProxy = Effect.fn("OpenBot.extensionsEnsureRdProxy")(function* () {
    if (remoteDesktopProxyServer && remoteDesktopProxyPort !== null) {
      return remoteDesktopProxyPort;
    }
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    const sendPlain = (res: NodeHttp.ServerResponse, status: number, text: string) => {
      if (res.headersSent || res.writableEnded) return;
      res.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(text);
    };

    const server = NodeHttp.createServer((req, res) => {
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const match = /^\/sessions\/([A-Za-z0-9-]+)\/(viewer-state|moonlight(?:\/.*)?)$/u.exec(
        parsedUrl.pathname,
      );
      const sessionId = match?.[1];
      const route = match?.[2];
      const session = sessionId
        ? remoteDesktopManager.list().find((entry) => entry.id === sessionId)
        : undefined;
      if (!session || !sessionId || !route) {
        sendPlain(res, 404, "Remote session not found.");
        return;
      }

      const runtimeState = sunshineMoonlightRuntime?.state ?? null;
      if (!runtimeState) {
        sendPlain(res, 503, "Moonlight runtime is unavailable.");
        return;
      }

      if (route === "viewer-state" && req.method === "POST") {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        req.on("data", (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes <= MOONLIGHT_PROXY_MAX_BODY_BYTES) {
            chunks.push(chunk);
          }
        });
        req.once("end", () => {
          if (totalBytes <= MOONLIGHT_PROXY_MAX_BODY_BYTES && chunks.length > 0) {
            const decoded = decodeViewerStateUpdate(Buffer.concat(chunks).toString("utf8"));
            if (Option.isSome(decoded)) {
              if (decoded.value.state === "connected") {
                if (remoteDesktopLastError !== null) {
                  remoteDesktopLastError = null;
                  changed();
                }
              } else if (decoded.value.state === "error") {
                if (decoded.value.noPicture === true && remoteDesktopManager.list().length === 1) {
                  const runtime = sunshineMoonlightRuntime;
                  if (runtime) {
                    runFork(runtime.noPictureReceived().pipe(Effect.ignore));
                  }
                }
                if (!remoteDesktopLastError) {
                  remoteDesktopLastError =
                    decoded.value.message?.trim() || "Remote desktop stream failed.";
                  changed();
                }
              }
            }
          }
          if (!res.headersSent && !res.writableEnded) {
            res.writeHead(204, { "Cache-Control": "no-store" });
            res.end();
          }
        });
        req.once("error", () => {
          sendPlain(res, 400, "Invalid viewer state request.");
        });
        return;
      }

      if (!route.startsWith("moonlight")) {
        sendPlain(res, 404, "Remote route not found.");
        return;
      }

      const upstreamPath = route.slice("moonlight".length) || "/";
      if (upstreamPath === "/config.js") {
        res.writeHead(200, {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(
          `export default ${encodeJsonUnknown({
            path_prefix: `/sessions/${sessionId}/moonlight`,
            ice_servers: resolveRemoteDesktopIceServers(env),
          })}`,
        );
        return;
      }

      if (upstreamPath === "/openbot-paste.js") {
        res.writeHead(200, {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(
          remoteDesktopStreamWatchScript(
            session.serverId,
            remoteDesktopManager.list().length === 1 &&
              sunshineMoonlightRuntime?.canSwitchToSoftwareEncoder() === true,
          ) +
            remoteDesktopKeyboardScript() +
            remoteDesktopPasteScript(runtimePlatform),
        );
        return;
      }

      if (
        (upstreamPath === "/openbot-paste" || upstreamPath === "/openbot-clipboard") &&
        req.method === "POST"
      ) {
        const chunks: Buffer[] = [];
        let total = 0;
        const maxPasteBytes = 64 * 1024;
        req.on("data", (chunk: Buffer | string) => {
          const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
          total += buf.byteLength;
          if (total <= maxPasteBytes) chunks.push(buf);
        });
        req.once("end", () => {
          if (total > maxPasteBytes) {
            sendPlain(res, 413, "Paste payload too large.");
            return;
          }
          const raw = Buffer.concat(chunks).toString("utf8").trim();
          if (raw.length > 0) {
            let text = raw;
            try {
              const parsed = parseJsonUnknown(raw) as { text?: unknown };
              if (typeof parsed?.text === "string") text = parsed.text;
            } catch {
              // Accept raw plain-text paste payloads directly.
            }
            if (text.length > 0) {
              writeHostClipboard(text, runtimePlatform, env);
            }
          }
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(encodeJsonUnknown({ ok: true, bytes: total }));
        });
        return;
      }

      if (!allowedMoonlightProxyPath(upstreamPath)) {
        sendPlain(res, 404, "Moonlight route is not exposed.");
        return;
      }

      const target = new URL(`${upstreamPath}${parsedUrl.search}`, runtimeState.baseUrl);
      const injectViewerScript = upstreamPath === "/stream.html" && req.method === "GET";
      const upstreamReq = NodeHttp.request(
        target,
        {
          method: req.method,
          headers: {
            accept: req.headers.accept ?? "*/*",
            "content-type": req.headers["content-type"] ?? "application/octet-stream",
            [runtimeState.authHeader]: MOONLIGHT_PROXY_USER,
          },
        },
        (upstreamRes) => {
          const headers: NodeHttp.IncomingHttpHeaders = { ...upstreamRes.headers };
          delete headers["set-cookie"];
          if (
            injectViewerScript &&
            upstreamRes.statusCode === 200 &&
            !headers["content-encoding"]
          ) {
            const chunks: Buffer[] = [];
            upstreamRes.on("data", (chunk: Buffer) => chunks.push(chunk));
            upstreamRes.once("end", () => {
              const html = Buffer.concat(chunks)
                .toString("utf8")
                .replace("<head>", '<head><script type="module" src="openbot-paste.js"></script>');
              const page = Buffer.from(html, "utf8");
              delete headers["content-length"];
              delete headers["transfer-encoding"];
              if (!res.headersSent && !res.writableEnded) {
                res.writeHead(200, { ...headers, "content-length": String(page.byteLength) });
                res.end(page);
              }
            });
          } else {
            if (!res.headersSent && !res.writableEnded) {
              res.writeHead(upstreamRes.statusCode ?? 502, headers);
              upstreamRes.pipe(res);
            } else {
              upstreamRes.resume();
            }
          }
          upstreamRes.once("error", () => {
            res.destroy();
          });
        },
      );
      upstreamReq.once("error", () => {
        sendPlain(res, 502, "Moonlight runtime request failed.");
      });
      const abortUpstream = () => {
        upstreamReq.destroy();
      };
      req.once("aborted", abortUpstream);
      res.once("close", abortUpstream);
      req.pipe(upstreamReq);
    });

    server.on("upgrade", (req, clientSocket, clientHead) => {
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const streamMatch = /^\/sessions\/([A-Za-z0-9-]+)\/stream$/u.exec(parsedUrl.pathname);
      const moonlightWsMatch =
        /^\/sessions\/([A-Za-z0-9-]+)\/moonlight(\/api\/host\/stream)$/u.exec(parsedUrl.pathname);
      const sessionId = streamMatch?.[1] ?? moonlightWsMatch?.[1];
      const session = sessionId
        ? remoteDesktopManager.list().find((entry) => entry.id === sessionId)
        : undefined;
      const runtimeState = sunshineMoonlightRuntime?.state ?? null;
      if (!session || !runtimeState) {
        clientSocket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const target = new URL(`/api/host/stream${parsedUrl.search}`, runtimeState.baseUrl);
      const upgradeHeaders: NodeHttp.OutgoingHttpHeaders = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        if (lower === "host" || lower === "cookie") continue;
        upgradeHeaders[key] = Array.isArray(value) ? [...value] : value;
      }
      upgradeHeaders.host = target.host;
      upgradeHeaders[runtimeState.authHeader] = MOONLIGHT_PROXY_USER;

      const upstreamReq = NodeHttp.request(target, {
        method: req.method ?? "GET",
        headers: upgradeHeaders,
      });

      upstreamReq.once("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
        const statusLine = `HTTP/1.1 ${upstreamRes.statusCode ?? 101} ${upstreamRes.statusMessage ?? "Switching Protocols"}\r\n`;
        const headerLines: string[] = [];
        for (let i = 0; i + 1 < upstreamRes.rawHeaders.length; i += 2) {
          const name = upstreamRes.rawHeaders[i];
          const val = upstreamRes.rawHeaders[i + 1];
          if (name !== undefined && val !== undefined && name.toLowerCase() !== "set-cookie") {
            headerLines.push(`${name}: ${val}\r\n`);
          }
        }
        clientSocket.write(`${statusLine}${headerLines.join("")}\r\n`);
        if (upstreamHead.byteLength > 0) {
          clientSocket.write(upstreamHead);
        }
        if (clientHead.byteLength > 0) {
          upstreamSocket.write(clientHead);
        }
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
        const cleanup = () => {
          upstreamSocket.destroy();
          clientSocket.destroy();
        };
        upstreamSocket.once("error", cleanup);
        clientSocket.once("error", cleanup);
        upstreamSocket.once("close", cleanup);
        clientSocket.once("close", cleanup);
      });

      upstreamReq.once("response", (upstreamRes) => {
        clientSocket.write(
          `HTTP/1.1 ${upstreamRes.statusCode ?? 502} ${upstreamRes.statusMessage ?? "Bad Gateway"}\r\nConnection: close\r\n\r\n`,
        );
        upstreamRes.resume();
        clientSocket.destroy();
      });

      upstreamReq.once("error", () => {
        clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
      });

      upstreamReq.end();
    });

    const bindHost = resolveRemoteDesktopProxyBindHost(
      env,
      Option.isSome(serverConfigOpt) ? serverConfigOpt.value.host : undefined,
      remoteDesktop.hostAddress,
    );

    const port = yield* Effect.callback<number, OpenBotChannelError>((resume) => {
      server.once("error", (error) => {
        resume(
          Effect.fail(
            refused(
              error instanceof Error
                ? `Could not start remote desktop viewer proxy: ${error.message}`
                : "Could not start remote desktop viewer proxy.",
            ),
          ),
        );
      });
      server.listen(0, bindHost, () => {
        server.unref();
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close();
          resume(Effect.fail(refused("Could not bind remote desktop viewer proxy port.")));
          return;
        }
        resume(Effect.succeed(address.port));
      });
    });

    remoteDesktopProxyServer = server;
    remoteDesktopProxyPort = port;
    remoteDesktopProxyBindHost = bindHost;
    return port;
  });

  const ensureSunshineMoonlightRuntime = (
    paths: RemoteDesktopRuntimePaths,
  ): SunshineMoonlightRuntime => {
    if (sunshineMoonlightRuntime) return sunshineMoonlightRuntime;
    sunshineMoonlightRuntime = new SunshineMoonlightRuntime({
      paths,
      stateDirectory: remoteDesktopRuntimeDir,
      platform: runtimePlatform,
      credentials: { username: "openbot", password: Hex.encode(nearCipherKey.subarray(0, 16)) },
      getDisplays: () => remoteDesktopDisplays,
      getIceServers: () =>
        Effect.succeed(
          resolveRemoteDesktopIceServers(env).map((server) => ({
            urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
            ...(server.username !== undefined ? { username: server.username } : {}),
            ...(server.credential !== undefined ? { credential: server.credential } : {}),
          })),
        ),
      onDiagnostic: (source, text) => {
        if (runtimePlatform === "darwin" && sunshineMoonlightRuntime?.screenCaptureDenied()) {
          if (remoteDesktopLastError !== MACOS_SCREEN_RECORDING_ERROR) {
            remoteDesktopLastError = MACOS_SCREEN_RECORDING_ERROR;
            changed();
          }
          return;
        }
        if (runtimePlatform === "win32" && sunshineMoonlightRuntime?.windowsCaptureDenied()) {
          if (remoteDesktopLastError !== WINDOWS_SCREEN_CAPTURE_ERROR) {
            remoteDesktopLastError = WINDOWS_SCREEN_CAPTURE_ERROR;
            changed();
          }
          return;
        }
        const classified = classifyRemoteDesktopDiagnostic(source, text, runtimePlatform);
        if (classified && remoteDesktopLastError !== MACOS_SCREEN_RECORDING_ERROR) {
          if (remoteDesktopLastError !== classified) {
            remoteDesktopLastError = classified;
            changed();
          }
        }
      },
      onExit: (source) => {
        if (remoteDesktopRunning) {
          remoteDesktopRunning = false;
          if (!remoteDesktopLastError) {
            remoteDesktopLastError = `Remote desktop ${source} process exited unexpectedly.`;
          }
          changed();
        }
      },
    });
    return sunshineMoonlightRuntime;
  };

  let sessionSeq = 0;
  const createRemoteDesktopSessionOp = Effect.fn("OpenBot.extensionsCreateRdSession")(function* (
    serverId: string,
  ) {
    sessionSeq += 1;
    const nowMs = yield* Clock.currentTimeMillis;
    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const grantExpiresAt = DateTime.formatIso(
      DateTime.makeUnsafe(nowMs + REMOTE_DESKTOP_SESSION_TTL_MS),
    );
    const sessionId = `rd-session-${nowMs.toString(36)}-${sessionSeq}`;
    const runtimeState = sunshineMoonlightRuntime?.state ?? null;
    const displays =
      runtimeState && runtimeState.displays.length > 0
        ? runtimeState.displays
        : remoteDesktopDisplays;
    const displayId =
      runtimeState?.selectedDisplayId ?? selectedRemoteDisplayId ?? displays[0]?.id ?? null;
    const proxyPort = runtimeState
      ? yield* ensureRemoteDesktopProxy().pipe(
          Effect.mapError((cause) => new RemoteWorkflowError({ cause })),
        )
      : null;
    const viewerHost =
      remoteDesktopProxyBindHost &&
      remoteDesktopProxyBindHost !== "0.0.0.0" &&
      remoteDesktopProxyBindHost !== "::"
        ? remoteDesktopProxyBindHost
        : isLoopbackHost(remoteDesktop.hostAddress)
          ? "127.0.0.1"
          : remoteDesktop.hostAddress;
    const viewerUrl =
      runtimeState && proxyPort !== null
        ? `http://${viewerHost}:${proxyPort}/sessions/${sessionId}/moonlight/stream.html?hostId=${encodeURIComponent(String(runtimeState.hostId))}&appId=${encodeURIComponent(String(runtimeState.desktopAppId))}`
        : screenGatewayEndpointUrl
          ? `${screenGatewayEndpointUrl.replace(/\/+$/u, "")}/sessions/${sessionId}`
          : `http://${remoteDesktop.hostAddress}:${remoteDesktop.port}/sessions/${sessionId}`;
    const session: VendorRemoteDesktopSession = {
      id: sessionId,
      serverId,
      viewerUrl,
      viewerGrant: Base64Url.encode(new TextEncoder().encode(`${serverId}:${sessionId}:${nowMs}`)),
      displays: displays.map((d) => ({ ...d })),
      selectedDisplayId: displayId,
      phase: "connected",
      transport: relayUrl ? "relay" : "p2p",
      errorCode: null,
      message: null,
      createdAt,
      grantExpiresAt,
    };
    return session;
  });

  const selectRemoteDesktopDisplayOp = Effect.fn("OpenBot.extensionsSelectRdDisplay")(function* (
    _serverId: string,
    displayId: string,
  ) {
    selectedRemoteDisplayId = displayId;
    if (sunshineMoonlightRuntime?.state) {
      yield* sunshineMoonlightRuntime
        .selectDisplay(displayId)
        .pipe(Effect.mapError((cause) => new RemoteWorkflowError({ cause })));
    }
  });

  const remoteDesktopManager = new RemoteDesktopManager({
    createRemoteDesktopSession: createRemoteDesktopSessionOp,
    closeRemoteDesktopSession: () => Effect.void,
    selectRemoteDesktopDisplay: selectRemoteDesktopDisplayOp,
  });
  remoteDesktopManager.on("changed", () => {
    changed();
  });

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

  const nearWalletSnapshot = (): OpenBotNearWalletSnapshot => {
    const serviceStatus = nearWalletService.status();
    const signingPage = nearWalletService.signingPage("web");
    const serviceConnected = serviceStatus.state === "ready" || serviceStatus.state === "frozen";
    return {
      connected: nearWallet.connected || serviceConnected,
      network: nearWallet.network,
      accountId: nearWallet.accountId ?? serviceStatus.account?.accountId ?? null,
      publicKey: nearWallet.publicKey,
      balanceNear: nearWallet.balanceNear,
      hasPrivateKey: hasNearPrivateKey,
      pendingRequests: nearWallet.pendingRequests.map((entry) => ({ ...entry })),
      intentsState: serviceStatus.state,
      dailyBudgetUsd: serviceStatus.account?.dailyBudgetUsd ?? nearWallet.dailyBudgetUsd,
      spentTodayUsd: serviceStatus.account?.spentTodayUsd ?? null,
      ownerApproval: serviceStatus.account?.ownerApproval ?? true,
      frozen: serviceStatus.state === "frozen",
      grantExpiresAt: serviceStatus.account?.grantExpiresAt ?? null,
      policyChangeAvailableAt: serviceStatus.account?.policyChangeAvailableAt ?? null,
      allAgents: serviceStatus.allAgents,
      agentIds: [...serviceStatus.agentIds],
      balances: [...serviceStatus.balances],
      depositAssets: [...serviceStatus.depositAssets],
      rules: [...serviceStatus.rules],
      payments: [...serviceStatus.payments],
      signing: serviceStatus.signing
        ? {
            action: serviceStatus.signing.action,
            ...(serviceStatus.signing.requestId
              ? { requestId: serviceStatus.signing.requestId }
              : {}),
          }
        : null,
      ownerBackupState: serviceStatus.ownerBackup?.state ?? null,
      ownerBackupCheckedAt: serviceStatus.ownerBackup?.checkedAt ?? null,
      signingPageUrl: signingPage?.url ?? (serviceStatus.signing ? lastOpenedNearSigningUrl : null),
      signingNonce: signingPage?.nonce ?? null,
      lastTxHash: nearWallet.lastTxHash,
      error: serviceStatus.error ?? null,
    };
  };

  const mapRemoteDisplay = (display: VendorRemoteDesktopDisplay): OpenBotRemoteDesktopDisplay => ({
    id: display.id,
    label: display.label,
    width: display.width,
    height: display.height,
    primary: display.primary,
  });

  const mapRemoteSession = (session: VendorRemoteDesktopSession): OpenBotRemoteDesktopSession => ({
    id: session.id,
    serverId: session.serverId,
    viewerUrl: session.viewerUrl,
    selectedDisplayId: session.selectedDisplayId,
    phase: session.phase,
    transport: session.transport,
    createdAt: session.createdAt,
    grantExpiresAt: session.grantExpiresAt,
    displays: session.displays.map(mapRemoteDisplay),
  });

  const remoteDesktopSnapshot = (): OpenBotRemoteDesktopSnapshot => {
    const activeSessions = remoteDesktopManager.list();
    const runtimeDisplays =
      sunshineMoonlightRuntime?.state?.displays &&
      sunshineMoonlightRuntime.state.displays.length > 0
        ? sunshineMoonlightRuntime.state.displays
        : remoteDesktopDisplays;
    return {
      enabled: remoteDesktop.enabled,
      running: remoteDesktopRunning,
      provider: remoteDesktop.provider,
      sunshineInstalled: resolvedRemoteRuntime !== null || sunshineBinaryPath !== null,
      hostAddress: remoteDesktop.hostAddress,
      port: remoteDesktop.port,
      fps: remoteDesktop.fps,
      bitrateKbps: remoteDesktop.bitrateKbps,
      pairedClients: remoteDesktop.pairedClients.map((client) => ({ ...client })),
      lastError: remoteDesktopLastError,
      remoteDesktopCapabilities: {
        runtimeResolved: resolvedRemoteRuntime !== null,
        runtimePath: resolvedRemoteRuntime?.sunshine ?? sunshineBinaryPath,
        minimumMacosOk,
        activeSessions: activeSessions.length,
        keyboardScriptReady,
      },
      sessions: activeSessions.map(mapRemoteSession),
      displays: runtimeDisplays.map(mapRemoteDisplay),
      selectedDisplayId:
        sunshineMoonlightRuntime?.state?.selectedDisplayId ?? selectedRemoteDisplayId,
    };
  };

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

  // ── 1. Plugin Catalog & Runtime MCP Loader ────────────────────────────────

  const syncPluginMcpServers = Effect.fn("OpenBot.extensionsSyncPluginMcpServers")(function* (
    plugin: OpenBotPluginEntry,
    enabled: boolean,
  ): Effect.fn.Return<readonly string[], never> {
    const extracted = extractPluginMcpServers(plugin);
    if (Option.isNone(serverSettingsOpt)) {
      return enabled ? extracted.map((item) => item.serverName) : [];
    }
    const patch: Record<string, McpServerConfig | null> = {};
    if (enabled) {
      for (const item of extracted) {
        patch[item.serverName] = item.config;
      }
      for (const prev of plugin.syncedMcpServers ?? []) {
        if (!(prev in patch)) {
          patch[prev] = null;
        }
      }
    } else {
      const toRemove = new Set<string>([
        ...(plugin.syncedMcpServers ?? []),
        ...extracted.map((item) => item.serverName),
      ]);
      for (const name of toRemove) {
        patch[name] = null;
      }
    }
    if (Object.keys(patch).length > 0) {
      yield* serverSettingsOpt.value
        .updateSettings({ mcpServers: patch as Record<McpServerName, McpServerConfig | null> })
        .pipe(Effect.ignore);
    }
    return enabled ? extracted.map((item) => item.serverName) : [];
  });

  // Ensure enabled persisted plugins have their MCP servers active in ServerSettingsService on boot.
  for (let i = 0; i < plugins.length; i += 1) {
    const entry = plugins[i];
    if (entry && entry.enabled && entry.manifestJson) {
      const synced = yield* syncPluginMcpServers(entry, true);
      if (synced.length > 0) {
        plugins[i] = { ...entry, syncedMcpServers: [...synced] };
      }
    }
  }

  const listCatalog = Effect.fn("OpenBot.extensionsListCatalog")(function* (input?: {
    readonly query?: string;
    readonly category?: string;
  }) {
    const localInstalled: OpenBotCatalogPlugin[] = plugins.map((local) => ({
      ...local,
      installed: true,
    }));
    const localBySlug = new Map(localInstalled.map((entry) => [entry.slug, entry]));

    let relayConnected = false;
    const remoteEntries: OpenBotCatalogPlugin[] = [];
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

        // Prefer OpenBot's canonical PluginCatalog schema when the relay serves v1 catalog format.
        const decodedCatalog = yield* Effect.try({
          try: () => decodePluginCatalog(parsed),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (decodedCatalog) {
          relayConnected = true;
          const bundledSlugs = new Set(pluginCatalogService.slugs());
          const hostCatalog = pluginsForHost(decodedCatalog.plugins, bundledSlugs, true);
          for (const catalogPlugin of hostCatalog) {
            const converted = catalogPluginToOpenBotCatalogPlugin(catalogPlugin);
            const existing = localBySlug.get(converted.slug);
            remoteEntries.push(
              existing
                ? {
                    ...converted,
                    id: existing.id,
                    enabled: existing.enabled,
                    installed: true,
                    installedAt: existing.installedAt,
                    ...(existing.syncedMcpServers
                      ? { syncedMcpServers: existing.syncedMcpServers }
                      : {}),
                  }
                : converted,
            );
          }
        } else {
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
              const existing = localBySlug.get(remote.slug);
              remoteEntries.push(
                existing
                  ? {
                      ...remote,
                      id: existing.id,
                      enabled: existing.enabled,
                      installed: true,
                      installedAt: existing.installedAt,
                      ...(existing.syncedMcpServers
                        ? { syncedMcpServers: existing.syncedMcpServers }
                        : {}),
                    }
                  : remote,
              );
            }
          }
        }
      }
    }

    const bundledWithInstalled = bundledCatalogEntries.map((entry) => {
      const existing = localBySlug.get(entry.slug);
      return existing
        ? {
            ...entry,
            id: existing.id,
            enabled: existing.enabled,
            installed: true,
            installedAt: existing.installedAt,
            ...(existing.syncedMcpServers ? { syncedMcpServers: existing.syncedMcpServers } : {}),
          }
        : entry;
    });
    const combinedCatalog = [...remoteEntries];
    const seenCatalogSlugs = new Set(remoteEntries.map((entry) => entry.slug));
    for (const bundled of bundledWithInstalled) {
      if (seenCatalogSlugs.has(bundled.slug)) continue;
      seenCatalogSlugs.add(bundled.slug);
      combinedCatalog.push(bundled);
    }
    const merged = withBundledPlugins(combinedCatalog, localInstalled);

    const q = input?.query?.trim().toLowerCase() ?? "";
    const cat = input?.category?.trim().toLowerCase() ?? "";
    const filtered = merged.filter((plugin) => {
      if (cat && plugin.category.toLowerCase() !== cat) return false;
      if (q) {
        const hay = `${plugin.name} ${plugin.slug} ${plugin.description} ${plugin.category}`;
        if (!hay.toLowerCase().includes(q)) return false;
      }
      return true;
    });

    return { plugins: filtered, relayConnected };
  });

  const resolvePluginSlugInput = (raw: string): Effect.Effect<string, OpenBotChannelError> => {
    const trimmed = raw.trim();
    if (/^(?:openbot:\/\/plugins|https:\/\/openbot\.run\/plugins)\//iu.test(trimmed)) {
      return Effect.try({
        try: () => parsePluginUrl(trimmed),
        catch: () => refused(`Invalid OpenBot plugin link "${raw}".`),
      });
    }
    return normalizeSlug(trimmed, "plugin");
  };

  const installPluginInternal = Effect.fn("OpenBot.extensionsInstallPlugin")(function* (
    input: InstallPluginInput,
  ) {
    const slug = yield* resolvePluginSlugInput(input.slug);
    const name = input.name.trim();
    if (!name) return yield* refused("Plugin name is required.");
    const timestamp = yield* nowIso();
    const existingIndex = plugins.findIndex((entry) => entry.slug === slug);
    const existing = existingIndex >= 0 ? plugins[existingIndex] : undefined;
    const baseEntry: OpenBotPluginEntry = {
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
      ...(existing?.syncedMcpServers ? { syncedMcpServers: existing.syncedMcpServers } : {}),
    };
    const syncedMcpServers = yield* syncPluginMcpServers(baseEntry, baseEntry.enabled);
    const entry: OpenBotPluginEntry = {
      ...baseEntry,
      ...(syncedMcpServers.length > 0 ? { syncedMcpServers: [...syncedMcpServers] } : {}),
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
    const syncedMcpServers = yield* syncPluginMcpServers(existing, enabled);
    const updated: OpenBotPluginEntry = {
      ...existing,
      enabled,
      syncedMcpServers: [...syncedMcpServers],
    };
    plugins[index] = updated;
    yield* persistPlugins();
    changed();
    return updated;
  });

  const uninstallPluginInternal = Effect.fn("OpenBot.extensionsUninstallPlugin")(function* (
    id: string,
  ) {
    const index = plugins.findIndex((entry) => entry.id === id);
    const existing = index >= 0 ? plugins[index] : undefined;
    if (!existing) return yield* notFound(`Plugin "${id}" was not found.`);
    yield* syncPluginMcpServers(existing, false);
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

  const siteVisibility = (rawSlug: string): OpenBotHostedSiteVisibility | null => {
    const normalized = rawSlug.trim().toLowerCase();
    const site = sites.find((entry) => entry.slug === normalized);
    return site ? site.visibility : null;
  };

  const readSiteFile = Effect.fn("OpenBot.extensionsReadSiteFile")(function* (
    rawSlug: string,
    filePath?: string,
    accessOptions?: { readonly authenticated?: boolean },
  ): Effect.fn.Return<ReadSiteFileResult, OpenBotChannelError> {
    const resolved = yield* resolveSafeSiteFile(rawSlug, filePath);
    const site = sites.find((entry) => entry.slug === resolved.slug);
    if (site?.visibility === "private" && accessOptions?.authenticated !== true) {
      return yield* refused(`Hosted site "${resolved.slug}" is private.`);
    }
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

  const nearRpcUrlFor = (network: OpenBotNearNetwork): string =>
    network === "mainnet" ? "https://rpc.mainnet.near.org" : "https://rpc.testnet.near.org";

  const broadcastNearTransaction = Effect.fn("OpenBot.extensionsBroadcastNearTx")(function* (
    network: OpenBotNearNetwork,
    accountId: string,
    request: OpenBotNearSignRequest,
    privateKeyBytes: Uint8Array,
  ): Effect.fn.Return<string | null, never> {
    const rpcUrl = nearRpcUrlFor(network);
    let signedTxBase64: string | null = null;

    if (request.argsJson) {
      const parsedArgs = yield* Effect.try({
        try: () => parseJsonUnknown(request.argsJson!),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (
        isRecord(parsedArgs) &&
        typeof parsedArgs.signedTransactionBase64 === "string" &&
        parsedArgs.signedTransactionBase64.trim().length > 0
      ) {
        signedTxBase64 = parsedArgs.signedTransactionBase64.trim();
      }
    }

    if (
      signedTxBase64 === null &&
      (request.kind === "transfer" || request.kind === "functionCall") &&
      request.receiverId
    ) {
      const derivedKey = yield* Effect.tryPromise({
        try: () => importNearEd25519Key(privateKeyBytes),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!derivedKey) return null;

      const accessKeyResponse = yield* Effect.tryPromise({
        try: () =>
          fetch(rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: encodeJsonUnknown({
              jsonrpc: "2.0",
              id: "t3-openbot-ak",
              method: "query",
              params: {
                request_type: "view_access_key",
                finality: "final",
                account_id: accountId,
                public_key: derivedKey.publicKeyString,
              },
            }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));

      if (!accessKeyResponse || !accessKeyResponse.ok) return null;
      const accessKeyText = yield* Effect.tryPromise({
        try: () => accessKeyResponse.text(),
        catch: () => "",
      }).pipe(Effect.orElseSucceed(() => ""));
      const accessKeyJson = yield* Effect.try({
        try: () => (accessKeyText ? parseJsonUnknown(accessKeyText) : null),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (
        !isRecord(accessKeyJson) ||
        !isRecord(accessKeyJson.result) ||
        typeof accessKeyJson.result.nonce !== "number" ||
        typeof accessKeyJson.result.block_hash !== "string"
      ) {
        return null;
      }
      const accessKeyNonce = accessKeyJson.result.nonce;
      const accessKeyBlockHash = accessKeyJson.result.block_hash;

      signedTxBase64 = yield* Effect.tryPromise({
        try: () =>
          buildSignedNearTransactionBase64({
            signerId: accountId,
            receiverId: request.receiverId!,
            nonce: BigInt(accessKeyNonce) + 1n,
            blockHashBase58: accessKeyBlockHash,
            kind: request.kind as "transfer" | "functionCall",
            amountNear: request.amountNear,
            methodName: request.methodName,
            argsJson: request.argsJson ?? null,
            privateKeyBytes,
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
    }

    if (!signedTxBase64) return null;

    const broadcastResponse = yield* Effect.tryPromise({
      try: () =>
        fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJsonUnknown({
            jsonrpc: "2.0",
            id: "t3-openbot-broadcast",
            method: "broadcast_tx_commit",
            params: [signedTxBase64],
          }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));

    if (!broadcastResponse || !broadcastResponse.ok) return null;
    const text = yield* Effect.tryPromise({
      try: () => broadcastResponse.text(),
      catch: () => "",
    }).pipe(Effect.orElseSucceed(() => ""));
    const parsed = yield* Effect.try({
      try: () => (text ? parseJsonUnknown(text) : null),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!isRecord(parsed) || !isRecord(parsed.result)) return null;
    const result = parsed.result;
    if (isRecord(result.transaction) && typeof result.transaction.hash === "string") {
      return result.transaction.hash;
    }
    if (isRecord(result.transaction_outcome) && typeof result.transaction_outcome.id === "string") {
      return result.transaction_outcome.id;
    }
    if (typeof result.transaction_hash === "string") {
      return result.transaction_hash;
    }
    return null;
  });

  const configureNearWalletInternal = Effect.fn("OpenBot.extensionsConfigureNearWallet")(function* (
    input: ConfigureNearWalletInput,
  ) {
    const accountId = input.accountId.trim();
    if (!accountId || /\s/.test(accountId)) {
      return yield* refused("A valid NEAR accountId is required.");
    }
    const privateKey = input.privateKey?.trim();
    let derivedPublicKey: string | null = null;
    if (privateKey) {
      const privateKeyBytes = new TextEncoder().encode(privateKey);
      yield* secrets
        .set(NEAR_PRIVATE_KEY_SECRET, privateKeyBytes)
        .pipe(Effect.mapError(() => refused("Could not store NEAR private key in secret store.")));
      hasNearPrivateKey = true;
      const imported = yield* Effect.tryPromise({
        try: () => importNearEd25519Key(privateKeyBytes),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (imported) derivedPublicKey = imported.publicKeyString;
    }
    const liveBalance = yield* fetchNearBalance(input.network, accountId).pipe(
      Effect.orElseSucceed(() => nearWallet.balanceNear),
    );
    nearWallet = {
      connected: true,
      network: input.network,
      accountId,
      publicKey: input.publicKey?.trim() || derivedPublicKey || nearWallet.publicKey || null,
      balanceNear: liveBalance,
      pendingRequests: nearWallet.pendingRequests,
      dailyBudgetUsd: nearWallet.dailyBudgetUsd,
      lastTxHash: nearWallet.lastTxHash,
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
      return { request: rejected, signature: null as string | null, txHash: null as string | null };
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
    const privateKeyBytes = Option.isSome(secretOpt) ? secretOpt.value : null;
    const signature = yield* computeNearSignature(canonicalPayload, privateKeyBytes);
    const txHash =
      privateKeyBytes && nearWallet.accountId
        ? yield* broadcastNearTransaction(
            nearWallet.network,
            nearWallet.accountId,
            existing,
            privateKeyBytes,
          )
        : null;
    const updated: OpenBotNearSignRequest = {
      ...existing,
      status: "approved",
      respondedAt,
      signature,
      ...(txHash ? { txHash } : {}),
    };
    nearWallet.pendingRequests[index] = updated;
    if (txHash) {
      nearWallet = { ...nearWallet, lastTxHash: txHash };
    }
    yield* persistNearWallet();
    changed();
    return { request: updated, signature, txHash };
  });

  const nearIntentsQuoteInternal = Effect.fn("OpenBot.extensionsNearIntentsQuote")(function* (
    input: NearIntentsQuoteInput,
  ) {
    const originAsset = input.originAsset.trim();
    const destinationAsset = input.destinationAsset.trim();
    const amount = input.amount.trim();
    if (!originAsset || !destinationAsset || !amount) {
      return yield* refused("originAsset, destinationAsset, and amount are required.");
    }
    const dryRun = input.dryRun ?? true;
    const recipient = input.recipient?.trim() || nearWallet.accountId || "";
    const deadlineMs = (yield* Clock.currentTimeMillis) + 10 * 60_000;
    const defaultDeadline = DateTime.formatIso(DateTime.makeUnsafe(deadlineMs));
    const quoteBody = {
      dry: dryRun,
      swapType: "EXACT_INPUT",
      slippageTolerance: 100,
      originAsset,
      depositType: "ORIGIN_CHAIN",
      destinationAsset,
      amount,
      refundTo: nearWallet.accountId ?? recipient,
      refundType: "ORIGIN_CHAIN",
      recipient,
      recipientType: "DESTINATION_CHAIN",
      deadline: defaultDeadline,
    };

    const gatewayOwners = nearIntentsGateway.owners();
    const quoteFetch =
      gatewayOwners.length > 0 ? nearIntentsGateway.fetch(gatewayOwners[0]!) : fetch;
    const quoteUrl =
      gatewayOwners.length > 0 && relayUrl ? `${relayUrl}/v0/quote` : NEAR_INTENTS_PUBLIC_QUOTE_URL;

    const response = yield* Effect.tryPromise({
      try: () =>
        quoteFetch(quoteUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJsonUnknown(quoteBody),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }),
      catch: () => refused("Could not reach NEAR Intents quote service."),
    });
    if (!response.ok) {
      return yield* refused(`NEAR Intents quote failed (HTTP ${response.status}).`);
    }
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => refused("Could not read NEAR Intents quote response."),
    });
    const parsed = yield* Effect.try({
      try: () => (text ? parseJsonUnknown(text) : null),
      catch: () => refused("Invalid JSON returned by NEAR Intents quote service."),
    });
    const quoteObj =
      isRecord(parsed) && isRecord(parsed.quote) ? parsed.quote : isRecord(parsed) ? parsed : {};
    const amountOut =
      typeof quoteObj.amountOut === "string"
        ? quoteObj.amountOut
        : typeof quoteObj.amountOutFormatted === "string"
          ? quoteObj.amountOutFormatted
          : null;
    const amountOutUsd = typeof quoteObj.amountOutUsd === "string" ? quoteObj.amountOutUsd : null;
    const depositAddress =
      typeof quoteObj.depositAddress === "string" ? quoteObj.depositAddress : null;
    const deadline = typeof quoteObj.deadline === "string" ? quoteObj.deadline : defaultDeadline;

    let txHash: string | null = null;
    if (!dryRun && depositAddress && nearWallet.connected && nearWallet.accountId) {
      const secretOpt = yield* secrets
        .get(NEAR_PRIVATE_KEY_SECRET)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(secretOpt)) {
        const swapReq: OpenBotNearSignRequest = {
          id: yield* nextId("near-swap"),
          kind: "transfer",
          receiverId: depositAddress,
          amountNear: amount,
          methodName: null,
          reason: `NEAR Intents swap ${originAsset} -> ${destinationAsset}`,
          status: "approved",
          createdAt: yield* nowIso(),
        };
        txHash = yield* broadcastNearTransaction(
          nearWallet.network,
          nearWallet.accountId,
          swapReq,
          secretOpt.value,
        );
        if (txHash) {
          nearWallet = { ...nearWallet, lastTxHash: txHash };
          yield* persistNearWallet();
          changed();
        }
      }
    }

    return {
      originAsset,
      destinationAsset,
      amountIn: amount,
      amountOut,
      amountOutUsd,
      depositAddress,
      deadline,
      dryRun,
      txHash,
    };
  });

  const nearWalletCreateInternal = Effect.fn("OpenBot.extensionsNearWalletCreate")(function* (
    input: NearWalletCreateActionInput,
  ) {
    const budget = input.dailyBudgetUsd.trim();
    if (!/^\d{1,9}(?:\.\d{1,2})?$/u.test(budget) || Number(budget) <= 0) {
      return yield* refused("dailyBudgetUsd must be a positive USD amount (e.g. 25.00).");
    }
    yield* nearWalletService.create({
      dailyBudgetUsd: budget,
      ...(input.passkey !== undefined ? { passkey: input.passkey } : {}),
    });
    nearWallet = { ...nearWallet, dailyBudgetUsd: budget };
    yield* persistNearWallet();
    changed();
    return nearWalletSnapshot();
  });

  const nearWalletBackupInternal = Effect.fn("OpenBot.extensionsNearWalletBackup")(function* () {
    const before = nearWalletService.status();
    if (before.state === "signed-out" || before.state === "no-wallet") {
      return {
        ok: true as const,
        message: "NEAR passkey backup not registered yet.",
      };
    }
    yield* nearWalletService.checkBackup();
    const after = nearWalletService.status();
    const backupState = after.ownerBackup?.state ?? null;
    changed();
    return {
      ok: true as const,
      message: backupState
        ? `NEAR passkey backup verified: ${backupState}.`
        : "NEAR passkey backup verification completed.",
    };
  });

  const mapNearError = (error: unknown) =>
    refused(error instanceof Error ? error.message : "NEAR wallet operation failed.");

  const nearWalletRefresh = () =>
    nearWalletService.refresh().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletSetBudget = (dailyBudgetUsd: string) =>
    nearWalletService.setBudget(dailyBudgetUsd).pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletSetAgents = (input: {
    readonly allAgents: boolean;
    readonly agentIds: readonly string[];
  }) =>
    nearWalletService.setAgents({ allAgents: input.allAgents, agentIds: [...input.agentIds] }).pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletRenewGrant = () =>
    nearWalletService.renewGrant().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletFreeze = () =>
    nearWalletService.freeze().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletUnfreeze = () =>
    nearWalletService.unfreeze().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletDeposit = (assetId: string) =>
    nearWalletService.deposit({ assetId }).pipe(Effect.mapError(mapNearError));
  const nearWalletSaveRule = (input: {
    readonly domain: string;
    readonly recipients: readonly string[];
    readonly dailyUsd: 5 | 10 | 25 | 50 | 100;
  }) =>
    nearWalletService
      .saveRule({
        domain: input.domain,
        recipients: [...input.recipients],
        dailyUsd: input.dailyUsd,
      })
      .pipe(
        Effect.mapError(mapNearError),
        Effect.map(() => nearWalletSnapshot()),
      );
  const nearWalletRemoveRule = (domain: string) =>
    nearWalletService.removeRule(domain).pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletAllowPayment = (input: {
    readonly requestId: string;
    readonly dailyUsd: 5 | 10 | 25 | 50 | 100;
  }) =>
    nearWalletService.allowPayment(input).pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletOpenSigning = () =>
    nearWalletService.openSigning().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletCancelSigning = () =>
    Effect.sync(() => {
      nearWalletService.cancelSigning();
      lastOpenedNearSigningUrl = null;
      changed();
      return nearWalletSnapshot();
    });
  const nearPaymentPrepare = (request: Parameters<NearWalletService["prepare"]>[0]) =>
    nearWalletService.prepare(request).pipe(Effect.mapError(mapNearError));
  const nearPaymentPay = (requestId: string) =>
    nearWalletService.pay(requestId).pipe(Effect.mapError(mapNearError));
  const nearPaymentDrop = (requestId: string) => nearWalletService.drop(requestId);

  const submitNearSignatureInternal = Effect.fn("OpenBot.extensionsSubmitNearSignature")(
    (nonce: string, data: string) =>
      Effect.sync(() => {
        const accepted = nearWalletService.receiveSignature(nonce.trim(), data.trim());
        changed();
        return {
          ok: accepted,
          message: accepted
            ? "NEAR signature accepted."
            : "No pending NEAR signing session matched that nonce.",
        };
      }),
  );

  const disconnectNearWalletInternal = Effect.fn("OpenBot.extensionsDisconnectNearWallet")(
    function* () {
      yield* secrets.remove(NEAR_PRIVATE_KEY_SECRET).pipe(Effect.ignore);
      yield* nearWalletService.disconnect().pipe(Effect.ignore);
      hasNearPrivateKey = false;
      nearWallet = {
        connected: false,
        network: nearWallet.network,
        accountId: null,
        publicKey: null,
        balanceNear: null,
        pendingRequests: [],
        dailyBudgetUsd: null,
        lastTxHash: null,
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
    screenGatewayEndpointUrl = null;
    remoteDesktopRunning = false;
    remoteDesktopLastError = null;
    yield* remoteDesktopManager.stop().pipe(Effect.ignore);
    yield* closeRemoteDesktopProxy().pipe(Effect.ignore);
    if (sunshineMoonlightRuntime) {
      yield* sunshineMoonlightRuntime.stop().pipe(Effect.ignore);
    }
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

  const runCommandWithOutput = (
    command: string,
    args: ReadonlyArray<string>,
    timeoutMs = 180_000,
  ) =>
    Effect.callback<{ code: number | null; stdout: string; stderr: string }, OpenBotChannelError>(
      (resume) => {
        const child = NodeChildProcess.spawn(command, [...args], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (chunk: Buffer) => {
          stdout = (stdout + chunk.toString("utf8")).slice(-8192);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr = (stderr + chunk.toString("utf8")).slice(-8192);
        });
        child.once("error", (error) => {
          resume(
            Effect.fail(
              refused(error instanceof Error ? error.message : "Failed to run Sunshine installer."),
            ),
          );
        });
        child.once("close", (code) => {
          resume(Effect.succeed({ code, stdout, stderr }));
        });
        return Effect.sync(() => {
          child.kill("SIGTERM");
        });
      },
    ).pipe(
      Effect.timeoutOrElse({
        duration: `${timeoutMs} millis`,
        orElse: () =>
          Effect.fail(refused(`Command timed out after ${Math.round(timeoutMs / 1000)}s.`)),
      }),
    );

  const findExecutable = Effect.fn("OpenBot.extensionsFindExecutable")(function* (
    names: ReadonlyArray<string>,
    extraPaths: ReadonlyArray<string> = [],
  ) {
    const pathSep = platform === "win32" ? ";" : ":";
    const envPath = env.PATH ?? "";
    const candidates: string[] = [...extraPaths];
    for (const dir of envPath.split(pathSep)) {
      const trimmed = dir.trim();
      if (!trimmed) continue;
      for (const name of names) {
        candidates.push(path.join(trimmed, name));
      }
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

  const refreshRemoteDesktopInternal = Effect.fn("OpenBot.extensionsRefreshRemoteDesktop")(
    function* () {
      sunshineBinaryPath = yield* detectSunshineBinary();
      resolvedRemoteRuntime = yield* resolveBundledRemoteDesktopRuntime();
      if (sunshineBinaryPath || resolvedRemoteRuntime) {
        remoteDesktopLastError = null;
      }
      changed();
      return remoteDesktopSnapshot();
    },
  );

  const downloadBinary = Effect.fn("OpenBot.extensionsDownloadBinary")(
    function* (url: string) {
      const client = yield* HttpClient.HttpClient;
      const request = HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("user-agent", "Buding-Code-RemoteDesktop/1.0"),
      );
      const response = yield* client.execute(request);
      if (response.status < 200 || response.status >= 300) {
        return yield* refused(`Runtime download failed with HTTP ${response.status}.`);
      }
      const buffer = yield* response.arrayBuffer;
      return new Uint8Array(buffer);
    },
    Effect.timeoutOrElse({
      duration: "300 seconds",
      orElse: () => Effect.fail(refused("Runtime download timed out after 300s.")),
    }),
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError((cause) =>
      isOpenBotChannelError(cause)
        ? cause
        : refused(
            cause instanceof Error
              ? `Could not download embedded runtime: ${cause.message}`
              : "Could not download embedded runtime.",
          ),
    ),
  );

  const installSunshineInternal = Effect.fn("OpenBot.extensionsInstallSunshine")(function* () {
    resolvedRemoteRuntime = yield* resolveBundledRemoteDesktopRuntime();
    if (resolvedRemoteRuntime) {
      remoteDesktopLastError = null;
      if (remoteDesktop.provider !== "sunshine") {
        remoteDesktop = { ...remoteDesktop, provider: "sunshine" };
        yield* persistRemoteDesktop();
      }
      changed();
      return remoteDesktopSnapshot();
    }
    remoteDesktopLastError = null;

    const targetKey = `${runtimePlatform}-${architecture}`;
    const embeddedArtifact = EMBEDDED_RUNTIME_ARTIFACTS[targetKey];
    if (embeddedArtifact) {
      const archiveUrl = `${EMBEDDED_RUNTIME_BASE_URL}/${embeddedArtifact.asset}`;
      const bytes = yield* downloadBinary(archiveUrl).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            remoteDesktopLastError = error.message;
            changed();
          }),
        ),
      );
      const actualSha = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      if (actualSha !== embeddedArtifact.sha256) {
        const message = `Embedded runtime checksum mismatch (expected ${embeddedArtifact.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}).`;
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }

      const stageNow = yield* Clock.currentTimeMillis;
      const stageDir = path.join(stateDir, `remote-desktop-runtime-stage-${stageNow}`);
      const archivePath = path.join(stageDir, embeddedArtifact.asset);
      const extractDir = path.join(stageDir, "extracted");
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* fs
            .makeDirectory(extractDir, { recursive: true })
            .pipe(Effect.mapError((cause) => refused(String(cause))));
          yield* fs
            .writeFile(archivePath, bytes)
            .pipe(Effect.mapError((cause) => refused(String(cause))));
          const tarExe =
            (yield* findExecutable(
              platform === "win32" ? ["tar.exe", "tar"] : ["tar"],
              platform === "win32" ? [] : ["/usr/bin/tar", "/bin/tar"],
            )) ?? "tar";
          const tarArgs =
            platform === "win32"
              ? ["-xzf", archivePath, "-C", extractDir]
              : ["-xzf", archivePath, "-C", extractDir, "--no-same-owner"];
          const tarRes = yield* runCommandWithOutput(tarExe, tarArgs);
          if (tarRes.code !== 0) {
            return yield* refused(
              tarRes.stderr.trim() ||
                tarRes.stdout.trim() ||
                "Failed to extract embedded Sunshine/Moonlight runtime archive.",
            );
          }
          const extractedPlatformRoot = path.join(
            extractDir,
            "remote-desktop-runtime",
            runtimePlatform,
            architecture,
          );
          const hasExtracted = yield* fs
            .exists(extractedPlatformRoot)
            .pipe(Effect.orElseSucceed(() => false));
          if (!hasExtracted) {
            return yield* refused(
              `Extracted archive did not contain remote-desktop-runtime/${runtimePlatform}/${architecture}.`,
            );
          }
          const targetDest = path.join(managedRuntimeBaseDir, runtimePlatform, architecture);
          const hadTarget = yield* fs.exists(targetDest).pipe(Effect.orElseSucceed(() => false));
          if (hadTarget) {
            yield* fs
              .remove(targetDest, { recursive: true })
              .pipe(Effect.mapError((cause) => refused(String(cause))));
          }
          yield* fs
            .makeDirectory(path.dirname(targetDest), { recursive: true })
            .pipe(Effect.mapError((cause) => refused(String(cause))));
          yield* fs
            .copy(extractedPlatformRoot, targetDest, { overwrite: true })
            .pipe(Effect.mapError((cause) => refused(String(cause))));
        }),
        fs.remove(stageDir, { recursive: true }).pipe(Effect.ignore),
      ).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            remoteDesktopLastError = error.message;
            changed();
          }),
        ),
      );

      sunshineBinaryPath = yield* detectSunshineBinary();
      resolvedRemoteRuntime = yield* resolveBundledRemoteDesktopRuntime();
      if (!resolvedRemoteRuntime) {
        const message =
          "Embedded runtime was extracted but Sunshine/Moonlight binaries could not be verified.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
      if (remoteDesktop.provider !== "sunshine") {
        remoteDesktop = { ...remoteDesktop, provider: "sunshine" };
        yield* persistRemoteDesktop();
      }
      changed();
      return remoteDesktopSnapshot();
    }

    sunshineBinaryPath = yield* detectSunshineBinary();
    if (sunshineBinaryPath) {
      remoteDesktopLastError = null;
      changed();
      return remoteDesktopSnapshot();
    }
    if (platform === "darwin") {
      const brew = yield* findExecutable(
        ["brew"],
        ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"],
      );
      if (!brew) {
        const message =
          "Homebrew was not found. Install Homebrew from https://brew.sh or download Sunshine from https://github.com/LizardByte/Sunshine/releases.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
      const tapRes = yield* runCommandWithOutput(brew, ["tap", "LizardByte/homebrew"]);
      if (tapRes.code !== 0) {
        const message =
          tapRes.stderr.trim() || tapRes.stdout.trim() || "Failed to tap LizardByte/homebrew.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
      // Homebrew 4.x+ requires trusting third-party taps before loading their formulas.
      yield* runCommandWithOutput(brew, ["trust", "lizardbyte/homebrew"]).pipe(Effect.ignore);
      const installRes = yield* runCommandWithOutput(brew, ["install", "sunshine"]);
      if (installRes.code !== 0) {
        const message =
          installRes.stderr.trim() ||
          installRes.stdout.trim() ||
          "Failed to install Sunshine via Homebrew.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
    } else if (platform === "win32") {
      const winget = yield* findExecutable(["winget.exe", "winget"]);
      if (!winget) {
        const message =
          "winget was not found. Download Sunshine installer from https://github.com/LizardByte/Sunshine/releases.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
      const installRes = yield* runCommandWithOutput(winget, [
        "install",
        "--id",
        "LizardByte.Sunshine",
        "-e",
        "--accept-source-agreements",
        "--accept-package-agreements",
      ]);
      if (installRes.code !== 0) {
        const message =
          installRes.stderr.trim() ||
          installRes.stdout.trim() ||
          "Failed to install Sunshine via winget.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
    } else {
      const flatpak = yield* findExecutable(["flatpak"], ["/usr/bin/flatpak"]);
      if (!flatpak) {
        const message =
          "Flatpak was not found. Download Sunshine from https://github.com/LizardByte/Sunshine/releases.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
      const installRes = yield* runCommandWithOutput(flatpak, [
        "install",
        "-y",
        "flathub",
        "dev.lizardbyte.app.Sunshine",
      ]);
      if (installRes.code !== 0) {
        const message =
          installRes.stderr.trim() ||
          installRes.stdout.trim() ||
          "Failed to install Sunshine via Flatpak.";
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }
    }

    sunshineBinaryPath = yield* detectSunshineBinary();
    resolvedRemoteRuntime = yield* resolveBundledRemoteDesktopRuntime();
    changed();
    return remoteDesktopSnapshot();
  });

  const startRemoteDesktopInternal = Effect.fn("OpenBot.extensionsStartRemoteDesktop")(
    function* () {
      sunshineBinaryPath = yield* detectSunshineBinary();
      resolvedRemoteRuntime = yield* resolveBundledRemoteDesktopRuntime();
      remoteDesktopLastError = null;

      if (remoteDesktopRunning) {
        return remoteDesktopSnapshot();
      }

      if (resolvedRemoteRuntime && remoteDesktop.provider !== "vnc") {
        const runtime = ensureSunshineMoonlightRuntime(resolvedRemoteRuntime);
        const started = yield* runtime.start().pipe(Effect.result);
        if (started._tag === "Failure") {
          const cause = started.failure.cause;
          const message =
            cause instanceof Error
              ? `Could not start Sunshine/Moonlight runtime: ${cause.message}`
              : "Could not start Sunshine/Moonlight runtime.";
          remoteDesktopLastError = message;
          changed();
          return yield* refused(message);
        }
        yield* ensureRemoteDesktopProxy().pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              remoteDesktopLastError = error.message;
              changed();
            }),
          ),
        );
        if (started.success.displays.length > 0) {
          remoteDesktopDisplays = started.success.displays;
          selectedRemoteDisplayId =
            started.success.selectedDisplayId ?? started.success.displays[0]?.id ?? null;
        }
        if (runtimePlatform === "darwin" && runtime.screenCaptureDenied()) {
          remoteDesktopLastError = MACOS_SCREEN_RECORDING_ERROR;
        } else if (runtimePlatform === "win32" && runtime.windowsCaptureDenied()) {
          remoteDesktopLastError = WINDOWS_SCREEN_CAPTURE_ERROR;
        }
        if (remoteDesktop.provider !== "sunshine") {
          remoteDesktop = { ...remoteDesktop, provider: "sunshine" };
        }
      } else if (remoteDesktop.provider === "sunshine") {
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
      } else if (remoteDesktop.provider === "vnc") {
        const explicitVnc = env.OPENBOT_VNC_BIN?.trim();
        const vncBinary = explicitVnc
          ? (yield* fs.exists(explicitVnc).pipe(Effect.orElseSucceed(() => false)))
            ? explicitVnc
            : null
          : yield* findExecutable(
              ["x11vnc", "Xvnc", "tigervncserver", "vncserver", "wayvnc"],
              [
                "/usr/bin/x11vnc",
                "/usr/bin/Xvnc",
                "/usr/bin/tigervncserver",
                "/usr/bin/wayvnc",
                "/opt/homebrew/bin/x11vnc",
                "/usr/local/bin/x11vnc",
              ],
            );
        if (!vncBinary) {
          const message =
            "VNC server binary was not found (checked OPENBOT_VNC_BIN, x11vnc, Xvnc, tigervncserver, vncserver, wayvnc). Install a VNC server or set OPENBOT_VNC_BIN.";
          remoteDesktopLastError = message;
          changed();
          return yield* refused(message);
        }
        const vncBase = path.basename(vncBinary).toLowerCase();
        const vncArgs =
          vncBase === "x11vnc"
            ? ["-rfbport", String(remoteDesktop.port), "-forever", "-shared"]
            : vncBase === "wayvnc"
              ? [remoteDesktop.hostAddress || "127.0.0.1", String(remoteDesktop.port)]
              : ["-rfbport", String(remoteDesktop.port)];
        const scope = yield* Scope.make();
        const acquired = yield* Effect.acquireRelease(
          Effect.try({
            try: () => {
              const child = NodeChildProcess.spawn(vncBinary, vncArgs, {
                stdio: "ignore",
                env: {
                  ...process.env,
                  OPENBOT_VNC_PORT: String(remoteDesktop.port),
                  OPENBOT_VNC_HOST: remoteDesktop.hostAddress,
                },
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
                  ? `Could not launch VNC server: ${error.message}`
                  : "Could not launch VNC server.",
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
      } else if (remoteDesktop.provider === "screen-gateway") {
        const explicitBin = env.OPENBOT_SCREEN_GATEWAY_BIN?.trim();
        const gatewayBinary = explicitBin
          ? (yield* fs.exists(explicitBin).pipe(Effect.orElseSucceed(() => false)))
            ? explicitBin
            : null
          : yield* findExecutable(["screen-gateway", "openbot-screen-gateway"], []);
        const gatewayUrl = normalizeRelayUrl(env.OPENBOT_SCREEN_GATEWAY_URL);
        if (gatewayBinary) {
          const scope = yield* Scope.make();
          const acquired = yield* Effect.acquireRelease(
            Effect.try({
              try: () => {
                const child = NodeChildProcess.spawn(
                  gatewayBinary,
                  ["--port", String(remoteDesktop.port)],
                  {
                    stdio: "ignore",
                    env: {
                      ...process.env,
                      OPENBOT_SCREEN_GATEWAY_PORT: String(remoteDesktop.port),
                      OPENBOT_SCREEN_GATEWAY_HOST: remoteDesktop.hostAddress,
                    },
                  },
                );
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
                    ? `Could not launch screen-gateway: ${error.message}`
                    : "Could not launch screen-gateway.",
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
        } else if (gatewayUrl) {
          const probe = yield* Effect.tryPromise({
            try: () =>
              fetch(gatewayUrl, {
                method: "GET",
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
              }),
            catch: () =>
              refused(`Configured screen-gateway endpoint ${gatewayUrl} is unreachable.`),
          }).pipe(Effect.result);
          if (probe._tag === "Failure") {
            remoteDesktopLastError = probe.failure.message;
            changed();
            return yield* probe.failure;
          }
          if (!probe.success.ok && probe.success.status >= 500) {
            const message = `Configured screen-gateway endpoint ${gatewayUrl} returned HTTP ${probe.success.status}.`;
            remoteDesktopLastError = message;
            changed();
            return yield* refused(message);
          }
          screenGatewayEndpointUrl = gatewayUrl;
        } else {
          const message =
            "Screen gateway runtime is not installed or configured. Set OPENBOT_SCREEN_GATEWAY_BIN or OPENBOT_SCREEN_GATEWAY_URL, or install Sunshine.";
          remoteDesktopLastError = message;
          changed();
          return yield* refused(message);
        }
      } else {
        const message = `Unsupported remote desktop provider "${String(remoteDesktop.provider)}".`;
        remoteDesktopLastError = message;
        changed();
        return yield* refused(message);
      }

      remoteDesktop = { ...remoteDesktop, enabled: true };
      remoteDesktopRunning = true;
      yield* persistRemoteDesktop();
      changed();
      return remoteDesktopSnapshot();
    },
  );

  const createRemoteSessionInternal = Effect.fn("OpenBot.extensionsCreateRemoteSession")(function* (
    serverId?: string,
  ) {
    if (!remoteDesktop.enabled && !remoteDesktopRunning) {
      return yield* refused("Enable or start Remote Desktop before creating a session.");
    }
    const targetServer = serverId?.trim() || REMOTE_DESKTOP_DEFAULT_SERVER_ID;
    const outcome = yield* remoteDesktopManager
      .connect({ serverId: targetServer })
      .pipe(Effect.mapError(() => refused("Failed to create remote desktop session.")));
    if (outcome.status === "refused") {
      remoteDesktopLastError = outcome.message;
      changed();
      return yield* refused(outcome.message);
    }
    remoteDesktopLastError = null;
    changed();
    return remoteDesktopSnapshot();
  });

  const closeRemoteSessionInternal = Effect.fn("OpenBot.extensionsCloseRemoteSession")(function* (
    sessionId: string,
  ) {
    yield* remoteDesktopManager.disconnect(sessionId.trim());
    changed();
    return remoteDesktopSnapshot();
  });

  const selectRemoteDisplayInternal = Effect.fn("OpenBot.extensionsSelectRemoteDisplay")(function* (
    displayId: string,
    serverId?: string,
  ) {
    const trimmed = displayId.trim();
    if (!trimmed) return yield* refused("displayId is required.");
    const targetServer = serverId?.trim() || REMOTE_DESKTOP_DEFAULT_SERVER_ID;
    yield* remoteDesktopManager
      .selectDisplay(targetServer, trimmed)
      .pipe(Effect.mapError(() => refused(`Failed to select display "${trimmed}".`)));
    changed();
    return remoteDesktopSnapshot();
  });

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

  const updateOrgMemberRoleInternal = Effect.fn("OpenBot.extensionsUpdateOrgMemberRole")(
    function* (input: {
      readonly orgId: string;
      readonly memberId: string;
      readonly role: OpenBotOrgRole;
      readonly authToken?: string;
    }) {
      const index = orgs.findIndex((entry) => entry.id === input.orgId);
      const existing = index >= 0 ? orgs[index] : undefined;
      if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
      const memberIndex = existing.members.findIndex((m) => m.id === input.memberId);
      const member = memberIndex >= 0 ? existing.members[memberIndex] : undefined;
      if (!member) return yield* notFound(`Member "${input.memberId}" was not found.`);
      if (member.role === "owner") {
        return yield* refused("Cannot change the role of the organization owner.");
      }
      const token = resolveAuthToken(input.authToken);
      if (relayUrl && token) {
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(
              `${relayUrl}/v1/openbot/orgs/${encodeURIComponent(existing.id)}/members/${encodeURIComponent(member.id)}`,
              {
                method: "PATCH",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${token}`,
                },
                body: encodeJsonUnknown({ role: input.role }),
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
              },
            ),
          catch: () => refused("Could not reach relay organization service."),
        });
        if (!response.ok) {
          return yield* refused(`Relay rejected member role update (HTTP ${response.status}).`);
        }
      }
      const updatedMember: OpenBotOrgMember = {
        ...member,
        role: input.role,
      };
      const nextMembers = existing.members.map((m, idx) =>
        idx === memberIndex ? updatedMember : m,
      );
      orgs[index] = { ...existing, members: nextMembers };
      yield* persistOrgs();
      changed();
      return updatedMember;
    },
  );

  const updateOrgMemberRole = (input: {
    readonly orgId: string;
    readonly memberId: string;
    readonly role: OpenBotOrgRole;
    readonly authToken?: string;
  }) => lock.withPermit(updateOrgMemberRoleInternal(input));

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
      unsubscribeNearWallet();
      yield* nearWalletService.dispose().pipe(Effect.ignore);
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
  const nearIntentsQuote = (input: NearIntentsQuoteInput) =>
    lock.withPermit(nearIntentsQuoteInternal(input));
  // NearWalletService serializes owner steps with its own #ownerQueue; holding BotExtensions's
  // outer lock here would deadlock submitNearSignature / cancelSigning while passkey signing awaits.
  const nearWalletCreate = (input: NearWalletCreateActionInput) => nearWalletCreateInternal(input);
  const nearWalletBackup = () => nearWalletBackupInternal();
  const submitNearSignature = (nonce: string, data: string) =>
    submitNearSignatureInternal(nonce, data);
  const disconnectNearWallet = () => lock.withPermit(disconnectNearWalletInternal());

  const configureRemoteDesktop = (input: ConfigureRemoteDesktopInput) =>
    lock.withPermit(configureRemoteDesktopInternal(input));
  const startRemoteDesktop = () => lock.withPermit(startRemoteDesktopInternal());
  const installSunshine = () => lock.withPermit(installSunshineInternal());
  const refreshRemoteDesktop = () => lock.withPermit(refreshRemoteDesktopInternal());
  const stopRemoteDesktop = () => lock.withPermit(stopRemoteDesktopInternal());
  const pairRemoteDesktop = (pin: string, clientName?: string) =>
    lock.withPermit(pairRemoteDesktopInternal(pin, clientName));
  const createRemoteSession = (serverId?: string) =>
    lock.withPermit(createRemoteSessionInternal(serverId));
  const closeRemoteSession = (sessionId: string) =>
    lock.withPermit(closeRemoteSessionInternal(sessionId));
  const selectRemoteDisplay = (displayId: string, serverId?: string) =>
    lock.withPermit(selectRemoteDisplayInternal(displayId, serverId));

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
          ...(res.txHash !== undefined ? { txHash: res.txHash } : {}),
          snapshot: snapshot(),
        };
      }
      case "nearIntentsQuote": {
        const quote = yield* nearIntentsQuote({
          originAsset: input.originAsset,
          destinationAsset: input.destinationAsset,
          amount: input.amount,
          ...(input.recipient !== undefined ? { recipient: input.recipient } : {}),
          ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
        });
        return {
          _tag: "nearQuote" as const,
          ...quote,
          snapshot: snapshot(),
        };
      }
      case "nearWalletCreate": {
        yield* nearWalletCreate({
          dailyBudgetUsd: input.dailyBudgetUsd,
          ...(input.passkey !== undefined ? { passkey: input.passkey } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletBackup": {
        const res = yield* nearWalletBackup();
        return { _tag: "ok" as const, ok: res.ok, message: res.message, snapshot: snapshot() };
      }
      case "nearWalletRefresh": {
        yield* nearWalletRefresh();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletSetBudget": {
        yield* nearWalletSetBudget(input.dailyBudgetUsd);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletSetAgents": {
        yield* nearWalletSetAgents({ allAgents: input.allAgents, agentIds: input.agentIds });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletRenewGrant": {
        yield* nearWalletRenewGrant();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletFreeze": {
        yield* nearWalletFreeze();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletUnfreeze": {
        yield* nearWalletUnfreeze();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletDeposit": {
        const deposit = yield* nearWalletDeposit(input.assetId);
        return {
          _tag: "nearDeposit" as const,
          address: deposit.address,
          memo: deposit.memo ?? null,
          minAmount: deposit.minAmount ?? null,
          expiresAt: deposit.expiresAt ?? null,
          snapshot: snapshot(),
        };
      }
      case "nearWalletSaveRule": {
        yield* nearWalletSaveRule({
          domain: input.domain,
          recipients: input.recipients,
          dailyUsd: input.dailyUsd,
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletRemoveRule": {
        yield* nearWalletRemoveRule(input.domain);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletAllowPayment": {
        yield* nearWalletAllowPayment({
          requestId: input.requestId,
          dailyUsd: input.dailyUsd,
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletOpenSigning": {
        yield* nearWalletOpenSigning();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "nearWalletCancelSigning": {
        yield* nearWalletCancelSigning();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "submitNearSignature": {
        const res = yield* submitNearSignature(input.nonce, input.data);
        return { _tag: "ok" as const, ok: res.ok, message: res.message, snapshot: snapshot() };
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
      case "installSunshine": {
        yield* installSunshine();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "refreshRemoteDesktop": {
        yield* refreshRemoteDesktop();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "pairRemoteDesktop": {
        yield* pairRemoteDesktop(input.pin, input.clientName);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "createRemoteSession": {
        yield* createRemoteSession(input.serverId);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "closeRemoteSession": {
        yield* closeRemoteSession(input.sessionId);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "selectRemoteDisplay": {
        yield* selectRemoteDisplay(input.displayId, input.serverId);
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
    siteVisibility,
    configureNearWallet,
    refreshNearBalance,
    requestNearSign,
    respondNearSignRequest,
    nearIntentsQuote,
    nearWalletCreate,
    nearWalletBackup,
    nearWalletRefresh,
    nearWalletSetBudget,
    nearWalletSetAgents,
    nearWalletRenewGrant,
    nearWalletFreeze,
    nearWalletUnfreeze,
    nearWalletDeposit,
    nearWalletSaveRule,
    nearWalletRemoveRule,
    nearWalletAllowPayment,
    nearWalletOpenSigning,
    nearWalletCancelSigning,
    nearPaymentPrepare,
    nearPaymentPay,
    nearPaymentDrop,
    submitNearSignature,
    disconnectNearWallet,
    configureRemoteDesktop,
    startRemoteDesktop,
    stopRemoteDesktop,
    pairRemoteDesktop,
    createRemoteSession,
    closeRemoteSession,
    selectRemoteDisplay,
    startProcess,
    stopProcess,
    listProcesses,
    readProcessLogs,
    removeProcess,
    listOrgs,
    createOrg,
    updateOrg,
    addOrgMember,
    updateOrgMemberRole,
    removeOrgMember,
  };
});
