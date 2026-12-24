// oxlint-disable effecttsgo/node-builtin-import -- Supervised background processes, symlink-safe hosted site inspection, and Sunshine/Moonlight remote desktop streaming require node builtins.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeTls from "node:tls";
import * as NodeURL from "node:url";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { ChannelViewer } from "./AgentAccessStore.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { McpServerName, type McpServerConfig } from "@t3tools/contracts/agentTools";
import type { OpenBotServerAuditEntry } from "@t3tools/contracts/openbotAdminPolicies";
import type { OpenBotClientComputerSnapshot } from "@t3tools/contracts/openbotClientComputer";
import type { OpenBotComputerUseSnapshot } from "@t3tools/contracts/openbotComputerUse";
import {
  OpenBotBackgroundProcess,
  type OpenBotBackgroundProcessStatus,
  OpenBotCatalogPlugin,
  type OpenBotComputerActivityActionEntry,
  type OpenBotComputerActivityAgentSummary,
  type OpenBotComputerActivityClientDevice,
  type OpenBotComputerActivityClientSession,
  type OpenBotComputerActivityInput,
  type OpenBotComputerActivityReport,
  type OpenBotComputerActivityScreenshotMeta,
  type OpenBotComputerActivitySession,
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
  type OpenBotOrgHostKeyHandover,
  type OpenBotOrgHostKeySummary,
  type OpenBotOrgInvite,
  OpenBotOrganizationSummary,
  OpenBotOrgMember,
  type OpenBotOrgMemberSession,
  OpenBotOrgQuotas,
  type OpenBotOrgRole,
  type OpenBotOrphanedBackgroundProcess,
  OpenBotPluginEntry,
  type OpenBotPluginSource,
  type OpenBotRemoteDesktopDisplay,
  OpenBotRemoteDesktopPairedClient,
  type OpenBotRemoteDesktopProvider,
  type OpenBotRemoteDesktopSession,
  type OpenBotRemoteDesktopSetupStatus,
  type OpenBotRemoteDesktopSetupTarget,
  type OpenBotRemoteDesktopSnapshot,
  type OpenBotRemoteDesktopTestStatus,
} from "@t3tools/contracts/openbotExtensions";
import { redactSecrets } from "@t3tools/openbot-vendor";
import {
  NEAR_PASSKEY_WALLET_ORIGIN,
  NearMemberSigning,
  NearOperationError,
  NearOwnerSigning,
  NearWalletService,
  NearWalletStore,
  RelayedNearSignatures,
  createNearIntentsGateway,
  nearPasskeyPageOrigin,
  parseNearAgentsInput,
  parseNearAllowPaymentInput,
  parseNearBudgetInput,
  parseNearDepositInput,
  parseNearDomainInput,
  parseNearRuleInput,
  parseNearWalletCreateInput,
  type NearWalletStatus,
} from "@t3tools/openbot-vendor/near";
import {
  PLUGIN_CATALOG_PATH,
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
  SunshineApiError,
  SunshineMoonlightRuntime,
  decodeRemoteDesktopSignalControl,
  displayMacosVersion,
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
const REMOTE_DESKTOP_SUNSHINE_PASSWORD_SECRET = "openbot-remote-desktop-sunshine-password";
const NEAR_INTENTS_PUBLIC_QUOTE_URL = "https://1click.chaindefuser.com/v0/quote";
const NEAR_OWNER_ACTION_WAIT_MS = 60_000;
const NEAR_STATUS_REFRESH_MS = 30_000;
const REMOTE_DESKTOP_DEFAULT_SERVER_ID = "local";
export const REMOTE_DESKTOP_MAX_SESSIONS = 4;
const REMOTE_DESKTOP_GRANT_TTL_MS = 60_000;
const REMOTE_DESKTOP_VIEWER_RECONNECT_GRACE_MS = 60_000;
export const MAX_CLIPBOARD_BYTES = 1_048_576;
export const OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX = "/api/openbot/remote-screen/sessions";
export const OPENBOT_REMOTE_DESKTOP_V1_SESSIONS_PREFIX = "/v1/remote-screen/sessions";

export interface RemoteDesktopHttpProxyRequest {
  readonly sessionId: string;
  readonly route: string;
  readonly search: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: Uint8Array | null;
  readonly pathPrefix?: string;
}

export interface RemoteDesktopHttpProxyResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface RemoteDesktopStreamUpgradeTarget {
  readonly targetWsUrl: string;
  readonly authHeader: string;
  readonly slotUser: string;
  readonly onOpen: () => void;
  readonly onClose: () => void;
}

const REMOTE_DESKTOP_VIEWER_COOKIE = "openbotRemoteViewer";
const MAC_SCREEN_WAKE_TIMEOUT_MS = 2_000;
const MAC_SCREEN_WAKE_POLL_MS = 100;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ED25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
const MAX_PROCESS_LOG_LINES = 200;
const MAX_NEAR_REQUEST_HISTORY = 100;
const PROCESS_STOP_GRACE_MS = 2_000;
const PROCESS_KILL_WAIT_MS = 500;
const FETCH_TIMEOUT_MS = 10_000;

export const HOSTED_SITE_UPLOAD_LIMITS = {
  files: 20,
  totalBytes: 2 * 1024 * 1024,
  fileBytes: 1024 * 1024,
  pathLength: 240,
  uploadLifetimeMs: 15 * 60_000,
} as const;

const HOSTED_SITE_MIME_TYPES: Readonly<Record<string, readonly [string, ...string[]]>> = {
  html: ["text/html"],
  css: ["text/css"],
  js: ["text/javascript", "application/javascript"],
  mjs: ["text/javascript", "application/javascript"],
  json: ["application/json"],
  svg: ["image/svg+xml"],
  webp: ["image/webp"],
  png: ["image/png"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  ico: ["image/x-icon", "image/vnd.microsoft.icon"],
  woff2: ["font/woff2"],
  txt: ["text/plain"],
  webmanifest: ["application/manifest+json"],
};

export type HostedSitePathProblem = "invalid" | "hidden" | "unsafe" | "secret" | "archive";

const HOSTED_SITE_UNSAFE_SEGMENTS = new Set([".env", ".git", "node_modules", "server", "api"]);
const HOSTED_SITE_UNSAFE_FILE_NAME =
  /(?:^|[-_.])(?:credentials?|private[-_]?key|secret|service[-_]?account)(?:[-_.]|$)/iu;
const HOSTED_SITE_SERVER_SOURCE_NAME = /^(?:server|worker)\.[cm]?[jt]s$/iu;

export function checkHostedSitePath(
  value: string,
): { readonly path: string } | { readonly problem: HostedSitePathProblem } {
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (
    !normalized ||
    normalized.length > HOSTED_SITE_UPLOAD_LIMITS.pathLength ||
    normalized.startsWith("/") ||
    normalized.endsWith("/") ||
    normalized.includes("//") ||
    normalized.includes("\0") ||
    /^[a-zA-Z]:/u.test(normalized)
  ) {
    return { problem: "invalid" };
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return { problem: "invalid" };
  }
  if (segments.some((segment) => segment.startsWith("."))) return { problem: "hidden" };
  if (
    segments.some((segment) => !segment || HOSTED_SITE_UNSAFE_SEGMENTS.has(segment.toLowerCase()))
  ) {
    return { problem: "unsafe" };
  }
  const fileName = segments.at(-1) ?? "";
  if (
    HOSTED_SITE_UNSAFE_FILE_NAME.test(fileName) ||
    HOSTED_SITE_SERVER_SOURCE_NAME.test(fileName)
  ) {
    return { problem: "secret" };
  }
  if (/\.(?:map|zip|tar|gz)$/iu.test(normalized)) return { problem: "archive" };
  return { path: normalized };
}

const SENSITIVE_PLUGIN_ENV_PATTERN =
  /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|auth|credential|credentials|private[_-]?key|signing[_-]?key|encryption[_-]?key|bearer|pat|key)(?:$|[_-])|(?:secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key)$/iu;

export function isSensitivePluginEnvVar(name: string): boolean {
  return SENSITIVE_PLUGIN_ENV_PATTERN.test(name.trim());
}

const OPENBOT_AGENT_PROCESS_ENV = "OPENBOT_AGENT_PROCESS";
const BG_COMMAND_TIMEOUT_MS = 5_000;
const BG_COMMAND_MAX_BUFFER = 32 * 1024 * 1024;
const BG_MAX_COMMAND_LENGTH = 500;
const BG_STOP_GRACE_MS = 3_000;
const BG_STOP_CHECK_INTERVAL_MS = 100;

export interface BackgroundProcessAgentRef {
  readonly id: string;
  readonly workspacePath: string;
}

export interface BackgroundProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly uid: number;
  readonly startedAt: number;
  readonly command: string;
}

export function parseBackgroundProcessTable(text: string): BackgroundProcessRow[] {
  const rows: BackgroundProcessRow[] = [];
  for (const line of text.split("\n")) {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.+?)\s*$/u.exec(
        line,
      );
    if (!match) continue;
    const [, pid, ppid, uid, started, command] = match;
    const startedAt = Date.parse(started ?? "");
    if (Number.isNaN(startedAt) || !command) continue;
    rows.push({ pid: Number(pid), ppid: Number(ppid), uid: Number(uid), startedAt, command });
  }
  return rows;
}

export function parseLsofOutput(text: string): Map<number, string[]> {
  const names = new Map<number, string[]>();
  let current: string[] | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) {
      current = [];
      names.set(Number(line.slice(1)), current);
    } else if (line.startsWith("n")) {
      current?.push(line.slice(1));
    }
  }
  return names;
}

export function matchProcessOwner(
  cwd: string | undefined,
  agents: readonly BackgroundProcessAgentRef[],
): string | null {
  if (!cwd) return null;
  let owner: BackgroundProcessAgentRef | null = null;
  for (const agent of agents) {
    const inside =
      cwd === agent.workspacePath || cwd.startsWith(`${agent.workspacePath}${NodePath.sep}`);
    if (inside && agent.workspacePath.length > (owner?.workspacePath.length ?? -1)) {
      owner = agent;
    }
  }
  return owner?.id ?? null;
}

export function redactBackgroundCommand(command: string): string {
  return command
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/giu, "$1[REDACTED]$3")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu, "$1[REDACTED]")
    .replace(
      /\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|auth)\s*=\s*)([^\s'"]+|'[^']*'|"[^"]*")/giu,
      "$1[REDACTED]",
    )
    .replace(
      /(--?(?:token|secret|password|passwd|api-key|apikey|auth|bearer)\s+)([^\s'"]+|'[^']*'|"[^"]*")/giu,
      "$1[REDACTED]",
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/gu,
      "[REDACTED]",
    )
    .slice(0, BG_MAX_COMMAND_LENGTH);
}

const runOsCommand = (
  command: string,
  args: readonly string[],
): Effect.Effect<string, OpenBotChannelError> =>
  Effect.callback<string, OpenBotChannelError>((resume) => {
    const controller = new AbortController();
    NodeChildProcess.execFile(
      command,
      [...args],
      {
        encoding: "utf8",
        timeout: BG_COMMAND_TIMEOUT_MS,
        maxBuffer: BG_COMMAND_MAX_BUFFER,
        signal: controller.signal,
        env: command === "ps" ? { ...process.env, LC_ALL: "C" } : process.env,
      },
      (error, stdout) => {
        const errCode = (error as NodeJS.ErrnoException | null)?.code;
        if (
          error &&
          !(command === "lsof" && (errCode === "1" || (error as { code?: unknown }).code === 1))
        ) {
          resume(
            Effect.fail(
              new OpenBotChannelError({
                reason: "refused",
                message: error instanceof Error ? error.message : String(error),
              }),
            ),
          );
        } else {
          resume(Effect.succeed(stdout));
        }
      },
    );
    return Effect.sync(() => controller.abort());
  });

const readOsProcessTable = () =>
  runOsCommand("ps", ["-A", "-ww", "-o", "pid=,ppid=,uid=,lstart=,command="]).pipe(
    Effect.map(parseBackgroundProcessTable),
  );

const findMarkedAgentPids = Effect.fn("OpenBot.bgMarkedPids")(function* (
  platform: NodeJS.Platform,
  candidates: readonly number[],
) {
  if (candidates.length === 0) return new Set<number>();
  const marker = `${OPENBOT_AGENT_PROCESS_ENV}=1`;
  if (platform === "linux") {
    const marked = yield* Effect.forEach(
      candidates,
      (pid) =>
        Effect.tryPromise({
          try: () => NodeFSP.readFile(`/proc/${pid}/environ`, "latin1"),
          catch: () => "",
        }).pipe(
          Effect.map((environment) => `\0${environment}\0`.includes(`\0${marker}\0`)),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 16 },
    );
    return new Set(candidates.filter((_, idx) => marked[idx]));
  }
  const text = yield* runOsCommand("ps", [
    "-ww",
    "-E",
    "-o",
    "pid=,command=",
    "-p",
    candidates.join(","),
  ]).pipe(Effect.orElseSucceed(() => ""));
  const marked = new Set<number>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/u.exec(line);
    if (match && ` ${match[2]} `.includes(` ${marker} `)) marked.add(Number(match[1]));
  }
  return marked;
});

interface OrphanedProcessTree {
  readonly root: BackgroundProcessRow;
  readonly tree: BackgroundProcessRow[];
}

const findOrphanedAgentTrees = Effect.fn("OpenBot.bgFindOrphans")(function* (
  platform: NodeJS.Platform,
) {
  const rows = yield* readOsProcessTable();
  const uid = process.getuid?.() ?? -1;
  const children = new Map<number, BackgroundProcessRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.ppid) ?? [];
    siblings.push(row);
    children.set(row.ppid, siblings);
  }
  const reapers = new Set(
    rows
      .filter((row) => row.uid === uid && /(^|\/)systemd --user\b/u.test(row.command))
      .map((row) => row.pid),
  );
  const candidates = rows.filter(
    (row) =>
      row.uid === uid && row.pid !== process.pid && (row.ppid === 1 || reapers.has(row.ppid)),
  );
  const marked = yield* findMarkedAgentPids(
    platform,
    candidates.map((row) => row.pid),
  );
  const left: OrphanedProcessTree[] = [];
  for (const root of candidates) {
    if (!marked.has(root.pid)) continue;
    const tree = [root];
    for (let idx = 0; idx < tree.length; idx += 1) {
      tree.push(...(children.get(tree[idx]?.pid ?? -1) ?? []));
    }
    if (tree.some((row) => row.pid === process.pid)) continue;
    left.push({ root, tree });
  }
  return left;
});

const runLsof = (args: readonly string[]): Effect.Effect<Map<number, string[]>> =>
  runOsCommand("lsof", ["-nP", "-F", "pn", ...args]).pipe(
    Effect.map(parseLsofOutput),
    Effect.orElseSucceed(() => new Map<number, string[]>()),
  );

export const listOrphanedBackgroundProcesses = Effect.fn("OpenBot.listOrphanedBackgroundProcesses")(
  function* (platform: NodeJS.Platform, agents: readonly BackgroundProcessAgentRef[]) {
    if (platform === "win32") return null;
    const left = yield* findOrphanedAgentTrees(platform).pipe(Effect.orElseSucceed(() => []));
    if (left.length === 0) return [] as OpenBotOrphanedBackgroundProcess[];
    const roots = left.map(({ root }) => root.pid).join(",");
    const everyPid = left.flatMap(({ tree }) => tree.map((row) => row.pid)).join(",");
    const [cwds, listening] = yield* Effect.all(
      [
        runLsof(["-a", "-d", "cwd", "-p", roots]),
        runLsof(["-a", "-iTCP", "-sTCP:LISTEN", "-p", everyPid]),
      ],
      { concurrency: 2 },
    );
    const workspaces = yield* Effect.forEach(
      agents,
      (agent) =>
        Effect.tryPromise({
          try: () => NodeFSP.realpath(agent.workspacePath),
          catch: () => agent.workspacePath,
        }).pipe(
          Effect.orElseSucceed(() => agent.workspacePath),
          Effect.map((workspacePath) => ({ id: agent.id, workspacePath })),
        ),
      { concurrency: 16 },
    );
    return left
      .map(({ root, tree }): OpenBotOrphanedBackgroundProcess => {
        const ports = new Set<number>();
        for (const row of tree) {
          for (const address of listening.get(row.pid) ?? []) {
            const port = Number(address.slice(address.lastIndexOf(":") + 1));
            if (Number.isInteger(port) && port > 0) ports.add(port);
          }
        }
        return {
          id: `${root.pid}:${root.startedAt}`,
          pid: root.pid,
          command: redactBackgroundCommand(root.command),
          startedAt: root.startedAt,
          ports: [...ports].toSorted((a, b) => a - b),
          agentId: matchProcessOwner(cwds.get(root.pid)?.[0], workspaces),
        };
      })
      .toSorted((a, b) => b.startedAt - a.startedAt);
  },
);

const signalPid = (pid: number, sig: NodeJS.Signals | 0): boolean => {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
};

const stopOrphanedBackgroundProcess = Effect.fn("OpenBot.stopOrphanedBackgroundProcess")(function* (
  platform: NodeJS.Platform,
  id: string,
) {
  if (platform === "win32") return;
  const found = (yield* findOrphanedAgentTrees(platform).pipe(Effect.orElseSucceed(() => []))).find(
    ({ root }) => `${root.pid}:${root.startedAt}` === id,
  );
  if (!found) return;
  const pids = found.tree.map((row) => row.pid);
  for (const pid of pids) signalPid(pid, "SIGTERM");
  for (let waited = 0; waited < BG_STOP_GRACE_MS; waited += BG_STOP_CHECK_INTERVAL_MS) {
    if (!pids.some((pid) => signalPid(pid, 0))) return;
    yield* Effect.sleep(BG_STOP_CHECK_INTERVAL_MS);
  }
  const current = new Map(
    (yield* readOsProcessTable().pipe(Effect.orElseSucceed(() => []))).map((row) => [
      row.pid,
      row.startedAt,
    ]),
  );
  for (const row of found.tree) {
    if (current.get(row.pid) === row.startedAt) signalPid(row.pid, "SIGKILL");
  }
});

function isLinuxX11Session(env: Readonly<Record<string, string | undefined>>): boolean {
  return Boolean(env.DISPLAY) && !env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== "wayland";
}

let cachedSwVersVersion: string | null | undefined;

const execFileTextAsync = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Effect.Effect<string | null> =>
  Effect.callback<string | null>((resume) => {
    const child = NodeChildProcess.execFile(
      command,
      args,
      { encoding: "utf8", timeout: timeoutMs },
      (err, stdout) => {
        if (err || typeof stdout !== "string") {
          resume(Effect.succeed(null));
          return;
        }
        resume(Effect.succeed(stdout));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

export function resolveMacosVersion(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
  osReleaseOverride?: string,
): string | null {
  if (platform !== "darwin") return null;
  const explicit = env.MACOS_VERSION?.trim();
  if (explicit) return explicit;
  if (!osReleaseOverride && cachedSwVersVersion) {
    return cachedSwVersVersion;
  }
  const rel = osReleaseOverride ?? NodeOS.release();
  const [majorRaw, minorRaw = "0"] = rel.split(".");
  const darwinMajor = Number.parseInt(majorRaw ?? "", 10);
  const darwinMinor = Number.parseInt(minorRaw, 10) || 0;
  if (!Number.isFinite(darwinMajor) || darwinMajor < 20) return null;
  // Darwin 20.x -> macOS 11.x, Darwin 24.x -> macOS 15.x, Darwin 25.x -> macOS 26.x
  const macosMajor = darwinMajor >= 25 ? darwinMajor + 1 : darwinMajor - 9;
  return `${macosMajor}.${darwinMinor}.0`;
}

export const resolveMacosVersionAsync = Effect.fn("OpenBot.resolveMacosVersion")(function* (
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
  osReleaseOverride?: string,
): Effect.fn.Return<string | null> {
  if (platform !== "darwin") return null;
  const explicit = env.MACOS_VERSION?.trim();
  if (explicit) return explicit;
  if (!osReleaseOverride && cachedSwVersVersion === undefined) {
    const raw = yield* execFileTextAsync("sw_vers", ["-productVersion"], 1_500);
    const out = raw?.trim() ?? "";
    cachedSwVersVersion = /^\d+(?:\.\d+){1,2}$/u.test(out) ? out : null;
  }
  return resolveMacosVersion(platform, env, osReleaseOverride);
});

export function resolveRemoteDesktopViewerOrigin(input: {
  readonly publicHttpBaseUrl?: string | undefined;
  readonly bindHost: string | null;
  readonly hostAddress: string;
  readonly port: number;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string {
  const explicitBase =
    input.publicHttpBaseUrl?.trim() ||
    input.env.OPENBOT_REMOTE_DESKTOP_PUBLIC_URL?.trim() ||
    input.env.T3CODE_PUBLIC_URL?.trim();
  if (explicitBase) {
    const parsed = URL.parse(explicitBase);
    if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
      return `${parsed.protocol}//${parsed.hostname}:${input.port}`;
    }
  }
  const explicitPublicHost = input.env.OPENBOT_REMOTE_DESKTOP_PUBLIC_HOST?.trim();
  if (explicitPublicHost) {
    return `http://${explicitPublicHost}:${input.port}`;
  }
  if (input.bindHost && input.bindHost !== "0.0.0.0" && input.bindHost !== "::") {
    return `http://${input.bindHost}:${input.port}`;
  }
  if (!isLoopbackHost(input.hostAddress)) {
    return `http://${input.hostAddress}:${input.port}`;
  }
  if (input.bindHost === "0.0.0.0" || input.bindHost === "::") {
    const interfaces = NodeOS.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      for (const entry of entries ?? []) {
        if (!entry.internal && entry.family === "IPv4" && entry.address) {
          return `http://${entry.address}:${input.port}`;
        }
      }
    }
    const hostName = NodeOS.hostname().trim();
    if (hostName && !isLoopbackHost(hostName)) {
      return `http://${hostName}:${input.port}`;
    }
  }
  return `http://127.0.0.1:${input.port}`;
}

export const checkRemoteDesktopOsGuards = Effect.fn("OpenBot.checkRemoteDesktopOsGuards")(
  function* (input: {
    readonly platform: "darwin" | "win32" | "linux";
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly minimumMacosVersion?: string | null;
    readonly sessionDisconnected?: (() => boolean) | undefined;
    readonly screenLocked?: (() => boolean) | undefined;
    readonly wakeScreen?: (() => void) | undefined;
    readonly requireX11OnLinux?: boolean;
  }): Effect.fn.Return<void, OpenBotChannelError> {
    if (
      input.platform === "linux" &&
      input.requireX11OnLinux !== false &&
      !isLinuxX11Session(input.env)
    ) {
      return yield* refused(
        "Remote desktop on Linux requires an active X11 session (DISPLAY set, non-Wayland).",
      );
    }
    if (input.platform === "darwin" && input.minimumMacosVersion) {
      const macosVersion = yield* resolveMacosVersionAsync("darwin", input.env);
      if (macosVersion && isMacosOlderThan(macosVersion, input.minimumMacosVersion)) {
        return yield* refused(
          `Remote desktop requires macOS ${displayMacosVersion(input.minimumMacosVersion)} or newer (current: ${macosVersion}).`,
        );
      }
    }
    if (input.platform === "win32") {
      const disconnected =
        input.sessionDisconnected?.() ??
        input.env.SESSIONNAME?.trim().toLowerCase() === "disconnected";
      if (disconnected) {
        return yield* refused(
          "Windows desktop session is disconnected. Sign in to an active desktop session before starting remote desktop.",
        );
      }
    }
    if (input.platform === "darwin" && input.screenLocked?.()) {
      if (!input.wakeScreen) {
        return yield* refused(
          "macOS screen is locked. Unlock the Mac before starting a remote desktop session.",
        );
      }
      input.wakeScreen();
      let unlocked = false;
      for (let waited = 0; waited < MAC_SCREEN_WAKE_TIMEOUT_MS; waited += MAC_SCREEN_WAKE_POLL_MS) {
        yield* Effect.sleep(MAC_SCREEN_WAKE_POLL_MS);
        if (!input.screenLocked()) {
          unlocked = true;
          break;
        }
      }
      if (!unlocked) {
        return yield* refused(
          "macOS screen remained locked after wake attempt. Unlock the Mac and retry.",
        );
      }
    }
  },
);

function sendWsCloseFrame(socket: NodeNet.Socket, code: number, reason: string): void {
  if (socket.destroyed || !socket.writable) return;
  const reasonBytes = Buffer.from(reason, "utf8").subarray(0, 123);
  const payload = Buffer.alloc(2 + reasonBytes.byteLength);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  const header = Buffer.from([0x88, payload.byteLength]);
  try {
    socket.write(Buffer.concat([header, payload]));
    socket.end();
  } catch {
    socket.destroy();
  }
}

function parseViewerCookie(header: string | undefined, name: string): string | null {
  for (const item of header?.split(";") ?? []) {
    const [key, ...rest] = item.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function secretSha256(value: string): Buffer {
  return NodeCrypto.createHash("sha256").update(value).digest();
}

function safeDigestEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
}

const isPathInside = (parent: string, child: string): boolean => {
  const normalizedParent = NodePath.resolve(parent);
  const normalizedChild = NodePath.resolve(child);
  return (
    normalizedChild === normalizedParent ||
    normalizedChild.startsWith(`${normalizedParent}${NodePath.sep}`)
  );
};

export interface PreparedHostedSite {
  readonly framework: "vanilla" | "astro";
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly size: number;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
  }>;
}

export const prepareHostedSiteFromDirectory = Effect.fn("OpenBot.prepareHostedSiteFromDirectory")(
  function* (
    sourcePath: string,
    allowedRoots?: readonly string[],
  ): Effect.fn.Return<PreparedHostedSite, OpenBotChannelError> {
    if (!NodePath.isAbsolute(sourcePath)) {
      return yield* refused("Hosted site sourcePath must be an absolute path.");
    }
    const selectedRoot = NodePath.resolve(sourcePath);
    const rootStats = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(selectedRoot),
      catch: () => refused(`Hosted site sourcePath "${sourcePath}" could not be accessed.`),
    });
    if (rootStats.isSymbolicLink()) {
      return yield* refused("Hosted site root directory cannot be a symbolic link.");
    }
    if (!rootStats.isDirectory()) {
      return yield* refused("Hosted site sourcePath must be a directory.");
    }
    const root = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(selectedRoot),
      catch: () => refused("Could not resolve hosted site root directory."),
    });
    if (allowedRoots && allowedRoots.length > 0) {
      const canonicalRoots = yield* Effect.forEach(
        allowedRoots,
        (candidate) =>
          Effect.tryPromise({
            try: () => NodeFSP.realpath(NodePath.resolve(candidate)),
            catch: () => refused("Could not resolve allowed root."),
          }).pipe(Effect.orElseSucceed(() => null)),
        { concurrency: "unbounded" },
      );
      if (
        !canonicalRoots.some((candidate) => candidate !== null && isPathInside(candidate, root))
      ) {
        return yield* refused("Hosted site sourcePath must be inside an allowed workspace root.");
      }
    }

    // Detect framework (Astro vs vanilla) matching upstream hosted-site-service.ts
    let framework: "vanilla" | "astro" = "vanilla";
    const pkgPath = NodePath.join(root, "package.json");
    const pkgText = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(pkgPath, "utf8"),
      catch: (cause) => ({ code: (cause as NodeJS.ErrnoException | null)?.code ?? "ERR" }),
    }).pipe(Effect.result);
    if (pkgText._tag === "Success") {
      const parsedPkg = yield* Effect.try({
        try: () => parseJsonUnknown(pkgText.success),
        catch: () => refused("Hosted site package.json is not valid JSON."),
      });
      if (
        isRecord(parsedPkg) &&
        [parsedPkg.dependencies, parsedPkg.devDependencies].some(
          (group) => isRecord(group) && typeof group.astro === "string",
        )
      ) {
        framework = "astro";
      }
    } else if (pkgText.failure.code !== "ENOENT") {
      return yield* refused("Could not inspect package.json in hosted site directory.");
    }

    const astroConfigNames = ["astro.config.mjs", "astro.config.js", "astro.config.ts"];
    let astroConfigPath: string | null = null;
    for (const name of astroConfigNames) {
      const candidate = NodePath.join(root, name);
      const statRes = yield* Effect.tryPromise({
        try: () => NodeFSP.lstat(candidate),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (statRes) {
        framework = "astro";
        astroConfigPath ??= candidate;
      }
    }

    let outputRoot = root;
    if (framework === "astro") {
      if (astroConfigPath) {
        const configText = yield* Effect.tryPromise({
          try: () => NodeFSP.readFile(astroConfigPath, "utf8"),
          catch: () => refused("Could not read Astro config."),
        });
        if (/output\s*:\s*["'](?:server|hybrid)["']/u.test(configText)) {
          return yield* refused(
            "Astro server or hybrid output is not supported for static hosted sites.",
          );
        }
        if (/adapter|@astrojs\/react|integrations\s*:\s*\[[^\]]*react/isu.test(configText)) {
          return yield* refused(
            "Astro server adapters and React SSR integrations are not supported for static hosted sites.",
          );
        }
      }
      for (const forbidden of [
        NodePath.join(root, "src", "pages", "api"),
        NodePath.join(root, "src", "actions"),
      ]) {
        const existsForbidden = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(forbidden),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (existsForbidden) {
          return yield* refused(
            "Astro API routes and server actions are not supported for static hosted sites.",
          );
        }
      }
      const srcEntries = yield* Effect.tryPromise({
        try: () => NodeFSP.readdir(NodePath.join(root, "src"), { recursive: true }),
        catch: () => [] as string[],
      }).pipe(Effect.orElseSucceed(() => [] as string[]));
      if (
        srcEntries.some((entry) =>
          /(^|\/)(?:middleware|[^/]+\.server)\.[cm]?[jt]s$/u.test(String(entry)),
        )
      ) {
        return yield* refused(
          "Astro middleware and server-only files are not supported for static hosted sites.",
        );
      }
      const distPath = NodePath.join(root, "dist");
      const distStats = yield* Effect.tryPromise({
        try: () => NodeFSP.lstat(distPath),
        catch: () =>
          refused("Astro site must be built first (expected a static dist/ output directory)."),
      });
      if (distStats.isSymbolicLink() || !distStats.isDirectory()) {
        return yield* refused("Astro dist/ output must be a regular directory (not a symlink).");
      }
      const canonicalDist = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(distPath),
        catch: () => refused("Could not resolve Astro dist/ output directory."),
      });
      if (!isPathInside(root, canonicalDist)) {
        return yield* refused("Astro dist/ output escapes the project root.");
      }
      outputRoot = canonicalDist;
    }

    const collected: Array<{
      readonly path: string;
      readonly size: number;
      readonly mimeType: string;
      readonly bytes: Uint8Array;
    }> = [];
    let totalBytes = 0;

    const visit = Effect.fn("OpenBot.hostedSiteVisit")(function* (
      directory: string,
    ): Effect.fn.Return<void, OpenBotChannelError> {
      const canonicalDir = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(directory),
        catch: () => refused("Could not resolve site subdirectory."),
      });
      if (!isPathInside(outputRoot, canonicalDir)) {
        return yield* refused("Hosted site subdirectory escapes site root.");
      }
      const entries = yield* Effect.tryPromise({
        try: () => NodeFSP.readdir(directory, { withFileTypes: true }),
        catch: () => refused("Could not read hosted site directory."),
      });
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        const absolute = NodePath.join(directory, entry.name);
        const stats = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(absolute),
          catch: () => refused(`Could not inspect "${entry.name}".`),
        });
        if (stats.isSymbolicLink()) {
          return yield* refused(
            `Symbolic links are not allowed in hosted sites ("${entry.name}").`,
          );
        }
        if (stats.isDirectory()) {
          yield* visit(absolute);
          continue;
        }
        if (!stats.isFile()) {
          return yield* refused(`Unsupported file entry "${entry.name}" in hosted site.`);
        }
        if (collected.length >= HOSTED_SITE_UPLOAD_LIMITS.files) {
          return yield* refused(
            `Hosted site cannot exceed ${HOSTED_SITE_UPLOAD_LIMITS.files} files.`,
          );
        }
        const rel = NodePath.relative(outputRoot, absolute).split("\\").join("/");
        const checked = checkHostedSitePath(rel);
        if ("problem" in checked) {
          return yield* refused(`Hosted site path "${rel}" rejected (${checked.problem}).`);
        }
        const ext = NodePath.extname(rel).slice(1).toLowerCase();
        const mimeType = HOSTED_SITE_MIME_TYPES[ext]?.[0];
        if (!mimeType) {
          return yield* refused(`Unsupported hosted site file type for "${rel}".`);
        }
        const openFlags = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);
        yield* Effect.acquireUseRelease(
          Effect.tryPromise({
            try: () => NodeFSP.open(absolute, openFlags),
            catch: () => refused(`Could not open hosted site file "${rel}".`),
          }),
          (handle) =>
            Effect.gen(function* () {
              const openedStats = yield* Effect.tryPromise({
                try: () => handle.stat(),
                catch: () => refused(`Could not stat hosted site file "${rel}".`),
              });
              const canonicalFile = yield* Effect.tryPromise({
                try: () => NodeFSP.realpath(absolute),
                catch: () => refused(`Could not resolve hosted site file "${rel}".`),
              });
              if (
                !openedStats.isFile() ||
                !isPathInside(outputRoot, canonicalFile) ||
                canonicalFile !== absolute
              ) {
                return yield* refused(`Hosted site file "${rel}" escapes site root.`);
              }
              if (openedStats.size > HOSTED_SITE_UPLOAD_LIMITS.fileBytes) {
                return yield* refused(
                  `Hosted site file "${rel}" exceeds the ${HOSTED_SITE_UPLOAD_LIMITS.fileBytes} byte limit.`,
                );
              }
              totalBytes += openedStats.size;
              if (totalBytes > HOSTED_SITE_UPLOAD_LIMITS.totalBytes) {
                return yield* refused(
                  `Hosted site exceeds the ${HOSTED_SITE_UPLOAD_LIMITS.totalBytes} byte total size limit.`,
                );
              }
              const buffer = yield* Effect.tryPromise({
                try: () => handle.readFile(),
                catch: () => refused(`Could not read hosted site file "${rel}".`),
              });
              collected.push({
                path: checked.path,
                size: openedStats.size,
                mimeType,
                bytes: new Uint8Array(buffer),
              });
            }),
          (handle) =>
            Effect.tryPromise({
              try: () => handle.close(),
              catch: () => undefined,
            }).pipe(Effect.ignore),
        );
      }
    });

    yield* visit(outputRoot);
    if (!collected.some((file) => file.path === "index.html")) {
      return yield* refused("Hosted site must include an index.html file at the root.");
    }
    return { framework, files: collected };
  },
);

const isNativeNearAsset = (asset: string): boolean => {
  const normalized = asset.trim().toLowerCase();
  return (
    normalized === "nep141:wrap.near" ||
    normalized === "near" ||
    normalized === "native:near" ||
    normalized === "near:mainnet:native" ||
    normalized === "near:testnet:native"
  );
};

const yoctoToExactNear = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/u.test(trimmed)) return null;
  const yocto = BigInt(trimmed);
  const whole = yocto / YOCTO_DIVISOR;
  const fracRaw = (yocto % YOCTO_DIVISOR).toString().padStart(24, "0").replace(/0+$/u, "");
  return fracRaw ? `${whole.toString()}.${fracRaw}` : whole.toString();
};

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

const ViewerGrantRequestSchema = Schema.fromJsonString(
  Schema.Struct({
    grant: Schema.String,
  }),
);
const decodeViewerGrantRequest = Schema.decodeUnknownOption(ViewerGrantRequestSchema);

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

const StoredOrgHostKeyEntrySchema = Schema.Struct({
  orgId: Schema.NonEmptyString,
  publicKey: Schema.NonEmptyString,
  privateKey: Schema.NonEmptyString,
  fingerprint: Schema.NonEmptyString,
  createdAt: Schema.String,
  rotatedAt: Schema.NullOr(Schema.String),
  rotationCount: Schema.Int,
});
type StoredOrgHostKeyEntry = typeof StoredOrgHostKeyEntrySchema.Type;

const StoredOrgHostKeysFileSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    keys: Schema.Array(StoredOrgHostKeyEntrySchema),
  }),
);
const decodeStoredOrgHostKeys = Schema.decodeUnknownSync(StoredOrgHostKeysFileSchema);
const encodeStoredOrgHostKeys = Schema.encodeSync(StoredOrgHostKeysFileSchema);

const StoredOrgInviteEntrySchema = Schema.Struct({
  id: Schema.NonEmptyString,
  orgId: Schema.NonEmptyString,
  tokenHash: Schema.NonEmptyString,
  role: Schema.Literals(["owner", "admin", "member", "viewer"]),
  email: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  maxUses: Schema.NullOr(Schema.Int),
  useCount: Schema.Int,
  permanent: Schema.Boolean,
  usedAt: Schema.NullOr(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
});
type StoredOrgInviteEntry = typeof StoredOrgInviteEntrySchema.Type;

const StoredOrgMemberSessionEntrySchema = Schema.Struct({
  id: Schema.NonEmptyString,
  orgId: Schema.NonEmptyString,
  memberId: Schema.NonEmptyString,
  tokenHash: Schema.NonEmptyString,
  createdAt: Schema.String,
  expiresAt: Schema.String,
  lastSeenAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
});
type StoredOrgMemberSessionEntry = typeof StoredOrgMemberSessionEntrySchema.Type;

const StoredOrgSecurityFileSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    invites: Schema.Array(StoredOrgInviteEntrySchema),
    sessions: Schema.Array(StoredOrgMemberSessionEntrySchema),
  }),
);
const decodeStoredOrgSecurity = Schema.decodeUnknownSync(StoredOrgSecurityFileSchema);
const encodeStoredOrgSecurity = Schema.encodeSync(StoredOrgSecurityFileSchema);

const ORG_INVITE_DEFAULT_TTL_MS = 24 * 60 * 60 * 1_000;
const ORG_INVITE_MAX_TTL_MS = 365 * 24 * 60 * 60 * 1_000;
const ORG_PERMANENT_INVITE_TTL_MS = 100 * 365 * 24 * 60 * 60 * 1_000;
const ORG_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
const ORG_MAX_ACTIVE_INVITES = 50;
const ORG_MAX_PERMANENT_INVITES = 10;
const ORG_MAX_SESSIONS_PER_MEMBER = 20;

function orgHostKeyFingerprint(publicKeyPem: string): string {
  return NodeCrypto.createHash("sha256").update(publicKeyPem, "utf8").digest("hex");
}

function orgHostKeyHandoverStatement(
  handover: Pick<
    OpenBotOrgHostKeyHandover,
    "hostId" | "issuedAt" | "previousPublicKey" | "publicKey"
  >,
): string {
  return JSON.stringify([
    "openbot-host-key-handover-v1",
    handover.hostId,
    handover.issuedAt,
    handover.previousPublicKey,
    handover.publicKey,
  ]);
}

export function verifyOrgHostKeyHandover(handover: OpenBotOrgHostKeyHandover): boolean {
  try {
    const message = Buffer.from(orgHostKeyHandoverStatement(handover), "utf8");
    const prevSig = Buffer.from(handover.previousSignature, "base64url");
    const nextSig = Buffer.from(handover.signature, "base64url");
    const prevOk = NodeCrypto.verify(null, message, handover.previousPublicKey, prevSig);
    const nextOk = NodeCrypto.verify(null, message, handover.publicKey, nextSig);
    return prevOk && nextOk;
  } catch {
    return false;
  }
}

const hashOrgSecretToken = (token: string): string =>
  NodeCrypto.createHash("sha256").update(token, "utf8").digest("hex");

const safeOrgHashEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

const generateOrgEd25519KeyPair = (): {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly fingerprint: string;
} => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKey, privateKey, fingerprint: orgHostKeyFingerprint(publicKey) };
};

const writeSecretJsonFile0600 = Effect.fn("OpenBot.writeSecretJsonFile0600")(function* (
  targetPath: string,
  content: string,
) {
  const dir = NodePath.dirname(targetPath);
  const tmpPath = `${targetPath}.${NodeCrypto.randomUUID()}.tmp`;
  yield* Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
      await NodeFSP.chmod(tmpPath, 0o600);
      await NodeFSP.rename(tmpPath, targetPath);
      await NodeFSP.chmod(targetPath, 0o600);
    },
    catch: (error) =>
      refused(
        `Could not securely persist ${NodePath.basename(targetPath)}: ${error instanceof Error ? error.message : String(error)}`,
      ),
  }).pipe(
    Effect.tapError(() =>
      Effect.tryPromise({
        try: () => NodeFSP.rm(tmpPath, { force: true }),
        catch: () => undefined,
      }).pipe(Effect.ignore),
    ),
  );
});

function redactComputerActivityText(text: string): string {
  return redactSecrets(redactBackgroundCommand(text));
}

const COMPUTER_ACTIVITY_ACTION_PATTERN =
  /(?:computer|client[-_.]?computer|screenshot|capture|screen|remote[-_.]?desktop|mouse|keyboard|type|click|window|browser|cua)/iu;

export interface CollectComputerActivityInput {
  readonly computerUseSnapshot: OpenBotComputerUseSnapshot;
  readonly clientComputerSnapshot: OpenBotClientComputerSnapshot;
  readonly auditEntries: readonly OpenBotServerAuditEntry[];
  readonly bots: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly capturesDir?: string | null;
  readonly filter?: OpenBotComputerActivityInput;
  readonly nowMs?: number;
}

export const collectComputerActivityReport = Effect.fn("OpenBot.collectComputerActivityReport")(
  function* (input: CollectComputerActivityInput): Effect.fn.Return<OpenBotComputerActivityReport> {
    const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
    const generatedAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const limit = Math.max(1, Math.min(200, input.filter?.limit ?? 50));
    const filterAgentId = input.filter?.agentId?.trim() || null;

    const botNameById = new Map<string, string>([["code", "Code"]]);
    for (const bot of input.bots) {
      botNameById.set(bot.id, bot.name);
    }
    const resolveAgentName = (agentId: string): string =>
      redactComputerActivityText(botNameById.get(agentId) ?? agentId);

    const activeComputerUseSessions: OpenBotComputerActivitySession[] =
      input.computerUseSnapshot.activeAgentSessions
        .filter((session) => !filterAgentId || session.agentId === filterAgentId)
        .map((session) => ({
          agentId: session.agentId,
          agentName: resolveAgentName(session.agentId),
          lastCallAt: session.lastCallAt,
          lastCallAtIso: DateTime.formatIso(DateTime.makeUnsafe(session.lastCallAt)),
        }))
        .toSorted((left, right) => right.lastCallAt - left.lastCallAt);

    const clientComputerDevices: OpenBotComputerActivityClientDevice[] =
      input.clientComputerSnapshot.devices.map((device) => ({
        id: device.id,
        name: redactComputerActivityText(device.name),
        platform: device.platform,
        status: device.status,
        access: device.access,
        computerUse: device.computerUse,
        memberId: device.memberId,
        sessionId: device.sessionId,
        connectedAt: device.connectedAt,
        lastSeenAt: device.lastSeenAt,
        displayCount: device.displays?.length ?? 0,
      }));

    const clientComputerSessions: OpenBotComputerActivityClientSession[] =
      input.clientComputerSnapshot.sessions
        .filter((session) => !filterAgentId || session.agentId === filterAgentId)
        .map((session) => ({
          tapId: session.tapId,
          serverId: session.serverId,
          serverName: redactComputerActivityText(session.serverName),
          agentId: session.agentId,
          agentName: redactComputerActivityText(
            session.agentName || resolveAgentName(session.agentId),
          ),
          computerId: session.computerId,
          active: session.active,
          stopped: session.stopped,
          startedAt: session.startedAt,
        }))
        .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));

    const inferAuditAgentId = (entry: OpenBotServerAuditEntry): string | null => {
      if (botNameById.has(entry.target)) return entry.target;
      if (botNameById.has(entry.actor)) return entry.actor;
      const prefix = /^(?:agent|bot):([^\s/]+)/u.exec(entry.target);
      if (prefix?.[1]) return prefix[1];
      return null;
    };

    const recentActions: OpenBotComputerActivityActionEntry[] = [];
    const recentScreenshots: OpenBotComputerActivityScreenshotMeta[] = [];

    for (const entry of input.auditEntries) {
      if (
        !COMPUTER_ACTIVITY_ACTION_PATTERN.test(entry.action) &&
        !COMPUTER_ACTIVITY_ACTION_PATTERN.test(entry.target) &&
        !COMPUTER_ACTIVITY_ACTION_PATTERN.test(entry.summary)
      ) {
        continue;
      }
      const agentId = inferAuditAgentId(entry);
      if (filterAgentId && agentId !== filterAgentId) continue;
      const redactedEntry: OpenBotComputerActivityActionEntry = {
        id: entry.id,
        at: entry.at,
        actor: redactComputerActivityText(entry.actor),
        agentId,
        action: redactComputerActivityText(entry.action),
        target: redactComputerActivityText(entry.target),
        summary: redactComputerActivityText(entry.summary),
        outcome: entry.outcome,
      };
      recentActions.push(redactedEntry);
      if (/(?:screenshot|captureScreen|capture)/iu.test(entry.action)) {
        recentScreenshots.push({
          id: `audit:${entry.id}`,
          fileName: redactComputerActivityText(entry.target || "screenshot"),
          mimeType: "image/png",
          sizeBytes: 0,
          createdAt: entry.at,
          agentId,
          source: "audit",
        });
      }
    }

    if (input.capturesDir) {
      const dirEntries = yield* Effect.tryPromise({
        try: () => NodeFSP.readdir(input.capturesDir!),
        catch: () => [] as string[],
      }).pipe(Effect.orElseSucceed(() => [] as string[]));
      const captureFiles = yield* Effect.forEach(
        dirEntries.filter((name) => /\.(?:png|jpe?g|webp)$/iu.test(name)),
        (name) =>
          Effect.tryPromise({
            try: async (): Promise<OpenBotComputerActivityScreenshotMeta | null> => {
              const full = NodePath.join(input.capturesDir!, name);
              const stat = await NodeFSP.stat(full);
              if (!stat.isFile()) return null;
              const lower = name.toLowerCase();
              const mimeType = lower.endsWith(".png")
                ? "image/png"
                : lower.endsWith(".webp")
                  ? "image/webp"
                  : "image/jpeg";
              return {
                id: `file:${name}`,
                fileName: redactComputerActivityText(name),
                mimeType,
                sizeBytes: Math.max(0, Math.round(stat.size)),
                createdAt: stat.mtime.toISOString(),
                agentId: null,
                source: "capture-file",
              };
            },
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null)),
        { concurrency: 16 },
      );
      for (const meta of captureFiles) {
        if (meta && !filterAgentId) {
          recentScreenshots.push(meta);
        }
      }
    }

    const sortedActions = recentActions
      .toSorted((left, right) => right.at.localeCompare(left.at))
      .slice(0, limit);
    const sortedScreenshots = recentScreenshots
      .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit);

    const agentMap = new Map<
      string,
      {
        agentId: string;
        agentName: string;
        activeComputerUse: boolean;
        lastComputerUseAt: string | null;
        activeClientComputerSessions: number;
        totalClientComputerSessions: number;
        recentActionCount: number;
        recentScreenshotCount: number;
        lastActivityAt: string | null;
      }
    >();

    const touchAgent = (agentId: string, activityAt: string | null) => {
      let item = agentMap.get(agentId);
      if (!item) {
        item = {
          agentId,
          agentName: resolveAgentName(agentId),
          activeComputerUse: false,
          lastComputerUseAt: null,
          activeClientComputerSessions: 0,
          totalClientComputerSessions: 0,
          recentActionCount: 0,
          recentScreenshotCount: 0,
          lastActivityAt: null,
        };
        agentMap.set(agentId, item);
      }
      if (activityAt && (!item.lastActivityAt || activityAt > item.lastActivityAt)) {
        item.lastActivityAt = activityAt;
      }
      return item;
    };

    for (const bot of input.bots) {
      if (!filterAgentId || bot.id === filterAgentId) {
        touchAgent(bot.id, null);
      }
    }
    for (const session of activeComputerUseSessions) {
      const item = touchAgent(session.agentId, session.lastCallAtIso);
      item.activeComputerUse = true;
      if (!item.lastComputerUseAt || session.lastCallAtIso > item.lastComputerUseAt) {
        item.lastComputerUseAt = session.lastCallAtIso;
      }
    }
    for (const session of clientComputerSessions) {
      const item = touchAgent(session.agentId, session.startedAt);
      item.totalClientComputerSessions += 1;
      if (session.active && !session.stopped) {
        item.activeClientComputerSessions += 1;
      }
    }
    for (const entry of sortedActions) {
      if (!entry.agentId) continue;
      const item = touchAgent(entry.agentId, entry.at);
      item.recentActionCount += 1;
    }
    for (const shot of sortedScreenshots) {
      if (!shot.agentId) continue;
      const item = touchAgent(shot.agentId, shot.createdAt);
      item.recentScreenshotCount += 1;
    }

    const agentSummaries: OpenBotComputerActivityAgentSummary[] = [...agentMap.values()].toSorted(
      (left, right) =>
        Number(right.activeComputerUse) - Number(left.activeComputerUse) ||
        right.activeClientComputerSessions - left.activeClientComputerSessions ||
        right.recentActionCount - left.recentActionCount ||
        (right.lastActivityAt ?? "").localeCompare(left.lastActivityAt ?? "") ||
        left.agentName.localeCompare(right.agentName),
    );

    const activeAgents = agentSummaries.filter(
      (agent) => agent.activeComputerUse || agent.activeClientComputerSessions > 0,
    ).length;

    return {
      generatedAt,
      hostComputerUse: {
        enabled: input.computerUseSnapshot.enabled,
        platform: input.computerUseSnapshot.platform,
        supported: input.computerUseSnapshot.supported,
        status: input.computerUseSnapshot.status,
        emergencyStopped: input.computerUseSnapshot.emergencyStopped,
        keepAwake: input.computerUseSnapshot.keepAwake,
        targetApp:
          input.computerUseSnapshot.targetApp !== null
            ? redactComputerActivityText(input.computerUseSnapshot.targetApp)
            : null,
        idleSeconds: input.computerUseSnapshot.idleSeconds,
        lastClientActivity: input.computerUseSnapshot.lastClientActivity
          ? { ...input.computerUseSnapshot.lastClientActivity }
          : null,
      },
      activeComputerUseSessions,
      clientComputerDevices,
      clientComputerSessions,
      recentActions: sortedActions,
      recentScreenshots: sortedScreenshots,
      agentSummaries,
      totals: {
        activeComputerUseSessions: activeComputerUseSessions.length,
        connectedClientDevices: clientComputerDevices.filter((d) => d.status === "connected")
          .length,
        activeClientComputerSessions: clientComputerSessions.filter((s) => s.active && !s.stopped)
          .length,
        recentActions: sortedActions.length,
        recentScreenshots: sortedScreenshots.length,
        activeAgents,
      },
    };
  },
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isOpenBotChannelError = Schema.is(OpenBotChannelError);
const isSunshineApiError = Schema.is(SunshineApiError);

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
  readonly spaFallback?: boolean;
  readonly framework?: "vanilla" | "astro";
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

export interface CreateOrgInput extends OrgActorContext {
  readonly name: string;
  readonly slug?: string;
  readonly edition?: OpenBotOrgEdition;
  readonly seatLimit?: number;
  readonly ownerEmail?: string;
  readonly ownerName?: string;
  readonly quotas?: OpenBotOrgQuotas;
  readonly authToken?: string;
}

export interface OrgActorContext {
  readonly actorRole?: OpenBotOrgRole;
  readonly actorMemberId?: string;
}

export interface UpdateOrgInput extends OrgActorContext {
  readonly id: string;
  readonly name?: string;
  readonly edition?: OpenBotOrgEdition;
  readonly seatLimit?: number;
  readonly quotas?: OpenBotOrgQuotas;
  readonly authToken?: string;
}

export interface AddOrgMemberInput extends OrgActorContext {
  readonly orgId: string;
  readonly email: string;
  readonly displayName?: string;
  readonly role?: OpenBotOrgRole;
  readonly authToken?: string;
}

export interface RotateOrgHostKeyInput extends OrgActorContext {
  readonly orgId: string;
}

export interface CreateOrgInviteInput extends OrgActorContext {
  readonly orgId: string;
  readonly role?: OpenBotOrgRole;
  readonly email?: string | null;
  readonly expiresInMs?: number;
  readonly maxUses?: number | null;
  readonly permanent?: boolean;
}

export interface RevokeOrgInviteInput extends OrgActorContext {
  readonly orgId: string;
  readonly inviteId: string;
}

export interface RedeemOrgInviteInput {
  readonly orgId?: string;
  readonly token: string;
  readonly email: string;
  readonly displayName?: string;
}

export interface ListOrgMemberSessionsInput extends OrgActorContext {
  readonly orgId: string;
  readonly memberId?: string;
}

export interface RevokeOrgMemberSessionInput extends OrgActorContext {
  readonly orgId: string;
  readonly sessionId: string;
}

export interface ReadSiteFileAccessOptions {
  readonly authenticated?: boolean;
  readonly orgMember?: boolean;
  readonly memberEmail?: string;
  readonly memberId?: string;
  readonly orgId?: string;
}

export interface ReadSiteFileResult {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly path: string;
  readonly size: number;
  readonly isFallback?: boolean;
  readonly httpStatus?: 200 | 404;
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
        sensitive: isSensitivePluginEnvVar(name),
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
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !slug || !name) return null;
  return {
    id,
    slug,
    name,
    description: typeof raw.description === "string" ? raw.description : "",
    category: typeof raw.category === "string" ? raw.category.trim() : "",
    version: typeof raw.version === "string" ? raw.version.trim() : "",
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
  if (raw.edition !== "personal" && raw.edition !== "team" && raw.edition !== "enterprise") {
    return null;
  }
  const edition: OpenBotOrgEdition = raw.edition;
  if (
    raw.role !== "owner" &&
    raw.role !== "admin" &&
    raw.role !== "member" &&
    raw.role !== "viewer"
  ) {
    return null;
  }
  const role: OpenBotOrgRole = raw.role;
  const rawMembers = Array.isArray(raw.members) ? raw.members : [];
  const members: OpenBotOrgMember[] = [];
  for (const entry of rawMembers) {
    if (!isRecord(entry)) continue;
    if (typeof entry.id !== "string" || typeof entry.email !== "string") continue;
    if (
      entry.role !== "owner" &&
      entry.role !== "admin" &&
      entry.role !== "member" &&
      entry.role !== "viewer"
    ) {
      continue;
    }
    const memberRole: OpenBotOrgRole = entry.role;
    members.push({
      id: entry.id,
      email: entry.email,
      displayName: typeof entry.displayName === "string" ? entry.displayName : "",
      role: memberRole,
      joinedAt: typeof entry.joinedAt === "string" ? entry.joinedAt : "",
      ...(typeof entry.disabled === "boolean" ? { disabled: entry.disabled } : {}),
    });
  }
  if (typeof raw.seatLimit !== "number" || !Number.isInteger(raw.seatLimit) || raw.seatLimit < 1) {
    return null;
  }
  const seatLimit = raw.seatLimit;
  const rawQuotas = isRecord(raw.quotas) ? raw.quotas : null;
  if (
    !rawQuotas ||
    typeof rawQuotas.maxBots !== "number" ||
    !Number.isInteger(rawQuotas.maxBots) ||
    typeof rawQuotas.maxHostedSites !== "number" ||
    !Number.isInteger(rawQuotas.maxHostedSites) ||
    typeof rawQuotas.maxBackgroundProcesses !== "number" ||
    !Number.isInteger(rawQuotas.maxBackgroundProcesses) ||
    typeof rawQuotas.maxStorageMb !== "number" ||
    !Number.isInteger(rawQuotas.maxStorageMb)
  ) {
    return null;
  }
  const quotas: OpenBotOrgQuotas = {
    maxBots: rawQuotas.maxBots,
    maxHostedSites: rawQuotas.maxHostedSites,
    maxBackgroundProcesses: rawQuotas.maxBackgroundProcesses,
    maxStorageMb: rawQuotas.maxStorageMb,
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

export interface BotExtensionsOptions {
  readonly remoteDesktopRuntimeState?: () => {
    readonly authHeader: string;
    readonly baseUrl: string;
    readonly hostId: number;
    readonly hostIds: number[];
    readonly desktopAppId: number;
    readonly displays: VendorRemoteDesktopDisplay[];
    readonly selectedDisplayId: string | null;
  } | null;
  readonly remoteDesktopDisplays?: () => VendorRemoteDesktopDisplay[];
  readonly writeClipboard?: (text: string) => void;
  readonly screenLocked?: () => boolean;
  readonly wakeScreen?: () => void;
  readonly sessionDisconnected?: () => boolean;
  readonly listAgents?: () => readonly BackgroundProcessAgentRef[];
  readonly requireHostedSiteApproval?: boolean;
  readonly hostedSiteApprover?: (req: {
    readonly id: string;
    readonly action: "publish" | "replace" | "delete";
    readonly slug: string;
    readonly title: string;
    readonly botId: string | null;
  }) => Promise<boolean> | boolean;
}

export const makeBotExtensions = Effect.fn("OpenBot.extensions")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotExtensionsOptions,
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
  const clock = yield* Clock.Clock;
  const runForkService = Effect.runForkWith(yield* Effect.context<never>());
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
  const orgHostKeysFile = path.join(extensionsDir, "org-host-keys.json");
  const orgSecurityFile = path.join(extensionsDir, "org-security.json");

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
  let lastNearRefreshAt = 0;
  const nearWalletStore = new NearWalletStore(nearWalletStoreFile, routineCipher(nearCipherKey));
  const nearOwnerSigning = new NearOwnerSigning({
    pageOrigin: nearPasskeyPageOrigin(relayUrl ?? NEAR_PASSKEY_WALLET_ORIGIN),
    openExternal: async (url) => {
      lastOpenedNearSigningUrl = url;
      changed();
    },
    loopback: env.OPENBOT_NEAR_LOOPBACK !== "0",
  });
  const hostIdFromEnv = () => env.T3CODE_HOST_ID?.trim() || null;
  const hostTokenFromEnv = () => env.T3CODE_HOST_TOKEN?.trim() || null;
  const nearIntentsGateway = createNearIntentsGateway({
    auth: {
      hasSession: () => Boolean(relayUrl && resolveAuthToken()),
      hostSiteCredential: (hostId) => {
        const expected = hostIdFromEnv();
        const machineToken = hostTokenFromEnv();
        return expected && expected === hostId && machineToken
          ? { hostId: expected, machineToken }
          : null;
      },
      relayFetch: (caller, routePath, init) =>
        Effect.tryPromise({
          try: async () => {
            if (!relayUrl) throw new Error("Relay URL is not configured.");
            const headers = new Headers(init?.headers);
            if (caller.kind === "server") {
              const machineToken = hostTokenFromEnv();
              if (machineToken) {
                headers.set("OpenBot-Host-Id", caller.hostId);
                headers.set("OpenBot-Host-Token", machineToken);
              }
            } else {
              const token = resolveAuthToken();
              if (token && !headers.has("authorization")) {
                headers.set("authorization", `Bearer ${token}`);
              }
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
    hostId: hostIdFromEnv,
    serverWallet: Boolean(hostIdFromEnv() && hostTokenFromEnv()),
  });
  const nearWalletService = new NearWalletService({
    store: nearWalletStore,
    signing: nearOwnerSigning,
    gateway: nearIntentsGateway,
  });
  const relayedNearSignatures = new RelayedNearSignatures({
    request: (serverId, routePath, decode, init) =>
      Effect.tryPromise({
        try: async () => {
          if (!relayUrl) throw new Error("Relay URL is not configured.");
          const token = resolveAuthToken();
          const headers: Record<string, string> = { "content-type": "application/json" };
          if (token) headers.authorization = `Bearer ${token}`;
          const target = `${relayUrl}/v1/servers/${encodeURIComponent(serverId)}${routePath}`;
          const response = await fetch(target, {
            method: init?.method ?? "POST",
            headers,
            ...(init?.body !== undefined ? { body: encodeJsonUnknown(init.body) } : {}),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!response.ok) {
            throw new Error(`Relayed NEAR signature HTTP ${response.status}.`);
          }
          const text = await response.text();
          return decode(text ? parseJsonUnknown(text) : {});
        },
        catch: (cause) => new RemoteWorkflowError({ cause }),
      }),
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
        const parsedIndex = yield* Effect.try({
          try: () => parseJsonUnknown(raw),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (isRecord(parsedIndex) && Array.isArray(parsedIndex.plugins)) {
          const decodedCatalog = yield* Effect.try({
            try: () => decodePluginCatalog(parsedIndex),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (decodedCatalog) {
            const bundledSlugs = new Set(bundledCatalogServers.map((server) => server.slug));
            const hostCatalog = pluginsForHost(decodedCatalog.plugins, bundledSlugs, true);
            for (const item of hostCatalog) {
              bundledCatalogEntries.push(catalogPluginToOpenBotCatalogPlugin(item));
            }
          } else {
            // Index format: { schemaVersion: 1, catalogVersion: "v1", plugins: [{ slug, version, featured, detailSha256 }] }
            const loadedDetails = yield* Effect.forEach(
              parsedIndex.plugins,
              (indexEntry) =>
                Effect.gen(function* () {
                  if (
                    !isRecord(indexEntry) ||
                    typeof indexEntry.slug !== "string" ||
                    typeof indexEntry.version !== "string"
                  ) {
                    return null;
                  }
                  const slug = indexEntry.slug.trim();
                  const version = indexEntry.version.trim();
                  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(slug) || !/^[\w.-]+$/u.test(version)) {
                    return null;
                  }
                  const detailPath = path.join(vendorPluginCatalogDir, slug, `${version}.json`);
                  const detailRaw = yield* fs
                    .readFileString(detailPath)
                    .pipe(Effect.orElseSucceed(() => ""));
                  if (!detailRaw) return null;
                  const detail = yield* Effect.try({
                    try: () => parseJsonUnknown(detailRaw),
                    catch: () => null,
                  }).pipe(Effect.orElseSucceed(() => null));
                  if (!isRecord(detail) || typeof detail.name !== "string" || !detail.name.trim()) {
                    return null;
                  }
                  const entry: OpenBotCatalogPlugin = {
                    id: `catalog-${slug}`,
                    slug,
                    name: detail.name.trim(),
                    description: typeof detail.description === "string" ? detail.description : "",
                    category:
                      typeof detail.category === "string" && detail.category.trim()
                        ? detail.category.trim()
                        : "general",
                    version:
                      typeof detail.version === "string" && detail.version.trim()
                        ? detail.version.trim()
                        : version,
                    enabled: false,
                    installed: false,
                    installedAt: null,
                    source: "relay",
                    manifestJson: encodeJsonUnknown({
                      slug,
                      version:
                        typeof detail.version === "string" && detail.version.trim()
                          ? detail.version.trim()
                          : version,
                      tagline: typeof detail.tagline === "string" ? detail.tagline : "",
                      creatorName: typeof detail.creatorName === "string" ? detail.creatorName : "",
                      apps: Array.isArray(detail.apps) ? detail.apps : [],
                      prompts: Array.isArray(detail.prompts) ? detail.prompts : [],
                      featured: indexEntry.featured === true,
                    }),
                    orgId: null,
                  };
                  return entry;
                }),
              { concurrency: 16 },
            );
            for (const entry of loadedDetails) {
              if (entry) bundledCatalogEntries.push(entry);
            }
          }
        }
      }
    }
  }
  const pendingPluginListings: string[] = [];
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
  // Dedicated Sunshine password secret in ServerSecretStore (never reuse NEAR cipher key).
  const existingSunshinePassword = yield* secrets
    .get(REMOTE_DESKTOP_SUNSHINE_PASSWORD_SECRET)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  let sunshinePasswordBytes: Uint8Array;
  if (Option.isSome(existingSunshinePassword) && existingSunshinePassword.value.byteLength >= 16) {
    sunshinePasswordBytes = existingSunshinePassword.value;
  } else {
    sunshinePasswordBytes = Option.isSome(randomOpt)
      ? yield* randomOpt.value.randomBytes(32)
      : crypto.getRandomValues(new Uint8Array(32));
    yield* secrets
      .set(REMOTE_DESKTOP_SUNSHINE_PASSWORD_SECRET, sunshinePasswordBytes)
      .pipe(Effect.ignore);
  }
  const sunshineCredentials = {
    username: "openbot",
    password: Hex.encode(sunshinePasswordBytes),
  };

  let sunshineBinaryPath = yield* detectSunshineBinary();
  let resolvedRemoteRuntime: RemoteDesktopRuntimePaths | null =
    yield* resolveBundledRemoteDesktopRuntime();
  let minimumMacosVersion: string | null = null;
  let minimumMacosOk = true;
  if (resolvedRemoteRuntime && runtimePlatform === "darwin") {
    const minInfo = yield* readRuntimeMinimumMacosVersion(resolvedRemoteRuntime);
    minimumMacosVersion = minInfo.minimum;
    const macosVersion = yield* resolveMacosVersionAsync("darwin", env);
    if (minInfo.minimum && macosVersion) {
      minimumMacosOk = !isMacosOlderThan(macosVersion, minInfo.minimum);
    }
  }
  const needsX11Session = runtimePlatform === "linux" && !isLinuxX11Session(env);
  let screenRecordingDenied = false;

  const DISPLAY_PROBE_CACHE_TTL_MS = 15_000;
  let cachedDisplayProbe: {
    readonly atMs: number;
    readonly displays: VendorRemoteDesktopDisplay[];
  } | null = null;

  const parseMacosDisplaysJson = (raw: string): VendorRemoteDesktopDisplay[] => {
    try {
      const parsed = parseJsonUnknown(raw);
      if (!isRecord(parsed) || !Array.isArray(parsed.SPDisplaysDataType)) return [];
      const found: VendorRemoteDesktopDisplay[] = [];
      let idx = 0;
      for (const gpu of parsed.SPDisplaysDataType) {
        if (!isRecord(gpu) || !Array.isArray(gpu.spdisplays_ndrvs)) continue;
        for (const ndrv of gpu.spdisplays_ndrvs) {
          if (!isRecord(ndrv)) continue;
          idx += 1;
          const label =
            typeof ndrv._name === "string" && ndrv._name.trim()
              ? ndrv._name.trim()
              : `Display ${idx}`;
          const resRaw =
            typeof ndrv._spdisplays_pixels === "string"
              ? ndrv._spdisplays_pixels
              : typeof ndrv._spdisplays_resolution === "string"
                ? ndrv._spdisplays_resolution
                : "";
          const resMatch = /(\d+)\s*x\s*(\d+)/u.exec(resRaw);
          const width = resMatch ? Number.parseInt(resMatch[1]!, 10) : 1920;
          const height = resMatch ? Number.parseInt(resMatch[2]!, 10) : 1080;
          const displayId =
            typeof ndrv._spdisplays_displayID === "string" && ndrv._spdisplays_displayID.trim()
              ? ndrv._spdisplays_displayID.trim()
              : idx === 1
                ? "display-primary"
                : `display-${idx}`;
          const primary = ndrv.spdisplays_main === "spdisplays_yes" || idx === 1;
          found.push({ id: displayId, label, width, height, primary });
        }
      }
      return found;
    } catch {
      return [];
    }
  };

  const enumerateDisplaysAsync = Effect.fn("OpenBot.enumerateDisplays")(
    function* (): Effect.fn.Return<VendorRemoteDesktopDisplay[]> {
      if (runtimePlatform === "darwin" && env.OPENBOT_SKIP_DISPLAY_PROBE !== "1") {
        const now = yield* Clock.currentTimeMillis;
        if (cachedDisplayProbe && now - cachedDisplayProbe.atMs < DISPLAY_PROBE_CACHE_TTL_MS) {
          return cachedDisplayProbe.displays.map((d) => ({ ...d }));
        }
        const raw = yield* execFileTextAsync(
          "system_profiler",
          ["SPDisplaysDataType", "-json"],
          2_000,
        );
        if (raw !== null) {
          const found = parseMacosDisplaysJson(raw);
          if (found.length > 0) {
            cachedDisplayProbe = { atMs: now, displays: found };
            return found.map((d) => ({ ...d }));
          }
        }
      }
      return [
        {
          id: "display-primary",
          label: "Primary Display",
          width: 1920,
          height: 1080,
          primary: true,
        },
      ];
    },
  );

  let remoteDesktopDisplays: VendorRemoteDesktopDisplay[] =
    options?.remoteDesktopDisplays?.() ?? (yield* enumerateDisplaysAsync());
  let selectedRemoteDisplayId: string | null =
    remoteDesktopDisplays.find((d) => d.primary)?.id ?? remoteDesktopDisplays[0]?.id ?? null;
  let displaySwitching = false;
  let activeTestSessionId: string | null = null;
  let sunshineMoonlightRuntime: SunshineMoonlightRuntime | null = null;
  const effectiveRdRuntimeState = () =>
    sunshineMoonlightRuntime?.state ?? options?.remoteDesktopRuntimeState?.() ?? null;
  const effectiveClipboardWrite = (text: string): void => {
    if (options?.writeClipboard) {
      options.writeClipboard(text);
    } else {
      writeHostClipboard(text, runtimePlatform, env);
    }
  };
  let remoteDesktopProxyServer: NodeHttp.Server | null = null;
  let remoteDesktopProxyPort: number | null = null;
  let remoteDesktopProxyBindHost: string | null = null;
  let screenGatewayEndpointUrl: string | null = null;
  let remoteDesktopRunning = false;
  let remoteDesktopLastError: string | null = null;
  let remoteDesktopScope: Scope.Closeable | null = null;
  let pendingCreatePublicHttpBaseUrl: string | undefined;
  let boundRdOriginResolver: (() => string | null) | null = null;

  interface ManagedRdSession {
    readonly id: string;
    readonly serverId: string;
    readonly streamerSlot: number;
    readonly viewerGrant: string;
    readonly viewerGrantHash: Buffer;
    readonly grantExpiresAtMs: number;
    snapshot: VendorRemoteDesktopSession;
    viewerGrantUsed: boolean;
    viewerCookieHash: Buffer | null;
    grantExpirationFiber: Fiber.Fiber<void, never> | null;
    viewerAbsenceFiber: Fiber.Fiber<void, never> | null;
    activeRelayStreams: number;
    readonly clientSockets: Set<NodeNet.Socket>;
    readonly upstreamSockets: Set<NodeNet.Socket>;
  }

  const managedRdSessions = new Map<string, ManagedRdSession>();

  const cancelSessionTimers = (managed: ManagedRdSession): void => {
    if (managed.grantExpirationFiber !== null) {
      runForkService(Fiber.interrupt(managed.grantExpirationFiber));
      managed.grantExpirationFiber = null;
    }
    if (managed.viewerAbsenceFiber !== null) {
      runForkService(Fiber.interrupt(managed.viewerAbsenceFiber));
      managed.viewerAbsenceFiber = null;
    }
  };

  const closeSessionSockets = (managed: ManagedRdSession, code: number, reason: string): void => {
    for (const socket of managed.clientSockets) {
      sendWsCloseFrame(socket, code, reason);
    }
    managed.clientSockets.clear();
    for (const socket of managed.upstreamSockets) {
      socket.destroy();
    }
    managed.upstreamSockets.clear();
  };

  const isViewerAuthorizedCookie = (
    cookieHeader: string | undefined,
    managed: ManagedRdSession,
  ): boolean => {
    const cookie = parseViewerCookie(cookieHeader, REMOTE_DESKTOP_VIEWER_COOKIE);
    return Boolean(
      cookie &&
      managed.viewerCookieHash &&
      safeDigestEqual(secretSha256(cookie), managed.viewerCookieHash),
    );
  };

  const isViewerAuthorized = (req: NodeHttp.IncomingMessage, managed: ManagedRdSession): boolean =>
    isViewerAuthorizedCookie(req.headers.cookie, managed);

  const scheduleManagedViewerAbsence = (managed: ManagedRdSession): void => {
    if (managed.viewerAbsenceFiber !== null) {
      runForkService(Fiber.interrupt(managed.viewerAbsenceFiber));
    }
    managed.viewerAbsenceFiber = runForkService(
      Effect.sleep(REMOTE_DESKTOP_VIEWER_RECONNECT_GRACE_MS).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            managedRdSessions.get(managed.id) === managed &&
            managed.clientSockets.size === 0 &&
            managed.activeRelayStreams === 0
              ? remoteDesktopManager
                  .disconnect(managed.id)
                  .pipe(Effect.andThen(teardownManagedRdSession(managed.id, "session_expired")))
              : Effect.void,
          ),
        ),
        Effect.ignore,
      ),
    );
  };

  const handleRemoteDesktopHttpRequest = Effect.fn("OpenBot.extensionsRdHttpProxy")(function* (
    input: RemoteDesktopHttpProxyRequest,
  ): Effect.fn.Return<RemoteDesktopHttpProxyResponse> {
    const plain = (status: number, text: string): RemoteDesktopHttpProxyResponse => ({
      status,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
      body: new TextEncoder().encode(text),
    });

    const managed = managedRdSessions.get(input.sessionId);
    if (!managed) {
      return plain(404, "Remote session not found.");
    }
    const method = input.method.toUpperCase();
    const pathPrefix = (input.pathPrefix ?? OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX).replace(
      /\/+$/u,
      "",
    );
    const sessionPath = `${pathPrefix}/${input.sessionId}`;
    const runtimeState = effectiveRdRuntimeState();

    if (input.route === "viewer" && method === "GET") {
      if (!runtimeState) {
        return plain(503, "Moonlight runtime is unavailable.");
      }
      const hostId = runtimeState.hostIds[managed.streamerSlot - 1] ?? runtimeState.hostId;
      const target = `${sessionPath}/moonlight/stream.html?hostId=${encodeURIComponent(String(hostId))}&appId=${encodeURIComponent(String(runtimeState.desktopAppId))}`;
      const html = `<!doctype html><meta charset="utf-8"><title>OpenBot Moonlight Remote</title><meta name="color-scheme" content="dark"><style>html,body{margin:0;width:100%;height:100%;background:#090b0c;color:#fff;font:14px system-ui}main{display:grid;place-items:center;height:100%}</style><main>Connecting…</main><script type="module">const grant=new URL(location.href).hash.slice(1);history.replaceState(null,"",location.pathname);const response=await fetch(${encodeJsonUnknown(`${sessionPath}/authorize`)},{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({grant})});if(!response.ok){document.querySelector("main").textContent="Remote access expired";const refused=()=>parent.postMessage(${encodeJsonUnknown({ source: "openbot-moonlight", type: "viewer-state", sessionId: input.sessionId, state: "error" })},"*");document.readyState==="complete"?refused():addEventListener("load",refused);throw new Error("grant rejected")}location.replace(${encodeJsonUnknown(target)});</script>`;
      return {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'",
          "cache-control": "no-store",
        },
        body: new TextEncoder().encode(html),
      };
    }

    if (input.route === "authorize" && method === "POST") {
      const rawBody = input.body ?? new Uint8Array();
      if (rawBody.byteLength > 4096) {
        return plain(413, "Viewer authorization is too large.");
      }
      const decoded = decodeViewerGrantRequest(Buffer.from(rawBody).toString("utf8"));
      const grant = Option.isSome(decoded) ? decoded.value.grant : "";
      if (
        managed.viewerGrantUsed ||
        clock.currentTimeMillisUnsafe() >= managed.grantExpiresAtMs ||
        !grant ||
        !safeDigestEqual(secretSha256(grant), managed.viewerGrantHash)
      ) {
        return plain(401, "Remote viewer grant is invalid.");
      }
      const cookie = NodeCrypto.randomBytes(32).toString("base64url");
      managed.viewerGrantUsed = true;
      if (managed.grantExpirationFiber !== null) {
        runForkService(Fiber.interrupt(managed.grantExpirationFiber));
        managed.grantExpirationFiber = null;
      }
      managed.viewerCookieHash = secretSha256(cookie);
      scheduleManagedViewerAbsence(managed);
      const forwardedProto = input.headers["x-forwarded-proto"]
        ?.split(",")[0]
        ?.trim()
        .toLowerCase();
      const cookiePolicy =
        forwardedProto === "https" ? "; Secure; SameSite=None" : "; SameSite=Strict";
      return {
        status: 204,
        headers: {
          "set-cookie": `${REMOTE_DESKTOP_VIEWER_COOKIE}=${cookie}; HttpOnly${cookiePolicy}; Path=${sessionPath}/; Max-Age=86400`,
          "cache-control": "no-store",
        },
        body: new Uint8Array(),
      };
    }

    if (!isViewerAuthorizedCookie(input.headers["cookie"], managed)) {
      return plain(401, "Remote viewer is not authorized.");
    }
    if (
      managed.clientSockets.size === 0 &&
      managed.activeRelayStreams === 0 &&
      managed.viewerAbsenceFiber !== null
    ) {
      scheduleManagedViewerAbsence(managed);
    }

    if (input.route === "viewer-state" && method === "POST") {
      const rawBody = input.body ?? new Uint8Array();
      if (rawBody.byteLength <= MOONLIGHT_PROXY_MAX_BODY_BYTES && rawBody.byteLength > 0) {
        const decoded = decodeViewerStateUpdate(Buffer.from(rawBody).toString("utf8"));
        if (Option.isSome(decoded)) {
          if (decoded.value.state === "connected") {
            if (remoteDesktopLastError !== null) {
              remoteDesktopLastError = null;
              changed();
            }
          } else if (decoded.value.state === "error") {
            if (decoded.value.noPicture === true && managedRdSessions.size === 1) {
              const runtime = sunshineMoonlightRuntime;
              if (runtime) {
                runForkService(runtime.noPictureReceived().pipe(Effect.ignore));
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
      return { status: 204, headers: { "cache-control": "no-store" }, body: new Uint8Array() };
    }

    if (!input.route.startsWith("moonlight")) {
      return plain(404, "Remote route not found.");
    }

    const upstreamPath = input.route.slice("moonlight".length) || "/";
    if (upstreamPath === "/config.js") {
      return {
        status: 200,
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        },
        body: new TextEncoder().encode(
          `export default ${encodeJsonUnknown({
            path_prefix: `${sessionPath}/moonlight`,
            ice_servers: resolveRemoteDesktopIceServers(env),
          })}`,
        ),
      };
    }

    if (upstreamPath === "/openbot-paste.js") {
      return {
        status: 200,
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        },
        body: new TextEncoder().encode(
          remoteDesktopStreamWatchScript(
            managed.serverId,
            managedRdSessions.size === 1 &&
              sunshineMoonlightRuntime?.canSwitchToSoftwareEncoder() === true,
          ) +
            remoteDesktopKeyboardScript() +
            remoteDesktopPasteScript(runtimePlatform),
        ),
      };
    }

    if (
      (upstreamPath === "/openbot-paste" || upstreamPath === "/openbot-clipboard") &&
      method === "POST"
    ) {
      const fetchSite = input.headers["sec-fetch-site"];
      if (fetchSite !== undefined && fetchSite !== "same-origin") {
        return plain(403, "Paste is not allowed.");
      }
      const rawBody = input.body ?? new Uint8Array();
      if (rawBody.byteLength > MAX_CLIPBOARD_BYTES) {
        return plain(413, "Pasted text is too large.");
      }
      const raw = Buffer.from(rawBody).toString("utf8");
      if (raw.length > 0) {
        let text = raw;
        if (upstreamPath === "/openbot-paste") {
          const parsed = yield* Effect.try({
            try: () => parseJsonUnknown(raw) as { text?: unknown },
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (typeof parsed?.text === "string") text = parsed.text;
        }
        if (text.length > 0) {
          effectiveClipboardWrite(text);
        }
      }
      return { status: 204, headers: { "cache-control": "no-store" }, body: new Uint8Array() };
    }

    if (!runtimeState) {
      return plain(503, "Moonlight runtime is unavailable.");
    }
    if (!allowedMoonlightProxyPath(upstreamPath)) {
      return plain(404, "Moonlight route is not exposed.");
    }

    const slotUser = `openbot-remote-slot-${managed.streamerSlot}`;
    const target = new URL(`${upstreamPath}${input.search}`, runtimeState.baseUrl);
    const injectViewerScript = upstreamPath === "/stream.html" && method === "GET";
    const upstream = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(target, {
          method,
          headers: {
            accept: input.headers["accept"] ?? "*/*",
            ...(input.body && input.body.byteLength > 0
              ? {
                  "content-type": input.headers["content-type"] ?? "application/octet-stream",
                }
              : {}),
            [runtimeState.authHeader]: slotUser,
          },
          ...(input.body && method !== "GET" && method !== "HEAD"
            ? { body: Buffer.from(input.body) }
            : {}),
          redirect: "manual",
          signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!upstream) {
      return plain(502, "Moonlight runtime request failed.");
    }
    const headers: Record<string, string> = {};
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "set-cookie" || lower === "transfer-encoding") return;
      headers[lower] = value;
    });
    const rawBytes = new Uint8Array(
      yield* Effect.tryPromise({
        try: () => upstream.arrayBuffer(),
        catch: () => new ArrayBuffer(0),
      }).pipe(Effect.orElseSucceed(() => new ArrayBuffer(0))),
    );
    if (injectViewerScript && upstream.status === 200 && !headers["content-encoding"]) {
      const html = Buffer.from(rawBytes)
        .toString("utf8")
        .replace("<head>", '<head><script type="module" src="openbot-paste.js"></script>');
      const page = new TextEncoder().encode(html);
      headers["content-length"] = String(page.byteLength);
      return { status: 200, headers, body: page };
    }
    headers["content-length"] = String(rawBytes.byteLength);
    return { status: upstream.status, headers, body: rawBytes };
  });

  const resolveRemoteDesktopStreamUpgrade = (input: {
    readonly sessionId: string;
    readonly search: string;
    readonly cookieHeader: string | undefined;
  }): RemoteDesktopStreamUpgradeTarget | null => {
    const managed = managedRdSessions.get(input.sessionId);
    const runtimeState = effectiveRdRuntimeState();
    if (!managed || !isViewerAuthorizedCookie(input.cookieHeader, managed) || !runtimeState) {
      return null;
    }
    const slotUser = `openbot-remote-slot-${managed.streamerSlot}`;
    const target = new URL(`/api/host/stream${input.search}`, runtimeState.baseUrl);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    return {
      targetWsUrl: target.toString(),
      authHeader: runtimeState.authHeader,
      slotUser,
      onOpen: () => {
        managed.activeRelayStreams += 1;
        if (managed.viewerAbsenceFiber !== null) {
          runForkService(Fiber.interrupt(managed.viewerAbsenceFiber));
          managed.viewerAbsenceFiber = null;
        }
      },
      onClose: () => {
        managed.activeRelayStreams = Math.max(0, managed.activeRelayStreams - 1);
        if (
          managedRdSessions.get(managed.id) === managed &&
          managed.clientSockets.size === 0 &&
          managed.activeRelayStreams === 0
        ) {
          scheduleManagedViewerAbsence(managed);
        }
      },
    };
  };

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

  const teardownManagedRdSession = Effect.fn("OpenBot.extensionsTeardownRdSession")(function* (
    sessionId: string,
    reason: "session_revoked" | "session_expired" | "connection_failed" = "session_revoked",
  ) {
    const managed = managedRdSessions.get(sessionId);
    if (!managed) return;
    managedRdSessions.delete(sessionId);
    cancelSessionTimers(managed);
    closeSessionSockets(managed, 4403, reason);
    if (activeTestSessionId === sessionId) {
      if (sunshineMoonlightRuntime) {
        yield* sunshineMoonlightRuntime.test("stop").pipe(Effect.ignore);
      }
      activeTestSessionId = null;
    }
    if (managedRdSessions.size === 0 && sunshineMoonlightRuntime?.state) {
      yield* sunshineMoonlightRuntime.stop().pipe(Effect.ignore);
      remoteDesktopRunning = false;
    }
  });

  const ensureRemoteDesktopProxy = Effect.fn("OpenBot.extensionsEnsureRdProxy")(function* () {
    if (remoteDesktopProxyServer && remoteDesktopProxyPort !== null) {
      return remoteDesktopProxyPort;
    }
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    const scheduleViewerAbsence = (managed: ManagedRdSession) => {
      if (managed.viewerAbsenceFiber !== null) {
        runFork(Fiber.interrupt(managed.viewerAbsenceFiber));
      }
      managed.viewerAbsenceFiber = runFork(
        Effect.sleep(REMOTE_DESKTOP_VIEWER_RECONNECT_GRACE_MS).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              managedRdSessions.get(managed.id) === managed && managed.clientSockets.size === 0
                ? remoteDesktopManager
                    .disconnect(managed.id)
                    .pipe(Effect.andThen(teardownManagedRdSession(managed.id, "session_expired")))
                : Effect.void,
            ),
          ),
          Effect.ignore,
        ),
      );
    };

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
      const match =
        /^\/sessions\/([A-Za-z0-9-]+)\/(viewer|authorize|viewer-state|moonlight(?:\/.*)?)$/u.exec(
          parsedUrl.pathname,
        );
      const sessionId = match?.[1];
      const route = match?.[2];
      const managed = sessionId ? managedRdSessions.get(sessionId) : undefined;
      if (!managed || !sessionId || !route) {
        sendPlain(res, 404, "Remote session not found.");
        return;
      }

      const runtimeState = effectiveRdRuntimeState();

      if (route === "viewer" && req.method === "GET") {
        if (!runtimeState) {
          sendPlain(res, 503, "Moonlight runtime is unavailable.");
          return;
        }
        const sessionPath = `/sessions/${sessionId}`;
        const hostId = runtimeState.hostIds[managed.streamerSlot - 1] ?? runtimeState.hostId;
        const target = `${sessionPath}/moonlight/stream.html?hostId=${encodeURIComponent(String(hostId))}&appId=${encodeURIComponent(String(runtimeState.desktopAppId))}`;
        const html = `<!doctype html><meta charset="utf-8"><title>OpenBot Moonlight Remote</title><meta name="color-scheme" content="dark"><style>html,body{margin:0;width:100%;height:100%;background:#090b0c;color:#fff;font:14px system-ui}main{display:grid;place-items:center;height:100%}</style><main>Connecting…</main><script type="module">const grant=new URL(location.href).hash.slice(1);history.replaceState(null,"",location.pathname);const response=await fetch(${JSON.stringify(`${sessionPath}/authorize`)},{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({grant})});if(!response.ok){document.querySelector("main").textContent="Remote access expired";const refused=()=>parent.postMessage(${JSON.stringify({ source: "openbot-moonlight", type: "viewer-state", sessionId, state: "error" })},"*");document.readyState==="complete"?refused():addEventListener("load",refused);throw new Error("grant rejected")}location.replace(${JSON.stringify(target)});</script>`;
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'",
          "Cache-Control": "no-store",
        });
        res.end(html);
        return;
      }

      if (route === "authorize" && req.method === "POST") {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        req.on("data", (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes <= 4096) chunks.push(chunk);
        });
        req.once("end", () => {
          if (totalBytes > 4096) {
            sendPlain(res, 413, "Viewer authorization is too large.");
            return;
          }
          const decoded = decodeViewerGrantRequest(Buffer.concat(chunks).toString("utf8"));
          const grant = Option.isSome(decoded) ? decoded.value.grant : "";
          if (
            managed.viewerGrantUsed ||
            clock.currentTimeMillisUnsafe() >= managed.grantExpiresAtMs ||
            !grant ||
            !safeDigestEqual(secretSha256(grant), managed.viewerGrantHash)
          ) {
            sendPlain(res, 401, "Remote viewer grant is invalid.");
            return;
          }
          const cookie = NodeCrypto.randomBytes(32).toString("base64url");
          managed.viewerGrantUsed = true;
          if (managed.grantExpirationFiber !== null) {
            runFork(Fiber.interrupt(managed.grantExpirationFiber));
            managed.grantExpirationFiber = null;
          }
          managed.viewerCookieHash = secretSha256(cookie);
          scheduleViewerAbsence(managed);
          const cookiePolicy =
            req.headers["x-forwarded-proto"] === "https"
              ? "; Secure; SameSite=None"
              : "; SameSite=Strict";
          res.writeHead(204, {
            "Set-Cookie": `${REMOTE_DESKTOP_VIEWER_COOKIE}=${cookie}; HttpOnly${cookiePolicy}; Path=/sessions/${sessionId}/; Max-Age=86400`,
            "Cache-Control": "no-store",
          });
          res.end();
        });
        req.once("error", () => {
          sendPlain(res, 400, "Invalid viewer authorization request.");
        });
        return;
      }

      // Every route other than /viewer and /authorize requires the HttpOnly viewer cookie.
      if (!isViewerAuthorized(req, managed)) {
        sendPlain(res, 401, "Remote viewer is not authorized.");
        return;
      }
      if (managed.clientSockets.size === 0 && managed.viewerAbsenceFiber !== null) {
        scheduleViewerAbsence(managed);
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
                if (decoded.value.noPicture === true && managedRdSessions.size === 1) {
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
            managed.serverId,
            managedRdSessions.size === 1 &&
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
        const fetchSite = req.headers["sec-fetch-site"];
        if (fetchSite !== undefined && fetchSite !== "same-origin") {
          sendPlain(res, 403, "Paste is not allowed.");
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        req.on("data", (chunk: Buffer | string) => {
          const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
          total += buf.byteLength;
          if (total <= MAX_CLIPBOARD_BYTES) chunks.push(buf);
        });
        req.once("end", () => {
          if (total > MAX_CLIPBOARD_BYTES) {
            sendPlain(res, 413, "Pasted text is too large.");
            return;
          }
          const raw = Buffer.concat(chunks).toString("utf8");
          if (raw.length > 0) {
            let text = raw;
            if (upstreamPath === "/openbot-paste") {
              try {
                const parsed = parseJsonUnknown(raw) as { text?: unknown };
                if (typeof parsed?.text === "string") text = parsed.text;
              } catch {
                // Accept raw plain-text paste payloads directly.
              }
            }
            if (text.length > 0) {
              effectiveClipboardWrite(text);
            }
          }
          res.writeHead(204, { "Cache-Control": "no-store" });
          res.end();
        });
        return;
      }

      if (!runtimeState) {
        sendPlain(res, 503, "Moonlight runtime is unavailable.");
        return;
      }

      if (!allowedMoonlightProxyPath(upstreamPath)) {
        sendPlain(res, 404, "Moonlight route is not exposed.");
        return;
      }

      const slotUser = `openbot-remote-slot-${managed.streamerSlot}`;
      const target = new URL(`${upstreamPath}${parsedUrl.search}`, runtimeState.baseUrl);
      const injectViewerScript = upstreamPath === "/stream.html" && req.method === "GET";
      const upstreamReq = NodeHttp.request(
        target,
        {
          method: req.method,
          headers: {
            accept: req.headers.accept ?? "*/*",
            "content-type": req.headers["content-type"] ?? "application/octet-stream",
            [runtimeState.authHeader]: slotUser,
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

    server.on("upgrade", (req, rawClientSocket, clientHead) => {
      const clientSocket = rawClientSocket as NodeNet.Socket;
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const streamMatch = /^\/sessions\/([A-Za-z0-9-]+)\/stream$/u.exec(parsedUrl.pathname);
      const moonlightWsMatch =
        /^\/sessions\/([A-Za-z0-9-]+)\/moonlight(\/api\/host\/stream)$/u.exec(parsedUrl.pathname);
      const sessionId = streamMatch?.[1] ?? moonlightWsMatch?.[1];
      const managed = sessionId ? managedRdSessions.get(sessionId) : undefined;
      const runtimeState = effectiveRdRuntimeState();
      if (!managed || !isViewerAuthorized(req, managed) || !runtimeState) {
        clientSocket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const slotUser = `openbot-remote-slot-${managed.streamerSlot}`;
      const target = new URL(`/api/host/stream${parsedUrl.search}`, runtimeState.baseUrl);
      const upgradeHeaders: NodeHttp.OutgoingHttpHeaders = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        if (lower === "host" || lower === "cookie") continue;
        upgradeHeaders[key] = Array.isArray(value) ? [...value] : value;
      }
      upgradeHeaders.host = target.host;
      upgradeHeaders[runtimeState.authHeader] = slotUser;

      const upstreamReq = NodeHttp.request(target, {
        method: req.method ?? "GET",
        headers: upgradeHeaders,
      });

      upstreamReq.once("upgrade", (upstreamRes, rawUpstreamSocket, upstreamHead) => {
        const upstreamSocket = rawUpstreamSocket as NodeNet.Socket;
        managed.clientSockets.add(clientSocket);
        managed.upstreamSockets.add(upstreamSocket);
        if (managed.viewerAbsenceFiber !== null) {
          runFork(Fiber.interrupt(managed.viewerAbsenceFiber));
          managed.viewerAbsenceFiber = null;
        }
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
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          managed.clientSockets.delete(clientSocket);
          managed.upstreamSockets.delete(upstreamSocket);
          upstreamSocket.destroy();
          clientSocket.destroy();
          if (managedRdSessions.get(managed.id) === managed && managed.clientSockets.size === 0) {
            scheduleViewerAbsence(managed);
          }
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
      credentials: sunshineCredentials,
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
          screenRecordingDenied = true;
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

  const createRemoteDesktopSessionOp = Effect.fn("OpenBot.extensionsCreateRdSession")(function* (
    serverId: string,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    // Prune expired unredeemed grants first so stale slots are reclaimed.
    for (const [id, existing] of managedRdSessions) {
      if (!existing.viewerGrantUsed && nowMs >= existing.grantExpiresAtMs) {
        yield* teardownManagedRdSession(id, "session_expired");
      }
    }

    if (managedRdSessions.size >= REMOTE_DESKTOP_MAX_SESSIONS) {
      return yield* new RemoteWorkflowError({
        cause: refused(
          `Remote desktop session capacity reached (max ${REMOTE_DESKTOP_MAX_SESSIONS} concurrent sessions).`,
        ),
      });
    }

    if (activeTestSessionId) {
      return yield* new RemoteWorkflowError({
        cause: refused("A remote desktop test session is currently active."),
      });
    }

    yield* checkRemoteDesktopOsGuards({
      platform: runtimePlatform,
      env,
      minimumMacosVersion,
      requireX11OnLinux: remoteDesktop.provider === "sunshine" || resolvedRemoteRuntime !== null,
      screenLocked: options?.screenLocked,
      wakeScreen: options?.wakeScreen,
      sessionDisconnected: options?.sessionDisconnected,
    }).pipe(Effect.mapError((cause) => new RemoteWorkflowError({ cause })));

    const usedSlots = new Set([...managedRdSessions.values()].map((entry) => entry.streamerSlot));
    const streamerSlot = [1, 2, 3, 4].find((slot) => !usedSlots.has(slot));
    if (!streamerSlot) {
      return yield* new RemoteWorkflowError({
        cause: refused(
          `Remote desktop session capacity reached (max ${REMOTE_DESKTOP_MAX_SESSIONS} concurrent sessions).`,
        ),
      });
    }

    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const grantExpiresAtMs = nowMs + REMOTE_DESKTOP_GRANT_TTL_MS;
    const grantExpiresAt = DateTime.formatIso(DateTime.makeUnsafe(grantExpiresAtMs));
    const sessionId = NodeCrypto.randomUUID();
    const viewerGrant = NodeCrypto.randomBytes(32).toString("base64url");
    if (
      !effectiveRdRuntimeState() &&
      resolvedRemoteRuntime !== null &&
      remoteDesktop.provider !== "vnc"
    ) {
      yield* ensureSunshineMoonlightRuntime(resolvedRemoteRuntime)
        .start()
        .pipe(Effect.mapError((cause) => new RemoteWorkflowError({ cause })));
      remoteDesktopRunning = true;
    }
    const runtimeState = effectiveRdRuntimeState();
    const displays =
      runtimeState && runtimeState.displays.length > 0
        ? runtimeState.displays
        : remoteDesktopDisplays;
    const displayId =
      runtimeState?.selectedDisplayId ?? selectedRemoteDisplayId ?? displays[0]?.id ?? null;
    const boundOrigin = boundRdOriginResolver ? boundRdOriginResolver() : undefined;
    const proxyPort =
      runtimeState && boundRdOriginResolver === null
        ? yield* ensureRemoteDesktopProxy().pipe(
            Effect.mapError((cause) => new RemoteWorkflowError({ cause })),
          )
        : null;

    const viewerOrigin =
      proxyPort !== null
        ? resolveRemoteDesktopViewerOrigin({
            publicHttpBaseUrl: pendingCreatePublicHttpBaseUrl,
            bindHost: remoteDesktopProxyBindHost,
            hostAddress: remoteDesktop.hostAddress,
            port: proxyPort,
            env,
          })
        : null;
    const mountedBase =
      pendingCreatePublicHttpBaseUrl?.trim().replace(/\/+$/u, "") ||
      boundOrigin?.trim().replace(/\/+$/u, "") ||
      "";
    const viewerUrl =
      runtimeState && boundRdOriginResolver !== null
        ? `${mountedBase}${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${sessionId}/viewer`
        : runtimeState && viewerOrigin !== null
          ? `${viewerOrigin}/sessions/${sessionId}/viewer`
          : screenGatewayEndpointUrl
            ? `${screenGatewayEndpointUrl.replace(/\/+$/u, "")}/sessions/${sessionId}`
            : `http://${remoteDesktop.hostAddress}:${remoteDesktop.port}/sessions/${sessionId}`;

    const session: VendorRemoteDesktopSession = {
      id: sessionId,
      serverId,
      viewerUrl,
      viewerGrant,
      displays: displays.map((d) => ({ ...d })),
      selectedDisplayId: displayId,
      phase: "connected",
      transport: relayUrl ? "relay" : "p2p",
      errorCode: null,
      message: null,
      createdAt,
      grantExpiresAt,
    };
    const managed: ManagedRdSession = {
      id: sessionId,
      serverId,
      streamerSlot,
      viewerGrant,
      viewerGrantHash: secretSha256(viewerGrant),
      grantExpiresAtMs,
      snapshot: session,
      viewerGrantUsed: false,
      viewerCookieHash: null,
      grantExpirationFiber: null,
      viewerAbsenceFiber: null,
      activeRelayStreams: 0,
      clientSockets: new Set(),
      upstreamSockets: new Set(),
    };
    managed.grantExpirationFiber = runFork(
      Effect.sleep(REMOTE_DESKTOP_GRANT_TTL_MS).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const current = managedRdSessions.get(sessionId);
            return current && !current.viewerGrantUsed
              ? remoteDesktopManager
                  .disconnect(sessionId)
                  .pipe(Effect.andThen(teardownManagedRdSession(sessionId, "session_expired")))
              : Effect.void;
          }),
        ),
        Effect.ignore,
      ),
    );
    managedRdSessions.set(sessionId, managed);

    return session;
  });

  const closeRemoteDesktopSessionOp = Effect.fn("OpenBot.extensionsCloseRdSession")(function* (
    _serverId: string,
    sessionId: string,
  ) {
    yield* teardownManagedRdSession(sessionId, "session_revoked");
  });

  const selectRemoteDesktopDisplayOp = Effect.fn("OpenBot.extensionsSelectRdDisplay")(function* (
    _serverId: string,
    displayId: string,
  ) {
    if (activeTestSessionId) {
      return yield* new RemoteWorkflowError({
        cause: refused("Finish the active remote desktop test before switching displays."),
      });
    }
    const rtState = effectiveRdRuntimeState();
    const availableDisplays =
      rtState?.displays && rtState.displays.length > 0 ? rtState.displays : remoteDesktopDisplays;
    if (!availableDisplays.some((d) => d.id === displayId)) {
      return yield* new RemoteWorkflowError({
        cause: refused(`Display "${displayId}" was not found.`),
      });
    }
    if (displaySwitching) {
      return yield* new RemoteWorkflowError({
        cause: refused("A display switch is already in progress."),
      });
    }
    if (displayId === selectedRemoteDisplayId) return;
    displaySwitching = true;
    yield* Effect.ensuring(
      Effect.gen(function* () {
        if (sunshineMoonlightRuntime?.state) {
          yield* sunshineMoonlightRuntime
            .selectDisplay(displayId)
            .pipe(Effect.mapError((cause) => new RemoteWorkflowError({ cause })));
        }
        selectedRemoteDisplayId = displayId;
        for (const managed of managedRdSessions.values()) {
          managed.snapshot = { ...managed.snapshot, selectedDisplayId: displayId };
          closeSessionSockets(managed, 4410, "display changed");
        }
      }),
      Effect.sync(() => {
        displaySwitching = false;
      }),
    );
  });

  const remoteDesktopManager = new RemoteDesktopManager({
    createRemoteDesktopSession: createRemoteDesktopSessionOp,
    closeRemoteDesktopSession: closeRemoteDesktopSessionOp,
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

  const orgHostKeys = new Map<string, StoredOrgHostKeyEntry>();
  if (yield* fs.exists(orgHostKeysFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(orgHostKeysFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredOrgHostKeys(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        for (const entry of parsed.keys) {
          orgHostKeys.set(entry.orgId, entry);
        }
      }
    }
  }

  let orgInvites: StoredOrgInviteEntry[] = [];
  let orgMemberSessions: StoredOrgMemberSessionEntry[] = [];
  if (yield* fs.exists(orgSecurityFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(orgSecurityFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => decodeStoredOrgSecurity(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        orgInvites = [...parsed.invites];
        orgMemberSessions = [...parsed.sessions];
      }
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
    const publicOrgs = orgs.map((org) => {
      const key = orgHostKeys.get(org.id);
      return {
        ...org,
        quotas: { ...org.quotas },
        members: org.members.map((member) => ({ ...member })),
        hostKeyPublicKey: key?.publicKey ?? org.hostKeyPublicKey ?? null,
        hostKeyFingerprint: key?.fingerprint ?? org.hostKeyFingerprint ?? null,
        hostKeyRotatedAt: key?.rotatedAt ?? org.hostKeyRotatedAt ?? null,
      };
    });
    yield* fs
      .writeFileString(orgsFile, encodeStoredOrgs({ orgs: publicOrgs }))
      .pipe(Effect.mapError(() => refused("Could not save Organizations cache.")));
  });

  const persistOrgHostKeys = Effect.fn("OpenBot.extensionsPersistOrgHostKeys")(function* () {
    yield* writeSecretJsonFile0600(
      orgHostKeysFile,
      encodeStoredOrgHostKeys({ version: 1, keys: [...orgHostKeys.values()] }),
    );
  });

  const persistOrgSecurity = Effect.fn("OpenBot.extensionsPersistOrgSecurity")(function* () {
    yield* writeSecretJsonFile0600(
      orgSecurityFile,
      encodeStoredOrgSecurity({
        version: 1,
        invites: orgInvites,
        sessions: orgMemberSessions,
      }),
    );
  });

  const publicOrgInvite = (entry: StoredOrgInviteEntry): OpenBotOrgInvite => ({
    id: entry.id,
    orgId: entry.orgId,
    role: entry.role,
    email: entry.email,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    maxUses: entry.maxUses,
    useCount: entry.useCount,
    permanent: entry.permanent,
    usedAt: entry.usedAt,
    revokedAt: entry.revokedAt,
  });

  const publicOrgMemberSession = (
    entry: StoredOrgMemberSessionEntry,
    member: OpenBotOrgMember | undefined,
  ): OpenBotOrgMemberSession => ({
    id: entry.id,
    orgId: entry.orgId,
    memberId: entry.memberId,
    memberEmail: member?.email ?? "",
    memberDisplayName: member?.displayName ?? "",
    memberRole: member?.role ?? "member",
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    lastSeenAt: entry.lastSeenAt,
    revokedAt: entry.revokedAt,
  });

  const activeOrgSessionsFor = (orgId: string, nowMs: number): StoredOrgMemberSessionEntry[] =>
    orgMemberSessions.filter(
      (session) =>
        session.orgId === orgId &&
        session.revokedAt === null &&
        Date.parse(session.expiresAt) > nowMs,
    );

  const publicOrgSummary = (org: OpenBotOrganizationSummary): OpenBotOrganizationSummary => {
    const key = orgHostKeys.get(org.id);
    const nowMs = clock.currentTimeMillisUnsafe();
    return {
      ...org,
      quotas: { ...org.quotas },
      members: org.members.map((member) => ({ ...member })),
      hostKeyPublicKey: key?.publicKey ?? org.hostKeyPublicKey ?? null,
      hostKeyFingerprint: key?.fingerprint ?? org.hostKeyFingerprint ?? null,
      hostKeyRotatedAt: key?.rotatedAt ?? org.hostKeyRotatedAt ?? null,
      invites: orgInvites
        .filter((invite) => invite.orgId === org.id)
        .map(publicOrgInvite)
        .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt)),
      activeSessionCount: activeOrgSessionsFor(org.id, nowMs).length,
    };
  };

  // Backfill Ed25519 host keypairs for any pre-existing orgs loaded from disk.
  let generatedBackfillKey = false;
  for (const org of orgs) {
    if (!orgHostKeys.has(org.id)) {
      const pair = generateOrgEd25519KeyPair();
      orgHostKeys.set(org.id, {
        orgId: org.id,
        publicKey: pair.publicKey,
        privateKey: pair.privateKey,
        fingerprint: pair.fingerprint,
        createdAt: yield* nowIso(),
        rotatedAt: null,
        rotationCount: 0,
      });
      generatedBackfillKey = true;
    }
  }
  if (generatedBackfillKey) {
    yield* persistOrgHostKeys();
    yield* persistOrgs();
  }

  // ── Snapshot helpers ──────────────────────────────────────────────────────

  const listProcesses = (): OpenBotBackgroundProcess[] =>
    [...processes.values()]
      .map(cloneProcess)
      .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));

  const triggerThrottledNearRefresh = (): void => {
    const status = nearWalletService.status();
    if (status.state !== "ready" && status.state !== "frozen") return;
    const now = clock.currentTimeMillisUnsafe();
    if (lastNearRefreshAt + NEAR_STATUS_REFRESH_MS > now) return;
    lastNearRefreshAt = now;
    runForkService(nearWalletService.refresh().pipe(Effect.ignore));
  };

  const nearWalletSnapshot = (options?: {
    readonly triggerRefresh?: boolean;
  }): OpenBotNearWalletSnapshot => {
    if (options?.triggerRefresh) {
      triggerThrottledNearRefresh();
    }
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

  const mapRemoteSession = (
    session: VendorRemoteDesktopSession,
    includeGrant = false,
  ): OpenBotRemoteDesktopSession => {
    const managed = managedRdSessions.get(session.id);
    return {
      id: session.id,
      serverId: session.serverId,
      viewerUrl: session.viewerUrl,
      ...(managed
        ? {
            ...(includeGrant && !managed.viewerGrantUsed
              ? { viewerGrant: managed.viewerGrant }
              : {}),
            streamerSlot: managed.streamerSlot,
          }
        : {}),
      selectedDisplayId: session.selectedDisplayId,
      phase: session.phase,
      transport: session.transport,
      createdAt: session.createdAt,
      grantExpiresAt: session.grantExpiresAt,
      displays: session.displays.map(mapRemoteDisplay),
    };
  };

  const remoteDesktopSnapshot = (): OpenBotRemoteDesktopSnapshot => {
    const activeSessions = [...managedRdSessions.values()].map((entry) => entry.snapshot);
    const rtState = effectiveRdRuntimeState();
    const runtimeDisplays =
      rtState?.displays && rtState.displays.length > 0 ? rtState.displays : remoteDesktopDisplays;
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
        maxSessions: REMOTE_DESKTOP_MAX_SESSIONS,
        needsX11Session,
        screenRecordingDenied,
        keyboardScriptReady,
      },
      sessions: activeSessions.map((session) => mapRemoteSession(session)),
      displays: runtimeDisplays.map(mapRemoteDisplay),
      selectedDisplayId:
        sunshineMoonlightRuntime?.state?.selectedDisplayId ?? selectedRemoteDisplayId,
    };
  };

  const snapshot = (): OpenBotExtensionsSnapshot => ({
    plugins: plugins.map((plugin) => ({ ...plugin })),
    sites: sites.map((site) => ({ ...site })),
    pendingSiteApprovals: [...pendingSiteApprovals.values()].map(
      ({ id, action, slug, title, botId }) => ({ id, action, slug, title, botId }),
    ),
    nearWallet: nearWalletSnapshot(),
    remoteDesktop: remoteDesktopSnapshot(),
    processes: listProcesses(),
    orgs: orgs.map(publicOrgSummary),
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
    const appendCatalogPlugins = (catalogPlugins: readonly CatalogPlugin[]): void => {
      const bundledSlugs = new Set([
        ...pluginCatalogService.slugs(),
        ...bundledCatalogServers.map((s) => s.slug),
      ]);
      const hostCatalog = pluginsForHost(catalogPlugins, bundledSlugs, true);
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
    };

    if (relayUrl) {
      const url = new URL(`${relayUrl}${PLUGIN_CATALOG_PATH}`);
      if (input?.query?.trim()) url.searchParams.set("q", input.query.trim());
      if (input?.category?.trim()) url.searchParams.set("category", input.category.trim());
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(url.href, {
            method: "GET",
            headers: { accept: "application/json" },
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
          appendCatalogPlugins(decodedCatalog.plugins);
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
      } else if (pluginCatalogService.loaded()) {
        const cached = yield* pluginCatalogService.load().pipe(Effect.orElseSucceed(() => null));
        if (cached) {
          relayConnected = true;
          appendCatalogPlugins(cached.plugins);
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

  const queuePendingPluginListing = (slug: string): void => {
    const normalized = slug.trim().toLowerCase();
    if (normalized) pendingPluginListings.push(normalized);
  };

  const takePendingPluginListing = (): string | null => pendingPluginListings.shift() ?? null;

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

  interface PendingSiteApproval {
    readonly id: string;
    readonly action: "publish" | "replace" | "delete";
    readonly slug: string;
    readonly title: string;
    readonly botId: string | null;
    readonly resolve: (approved: boolean) => void;
  }
  const pendingSiteApprovals = new Map<string, PendingSiteApproval>();
  let hostedSiteApprovalOverride: boolean | undefined = options?.requireHostedSiteApproval;

  const setHostedSiteApprovalRequired = (required: boolean | undefined): void => {
    hostedSiteApprovalOverride = required;
  };

  const needsHostedSiteApproval = (input?: {
    readonly botRuntimeMode?: string | null;
  }): boolean => {
    if (hostedSiteApprovalOverride !== undefined) return hostedSiteApprovalOverride;
    if (options?.hostedSiteApprover !== undefined) return true;
    if (relayUrl !== null) return true;
    if (input?.botRuntimeMode === "approval-required") return true;
    return false;
  };

  const requestHostedSiteApproval = Effect.fn("OpenBot.extensionsRequestSiteApproval")(
    function* (input: {
      readonly action: "publish" | "replace" | "delete";
      readonly slug: string;
      readonly title: string;
      readonly botId?: string | null;
      readonly timeoutMs?: number;
      readonly approver?: (req: {
        readonly id: string;
        readonly action: "publish" | "replace" | "delete";
        readonly slug: string;
        readonly title: string;
        readonly botId: string | null;
      }) => Promise<boolean> | boolean;
    }) {
      const id = yield* nextId("site-approval");
      const effectiveApprover = input.approver ?? options?.hostedSiteApprover;
      if (effectiveApprover) {
        const approved = yield* Effect.tryPromise({
          try: async () =>
            Boolean(
              await effectiveApprover({
                id,
                action: input.action,
                slug: input.slug,
                title: input.title,
                botId: input.botId ?? null,
              }),
            ),
          catch: () => false,
        }).pipe(Effect.orElseSucceed(() => false));
        if (!approved) {
          return yield* refused(`Hosted site ${input.action} for "${input.slug}" was declined.`);
        }
        return { id, approved: true as const };
      }
      const timeoutMs = input.timeoutMs ?? 120_000;
      const gate = yield* Deferred.make<boolean>();
      const finish = (value: boolean) => {
        pendingSiteApprovals.delete(id);
        Deferred.doneUnsafe(gate, Exit.succeed(value));
      };
      pendingSiteApprovals.set(id, {
        id,
        action: input.action,
        slug: input.slug,
        title: input.title,
        botId: input.botId ?? null,
        resolve: finish,
      });
      changed();
      const outcome = yield* Deferred.await(gate).pipe(
        Effect.timeoutOption(timeoutMs),
        Effect.ensuring(
          Effect.sync(() => {
            if (pendingSiteApprovals.delete(id)) {
              changed();
            }
          }),
        ),
      );
      const approved = Option.isSome(outcome) && outcome.value;
      if (!approved) {
        return yield* refused(
          `Hosted site ${input.action} for "${input.slug}" was declined or timed out.`,
        );
      }
      return { id, approved: true as const };
    },
  );

  const respondHostedSiteApproval = (id: string, approved: boolean): boolean => {
    const entry = pendingSiteApprovals.get(id);
    if (!entry) return false;
    entry.resolve(approved);
    changed();
    return true;
  };

  interface RelayUploadSession {
    readonly uploadId: string;
    readonly expiresAt: string;
  }

  interface PendingRelayUpload {
    uploadKey: string;
    activationKey: string;
    session: RelayUploadSession | null;
    readonly uploadedPaths: Set<string>;
    createdAt: number;
  }

  const pendingRelayUploads = new Map<string, PendingRelayUpload>();

  const prunePendingRelayUploads = (nowMs: number): void => {
    for (const [signature, entry] of pendingRelayUploads) {
      const serverExpiry = entry.session ? Date.parse(entry.session.expiresAt) : Number.NaN;
      const expiresAt = Number.isFinite(serverExpiry)
        ? serverExpiry
        : entry.createdAt + HOSTED_SITE_UPLOAD_LIMITS.uploadLifetimeMs;
      if (expiresAt <= nowMs) {
        pendingRelayUploads.delete(signature);
      }
    }
  };

  const relayUploadSignature = (
    slug: string,
    title: string,
    description: string,
    visibility: OpenBotHostedSiteVisibility,
    spaFallback: boolean,
    framework: string,
    siteId: string | null,
    prepared: ReadonlyArray<{
      readonly relativePath: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array;
    }>,
  ): string => {
    const hash = NodeCrypto.createHash("sha256");
    hash.update(
      JSON.stringify({ slug, title, description, visibility, spaFallback, framework, siteId }),
    );
    for (const item of prepared) {
      hash.update(`\0${item.relativePath}\0${item.mimeType}\0${item.bytes.byteLength}\0`);
      hash.update(item.bytes);
    }
    return hash.digest("hex");
  };

  const extractRelayErrorCode = (bodyText: string): string | null => {
    if (!bodyText) return null;
    try {
      const parsed = parseJsonUnknown(bodyText);
      if (isRecord(parsed)) {
        if (typeof parsed.code === "string") return parsed.code;
        if (typeof parsed.error === "string") return parsed.error;
      }
    } catch {
      // Ignore non-JSON error bodies.
    }
    return null;
  };

  const publishSiteToRelayThreeStep = Effect.fn("OpenBot.extensionsPublishSiteRelayThreeStep")(
    function* (
      baseRelayUrl: string,
      token: string,
      params: {
        readonly slug: string;
        readonly title: string;
        readonly description: string;
        readonly botId: string | null;
        readonly visibility: OpenBotHostedSiteVisibility;
        readonly spaFallback: boolean;
        readonly framework: "vanilla" | "astro";
        readonly existingSiteId: string | null;
        readonly prepared: ReadonlyArray<{
          readonly relativePath: string;
          readonly mimeType: string;
          readonly bytes: Uint8Array;
        }>;
      },
    ): Effect.fn.Return<
      | { readonly kind: "synced"; readonly url: string }
      | { readonly kind: "fallback" }
      | { readonly kind: "failed" },
      never
    > {
      const nowMs = clock.currentTimeMillisUnsafe();
      prunePendingRelayUploads(nowMs);
      const signature = relayUploadSignature(
        params.slug,
        params.title,
        params.description,
        params.visibility,
        params.spaFallback,
        params.framework,
        params.existingSiteId,
        params.prepared,
      );
      let pending = pendingRelayUploads.get(signature);
      if (!pending) {
        pending = {
          uploadKey: yield* nextId(params.existingSiteId ? "replace" : "publish"),
          activationKey: yield* nextId("activate"),
          session: null,
          uploadedPaths: new Set(),
          createdAt: nowMs,
        };
        pendingRelayUploads.set(signature, pending);
      }

      const attempt = Effect.fn("OpenBot.extensionsPublishSiteRelayAttempt")(function* (
        entry: PendingRelayUpload,
      ): Effect.fn.Return<
        | { readonly kind: "synced"; readonly url: string }
        | { readonly kind: "fallback" }
        | { readonly kind: "expired" }
        | { readonly kind: "failed" },
        never
      > {
        const wasResumed = entry.session !== null;
        if (entry.session === null) {
          const createRes = yield* Effect.tryPromise({
            try: () =>
              fetch(`${baseRelayUrl}/v1/sites/`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${token}`,
                  "idempotency-key": entry.uploadKey,
                },
                body: encodeJsonUnknown({
                  slug: params.slug,
                  title: params.title,
                  description: params.description,
                  framework: params.framework,
                  spaFallback: params.spaFallback,
                  visibility: params.visibility,
                  botId: params.botId,
                  siteId: params.existingSiteId,
                  files: params.prepared.map((item) => ({
                    path: item.relativePath,
                    size: item.bytes.byteLength,
                    mimeType: item.mimeType,
                  })),
                }),
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
              }),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));

          if (!createRes) {
            return { kind: "fallback" as const };
          }
          if (createRes.status === 404 || createRes.status === 405 || createRes.status === 501) {
            return { kind: "fallback" as const };
          }
          if (!createRes.ok) {
            return { kind: "failed" as const };
          }
          const createText = yield* Effect.tryPromise({
            try: () => createRes.text(),
            catch: () => "",
          }).pipe(Effect.orElseSucceed(() => ""));
          const createParsed = createText
            ? yield* Effect.try({
                try: () => parseJsonUnknown(createText),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
            : null;
          if (!isRecord(createParsed)) {
            return { kind: "fallback" as const };
          }
          if (
            typeof createParsed.uploadId === "string" &&
            createParsed.uploadId.trim().length > 0
          ) {
            entry.session = {
              uploadId: createParsed.uploadId.trim(),
              expiresAt:
                typeof createParsed.expiresAt === "string" &&
                createParsed.expiresAt.trim().length > 0
                  ? createParsed.expiresAt.trim()
                  : DateTime.formatIso(
                      DateTime.makeUnsafe(
                        clock.currentTimeMillisUnsafe() +
                          HOSTED_SITE_UPLOAD_LIMITS.uploadLifetimeMs,
                      ),
                    ),
            };
          } else if (typeof createParsed.url === "string" && createParsed.url.trim().length > 0) {
            pendingRelayUploads.delete(signature);
            return { kind: "synced" as const, url: createParsed.url.trim() };
          } else {
            return { kind: "fallback" as const };
          }
        }

        const session = entry.session;
        for (const item of params.prepared) {
          if (entry.uploadedPaths.has(item.relativePath)) continue;
          const uploadRes = yield* Effect.tryPromise({
            try: () =>
              fetch(
                `${baseRelayUrl}/v1/sites/uploads/${encodeURIComponent(session.uploadId)}/file?path=${encodeURIComponent(item.relativePath)}`,
                {
                  method: "PUT",
                  headers: {
                    "content-type": item.mimeType,
                    authorization: `Bearer ${token}`,
                  },
                  body: Uint8Array.from(item.bytes),
                  signal: AbortSignal.timeout(30_000),
                },
              ),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (!uploadRes) {
            return { kind: "failed" as const };
          }
          if (!uploadRes.ok) {
            const errText = yield* Effect.tryPromise({
              try: () => uploadRes.text(),
              catch: () => "",
            }).pipe(Effect.orElseSucceed(() => ""));
            const code = extractRelayErrorCode(errText);
            if (
              wasResumed &&
              (code === "upload_expired" || uploadRes.status === 404 || uploadRes.status === 410)
            ) {
              return { kind: "expired" as const };
            }
            return { kind: "failed" as const };
          }
          entry.uploadedPaths.add(item.relativePath);
        }

        const activateRes = yield* Effect.tryPromise({
          try: () =>
            fetch(
              `${baseRelayUrl}/v1/sites/uploads/${encodeURIComponent(session.uploadId)}/activate`,
              {
                method: "POST",
                headers: {
                  authorization: `Bearer ${token}`,
                  "idempotency-key": entry.activationKey,
                },
                signal: AbortSignal.timeout(30_000),
              },
            ),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));

        if (!activateRes) {
          return { kind: "failed" as const };
        }
        if (!activateRes.ok) {
          const errText = yield* Effect.tryPromise({
            try: () => activateRes.text(),
            catch: () => "",
          }).pipe(Effect.orElseSucceed(() => ""));
          const code = extractRelayErrorCode(errText);
          if (
            wasResumed &&
            (code === "upload_expired" || activateRes.status === 404 || activateRes.status === 410)
          ) {
            return { kind: "expired" as const };
          }
          return { kind: "failed" as const };
        }

        pendingRelayUploads.delete(signature);
        let resolvedUrl = `${baseRelayUrl}/sites/${params.slug}`;
        const activateText = yield* Effect.tryPromise({
          try: () => activateRes.text(),
          catch: () => "",
        }).pipe(Effect.orElseSucceed(() => ""));
        if (activateText) {
          const activateParsed = yield* Effect.try({
            try: () => parseJsonUnknown(activateText),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (
            isRecord(activateParsed) &&
            typeof activateParsed.url === "string" &&
            activateParsed.url.trim().length > 0
          ) {
            resolvedUrl = activateParsed.url.trim();
          }
        }
        return { kind: "synced" as const, url: resolvedUrl };
      });

      const first = yield* attempt(pending);
      if (first.kind !== "expired") {
        if (first.kind === "fallback") {
          pendingRelayUploads.delete(signature);
        }
        return first;
      }

      pending.uploadKey = yield* nextId(params.existingSiteId ? "replace" : "publish");
      pending.activationKey = yield* nextId("activate");
      pending.session = null;
      pending.uploadedPaths.clear();
      pending.createdAt = clock.currentTimeMillisUnsafe();
      const retried = yield* attempt(pending);
      if (retried.kind === "synced") return retried;
      if (retried.kind === "fallback") {
        pendingRelayUploads.delete(signature);
        return retried;
      }
      return { kind: "failed" as const };
    },
  );

  const publishSiteInternal = Effect.fn("OpenBot.extensionsPublishSite")(function* (
    input: PublishSiteInput,
  ) {
    const slug = yield* normalizeSlug(input.slug, "hosted site");
    const title = input.title.trim();
    if (!title) return yield* refused("Hosted site title is required.");
    if (input.files.length === 0) {
      return yield* refused("Hosted site must include at least one file.");
    }
    if (input.files.length > HOSTED_SITE_UPLOAD_LIMITS.files) {
      return yield* refused(`Hosted site cannot exceed ${HOSTED_SITE_UPLOAD_LIMITS.files} files.`);
    }

    // Validate every file path, MIME type, and size upfront so an invalid publish writes zero files.
    const prepared: Array<{
      readonly targetPath: string;
      readonly relativePath: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array;
    }> = [];
    let totalBytes = 0;
    for (const file of input.files) {
      const checked = checkHostedSitePath(file.path);
      if ("problem" in checked) {
        return yield* refused(`Hosted site path "${file.path}" rejected (${checked.problem}).`);
      }
      const ext = NodePath.extname(checked.path).slice(1).toLowerCase();
      const mimeType = HOSTED_SITE_MIME_TYPES[ext]?.[0];
      if (!mimeType) {
        return yield* refused(`Unsupported hosted site file type for "${checked.path}".`);
      }
      const resolved = yield* resolveSafeSiteFile(slug, checked.path);
      const bytes =
        file.encoding === "base64"
          ? Uint8Array.from(Buffer.from(file.content, "base64"))
          : new TextEncoder().encode(file.content);
      if (bytes.byteLength > HOSTED_SITE_UPLOAD_LIMITS.fileBytes) {
        return yield* refused(
          `Hosted site file "${checked.path}" exceeds the ${HOSTED_SITE_UPLOAD_LIMITS.fileBytes} byte limit.`,
        );
      }
      totalBytes += bytes.byteLength;
      if (totalBytes > HOSTED_SITE_UPLOAD_LIMITS.totalBytes) {
        return yield* refused(
          `Hosted site exceeds the ${HOSTED_SITE_UPLOAD_LIMITS.totalBytes} byte total size limit.`,
        );
      }
      prepared.push({
        targetPath: resolved.targetPath,
        relativePath: resolved.relativePath,
        mimeType,
        bytes,
      });
    }

    if (!prepared.some((item) => item.relativePath === "index.html")) {
      return yield* refused("Hosted site must include an index.html file at the root.");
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
    const existingIndex = sites.findIndex((entry) => entry.slug === slug);
    const existing = existingIndex >= 0 ? sites[existingIndex] : undefined;
    let remoteSynced = false;
    let url = `/api/openbot/sites/${slug}`;
    const token = resolveAuthToken(input.authToken);

    if (relayUrl && token) {
      const threeStep = yield* publishSiteToRelayThreeStep(relayUrl, token, {
        slug,
        title,
        description: input.description?.trim() ?? "",
        botId: input.botId ?? null,
        visibility,
        spaFallback: input.spaFallback ?? false,
        framework: input.framework ?? "vanilla",
        existingSiteId: existing?.remoteSynced ? existing.id : null,
        prepared,
      });

      if (threeStep.kind === "synced") {
        remoteSynced = true;
        url = threeStep.url;
      } else if (threeStep.kind === "fallback") {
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
                ...(input.spaFallback !== undefined ? { spaFallback: input.spaFallback } : {}),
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
    }

    const updatedAt = yield* nowIso();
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
      ...(input.spaFallback !== undefined ? { spaFallback: input.spaFallback } : {}),
      ...(input.framework !== undefined ? { framework: input.framework } : {}),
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
      const deleteKey = yield* nextId("delete");
      const v1Res = yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayUrl}/v1/sites/${encodeURIComponent(slug)}`, {
            method: "DELETE",
            headers: {
              authorization: `Bearer ${token}`,
              "idempotency-key": deleteKey,
            },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!v1Res || v1Res.status === 404 || v1Res.status === 405 || v1Res.status === 501) {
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

  const siteRequiresAuth = (rawSlug: string): boolean => {
    const vis = siteVisibility(rawSlug);
    return vis === "private" || vis === "org";
  };

  const isActiveOrgMember = (email: string, orgId?: string): boolean => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) return false;
    const targetOrgs = orgId ? orgs.filter((o) => o.id === orgId) : orgs;
    return targetOrgs.some((org) =>
      org.members.some((m) => m.email.toLowerCase() === normalizedEmail && m.disabled !== true),
    );
  };

  const isActiveOrgMemberId = (memberId: string, orgId?: string): boolean => {
    const normalizedId = memberId.trim();
    if (!normalizedId) return false;
    const targetOrgs = orgId ? orgs.filter((o) => o.id === orgId) : orgs;
    return targetOrgs.some((org) =>
      org.members.some((m) => m.id === normalizedId && m.disabled !== true),
    );
  };

  const checkSiteAccess = (
    rawSlug: string,
    accessOptions?: ReadSiteFileAccessOptions,
  ): Effect.Effect<void, OpenBotChannelError> => {
    const normalized = rawSlug.trim().toLowerCase();
    const site = sites.find((entry) => entry.slug === normalized);
    if (!site) return Effect.void;
    if (site.visibility === "private" && accessOptions?.authenticated !== true) {
      return Effect.fail(refused(`Hosted site "${normalized}" is private.`));
    }
    if (site.visibility === "org") {
      if (accessOptions?.authenticated !== true) {
        return Effect.fail(
          refused(`Hosted site "${normalized}" requires organization authentication.`),
        );
      }
      if (accessOptions.orgMember === true) {
        return Effect.void;
      }
      if (
        accessOptions.orgMember !== false &&
        ((accessOptions.memberEmail !== undefined &&
          isActiveOrgMember(accessOptions.memberEmail, accessOptions.orgId)) ||
          (accessOptions.memberId !== undefined &&
            isActiveOrgMemberId(accessOptions.memberId, accessOptions.orgId)))
      ) {
        return Effect.void;
      }
      return Effect.fail(
        refused(`Hosted site "${normalized}" is restricted to active organization members.`),
      );
    }
    return Effect.void;
  };

  const readSiteFileNoFollow = Effect.fn("OpenBot.extensionsReadSiteFileNoFollow")(function* (
    siteRoot: string,
    targetPath: string,
    relativePath: string,
    contentType: string,
  ) {
    const lstatRes = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(targetPath),
      catch: () => notFound(`File "${relativePath}" was not found.`),
    });
    if (lstatRes.isSymbolicLink()) {
      return yield* refused(`Symbolic links are not allowed in hosted site ("${relativePath}").`);
    }
    if (!lstatRes.isFile()) {
      return yield* notFound(`File "${relativePath}" was not found.`);
    }
    const realRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(siteRoot),
      catch: () => notFound("Hosted site root was not found."),
    });
    const realTarget = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(targetPath),
      catch: () => notFound(`File "${relativePath}" was not found.`),
    });
    if (realTarget === realRoot || !realTarget.startsWith(`${realRoot}${NodePath.sep}`)) {
      return yield* refused(`Hosted site file path "${relativePath}" escapes site root.`);
    }
    const openFlags = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);
    const bytes = yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => NodeFSP.open(realTarget, openFlags),
        catch: () => refused(`Could not open hosted site file "${relativePath}".`),
      }),
      (handle) =>
        Effect.tryPromise({
          try: () => handle.readFile(),
          catch: () => refused(`Could not read site file "${relativePath}".`),
        }),
      (handle) =>
        Effect.tryPromise({
          try: () => handle.close(),
          catch: () => undefined,
        }).pipe(Effect.ignore),
    );
    return {
      bytes: Uint8Array.from(bytes),
      contentType,
      path: relativePath,
      size: bytes.byteLength,
    };
  });

  const readSiteFile = Effect.fn("OpenBot.extensionsReadSiteFile")(function* (
    rawSlug: string,
    filePath?: string,
    accessOptions?: ReadSiteFileAccessOptions,
  ): Effect.fn.Return<ReadSiteFileResult, OpenBotChannelError> {
    const resolved = yield* resolveSafeSiteFile(rawSlug, filePath);
    yield* checkSiteAccess(resolved.slug, accessOptions);
    const site = sites.find((entry) => entry.slug === resolved.slug);
    const exists = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(resolved.targetPath).then(() => true),
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));

    if (exists) {
      return yield* readSiteFileNoFollow(
        resolved.siteRoot,
        resolved.targetPath,
        resolved.relativePath,
        resolved.contentType,
      );
    }

    // SPA / 404.html fallback support matching upstream hosted-site routing.
    if (site?.spaFallback) {
      for (const fallbackName of ["index.html", "404.html"] as const) {
        const fallbackTarget = path.resolve(resolved.siteRoot, fallbackName);
        const hasFallback = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(fallbackTarget).then((st) => st.isFile()),
          catch: () => false,
        }).pipe(Effect.orElseSucceed(() => false));
        if (hasFallback) {
          const result = yield* readSiteFileNoFollow(
            resolved.siteRoot,
            fallbackTarget,
            fallbackName,
            "text/html; charset=utf-8",
          );
          return { ...result, isFallback: true, httpStatus: 200 };
        }
      }
    } else if (site) {
      const notFoundPage = path.resolve(resolved.siteRoot, "404.html");
      const has404 = yield* Effect.tryPromise({
        try: () => NodeFSP.lstat(notFoundPage).then((st) => st.isFile()),
        catch: () => false,
      }).pipe(Effect.orElseSucceed(() => false));
      if (has404) {
        const result = yield* readSiteFileNoFollow(
          resolved.siteRoot,
          notFoundPage,
          "404.html",
          "text/html; charset=utf-8",
        );
        return { ...result, isFallback: true, httpStatus: 404 };
      }
    }

    return yield* notFound(
      `File "${resolved.relativePath}" was not found in hosted site "${resolved.slug}".`,
    );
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
      const serviceState = nearWalletService.status().state;
      if (!nearWallet.connected || !nearWallet.accountId) {
        if (serviceState === "ready" || serviceState === "frozen") {
          yield* nearWalletService.refresh().pipe(Effect.mapError(mapNearError));
          changed();
          return nearWalletSnapshot();
        }
        return yield* refused("NEAR Wallet is not connected.");
      }
      const balance = yield* fetchNearBalance(nearWallet.network, nearWallet.accountId);
      nearWallet = { ...nearWallet, balanceNear: balance };
      yield* persistNearWallet();
      if (serviceState === "ready" || serviceState === "frozen") {
        yield* nearWalletService.refresh().pipe(Effect.ignore);
      }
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
    if (!/^[1-9]\d*$/u.test(amount)) {
      return yield* refused("NEAR Intents amount must be a positive integer in atomic units.");
    }
    const dryRun = input.dryRun ?? true;
    if (!dryRun && !isNativeNearAsset(originAsset)) {
      return yield* refused(
        `Live native-NEAR swap broadcast requires a native NEAR originAsset (received "${originAsset}").`,
      );
    }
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

    // 1Click Swap API uses /v0/quote directly; never route through nearIntentsGateway (/v1/near prefix).
    const quoteUrl =
      normalizeRelayUrl(env.OPENBOT_NEAR_INTENTS_QUOTE_URL) ?? NEAR_INTENTS_PUBLIC_QUOTE_URL;

    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(quoteUrl, {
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
      const amountNear = yoctoToExactNear(amount);
      if (!amountNear) {
        return yield* refused("Invalid atomic yoctoNEAR amount for swap broadcast.");
      }
      const secretOpt = yield* secrets
        .get(NEAR_PRIVATE_KEY_SECRET)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(secretOpt)) {
        const swapReq: OpenBotNearSignRequest = {
          id: yield* nextId("near-swap"),
          kind: "transfer",
          receiverId: depositAddress,
          amountNear,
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

  const mapNearError = (error: unknown) =>
    refused(error instanceof Error ? error.message : "NEAR wallet operation failed.");

  const startNearOwnerAction = Effect.fn("OpenBot.extensionsStartNearOwnerAction")(function* (
    actionEffect: Effect.Effect<NearWalletStatus, NearOperationError>,
  ) {
    if (nearWalletService.status().signing) {
      return yield* refused("A NEAR passkey signing request is already in progress.");
    }
    const ready = yield* Deferred.make<NearWalletStatus>();
    const finish = (status: NearWalletStatus) => {
      Deferred.doneUnsafe(ready, Exit.succeed(status));
    };
    const member = { opened: () => finish(nearWalletService.status()) };
    runForkService(
      actionEffect.pipe(
        Effect.provideService(NearMemberSigning, member),
        Effect.match({
          onFailure: () => finish(nearWalletService.status()),
          onSuccess: (status) => finish(status),
        }),
      ),
    );
    yield* Deferred.await(ready).pipe(Effect.timeoutOption(NEAR_OWNER_ACTION_WAIT_MS));
    changed();
    return nearWalletSnapshot();
  });

  const nearWalletCreateInternal = Effect.fn("OpenBot.extensionsNearWalletCreate")(function* (
    input: NearWalletCreateActionInput,
  ) {
    const parsed = parseNearWalletCreateInput({
      dailyBudgetUsd: input.dailyBudgetUsd.trim(),
      ...(input.passkey !== undefined ? { passkey: input.passkey } : {}),
    });
    if (!parsed) {
      return yield* refused("dailyBudgetUsd must be a positive USD amount (e.g. 25.00).");
    }
    const snap = yield* startNearOwnerAction(nearWalletService.createAndWait(parsed));
    if (!snap.error && snap.intentsState && snap.intentsState !== "signed-out") {
      if (snap.dailyBudgetUsd && snap.dailyBudgetUsd !== nearWallet.dailyBudgetUsd) {
        nearWallet = { ...nearWallet, dailyBudgetUsd: snap.dailyBudgetUsd };
        yield* persistNearWallet();
      }
    }
    return nearWalletSnapshot();
  });

  const nearWalletBackupInternal = Effect.fn("OpenBot.extensionsNearWalletBackup")(function* () {
    // Check persisted passkey owner rather than wallet activation state so pre-activation checks work.
    const owner = nearWalletStore.read().owner;
    if (!owner) {
      return {
        ok: true as const,
        message: "NEAR passkey backup not registered yet.",
      };
    }
    const snap = yield* startNearOwnerAction(nearWalletService.checkBackup());
    if (snap.signing?.action === "check-backup") {
      return {
        ok: true as const,
        message: "NEAR passkey backup verification started. Complete signing in the browser.",
      };
    }
    const backupState = snap.ownerBackupState ?? null;
    return {
      ok: true as const,
      message: backupState
        ? `NEAR passkey backup verified: ${backupState}.`
        : "NEAR passkey backup verification completed.",
    };
  });

  const nearWalletRefresh = () =>
    nearWalletService.refresh().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => {
        lastNearRefreshAt = clock.currentTimeMillisUnsafe();
        return nearWalletSnapshot();
      }),
    );
  const nearWalletSetBudget = (dailyBudgetUsd: string) => {
    const parsed = parseNearBudgetInput({ dailyBudgetUsd: dailyBudgetUsd.trim() });
    if (!parsed) return Effect.fail(refused("Invalid NEAR dailyBudgetUsd value."));
    return startNearOwnerAction(nearWalletService.setBudget(parsed.dailyBudgetUsd));
  };
  const nearWalletSetAgents = (input: {
    readonly allAgents: boolean;
    readonly agentIds: readonly string[];
  }) => {
    const parsed = parseNearAgentsInput({
      allAgents: input.allAgents,
      agentIds: [...input.agentIds],
    });
    if (!parsed) return Effect.fail(refused("Invalid NEAR agent access configuration."));
    return nearWalletService.setAgents(parsed).pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  };
  const nearWalletRenewGrant = () => startNearOwnerAction(nearWalletService.renewGrant());
  const nearWalletFreeze = () => startNearOwnerAction(nearWalletService.freeze());
  const nearWalletUnfreeze = () => startNearOwnerAction(nearWalletService.unfreeze());
  const nearWalletDeposit = (assetId: string) => {
    const parsed = parseNearDepositInput({ assetId: assetId.trim() });
    if (!parsed) return Effect.fail(refused("Invalid NEAR deposit assetId."));
    return nearWalletService.deposit(parsed).pipe(Effect.mapError(mapNearError));
  };
  const nearWalletSaveRule = (input: {
    readonly domain: string;
    readonly recipients: readonly string[];
    readonly dailyUsd: 5 | 10 | 25 | 50 | 100;
  }) => {
    const parsed = parseNearRuleInput({
      domain: input.domain.trim().toLowerCase(),
      recipients: input.recipients.map((r) => r.trim()),
      dailyUsd: input.dailyUsd,
    });
    if (!parsed) return Effect.fail(refused("Invalid NEAR payment rule input."));
    return startNearOwnerAction(nearWalletService.saveRule(parsed));
  };
  const nearWalletRemoveRule = (domain: string) => {
    const parsed = parseNearDomainInput({ domain: domain.trim().toLowerCase() });
    if (!parsed) return Effect.fail(refused("Invalid NEAR payment rule domain."));
    return startNearOwnerAction(nearWalletService.removeRule(parsed.domain));
  };
  const nearWalletAllowPayment = (input: {
    readonly requestId: string;
    readonly dailyUsd: 5 | 10 | 25 | 50 | 100;
  }) => {
    const parsed = parseNearAllowPaymentInput({
      requestId: input.requestId.trim(),
      dailyUsd: input.dailyUsd,
    });
    if (!parsed) return Effect.fail(refused("Invalid NEAR allowPayment input."));
    return startNearOwnerAction(nearWalletService.allowPayment(parsed));
  };
  const nearWalletOpenSigning = () =>
    nearWalletService.openSigning().pipe(
      Effect.mapError(mapNearError),
      Effect.map(() => nearWalletSnapshot()),
    );
  const nearWalletCancelSigning = Effect.fn("OpenBot.extensionsNearWalletCancelSigning")(
    function* () {
      nearWalletService.cancelSigning();
      lastOpenedNearSigningUrl = null;
      // Flush microtask queue so NearWalletService.#sign ensuring block clears #signingState.
      yield* Effect.tryPromise({
        try: () => new Promise<void>((resolve) => setImmediate(resolve)),
        catch: () => undefined,
      }).pipe(Effect.ignore);
      changed();
      return nearWalletSnapshot();
    },
  );
  const nearPaymentPrepare = (request: Parameters<NearWalletService["prepare"]>[0]) =>
    nearWalletService.prepare(request).pipe(Effect.mapError(mapNearError));
  const nearPaymentPay = (requestId: string) =>
    nearWalletService.pay(requestId).pipe(Effect.mapError(mapNearError));
  const nearPaymentDrop = (requestId: string) => nearWalletService.drop(requestId);

  const rememberRelayedNearSignature = (nonce: string, serverId: string): void => {
    relayedNearSignatures.remember(nonce.trim(), serverId.trim());
  };

  const submitNearSignatureInternal = Effect.fn("OpenBot.extensionsSubmitNearSignature")(function* (
    nonce: string,
    data: string,
  ) {
    const cleanNonce = nonce.trim();
    const cleanData = data.trim();
    const localAccepted = nearWalletService.receiveSignature(cleanNonce, cleanData);
    if (localAccepted) {
      changed();
      return {
        ok: true as const,
        message: "NEAR signature accepted.",
      };
    }
    const relayedAccepted = yield* relayedNearSignatures
      .forward(cleanNonce, cleanData)
      .pipe(Effect.orElseSucceed(() => false));
    if (relayedAccepted) {
      changed();
      return {
        ok: true as const,
        message: "NEAR signature forwarded to remote host.",
      };
    }
    return {
      ok: false as const,
      message: "No pending NEAR signing session matched that nonce.",
    };
  });

  const handleNearSignatureCallback = Effect.fn("OpenBot.extensionsNearSignatureCallback")(
    function* (callbackUrl: string) {
      const parsed = URL.parse(callbackUrl, "http://127.0.0.1");
      if (!parsed) return { ok: false as const, message: "Invalid NEAR signature callback URL." };
      const nonce = parsed.searchParams.get("nonce")?.trim() ?? "";
      const data = parsed.searchParams.get("data")?.trim() ?? "";
      if (!nonce || !data) {
        return { ok: false as const, message: "Missing nonce or signature data." };
      }
      return yield* submitNearSignatureInternal(nonce, data);
    },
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
    for (const sessionId of Array.from(managedRdSessions.keys())) {
      yield* teardownManagedRdSession(sessionId, "session_revoked").pipe(Effect.ignore);
    }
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

    const message = `No embedded Sunshine + Moonlight runtime bundle is published for ${targetKey}. Supported targets: ${Object.keys(EMBEDDED_RUNTIME_ARTIFACTS).join(", ")}.`;
    remoteDesktopLastError = message;
    changed();
    return yield* refused(message);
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
    publicHttpBaseUrl?: string,
  ) {
    if (!remoteDesktop.enabled && !remoteDesktopRunning) {
      return yield* refused("Enable or start Remote Desktop before creating a session.");
    }
    const targetServer = serverId?.trim() || REMOTE_DESKTOP_DEFAULT_SERVER_ID;
    pendingCreatePublicHttpBaseUrl = publicHttpBaseUrl;
    const created = yield* Effect.ensuring(
      createRemoteDesktopSessionOp(targetServer).pipe(
        Effect.mapError((error) => {
          const cause = (error as { cause?: unknown })?.cause;
          const mapped = isOpenBotChannelError(cause)
            ? cause
            : refused(
                cause instanceof Error ? cause.message : "Failed to create remote desktop session.",
              );
          remoteDesktopLastError = mapped.message;
          changed();
          return mapped;
        }),
      ),
      Effect.sync(() => {
        pendingCreatePublicHttpBaseUrl = undefined;
      }),
    );
    remoteDesktopLastError = null;
    changed();
    return {
      ...remoteDesktopSnapshot(),
      createdSession: mapRemoteSession(created, true),
    };
  });

  const closeRemoteSessionInternal = Effect.fn("OpenBot.extensionsCloseRemoteSession")(function* (
    sessionId: string,
  ) {
    const trimmed = sessionId.trim();
    yield* remoteDesktopManager.disconnect(trimmed);
    yield* teardownManagedRdSession(trimmed, "session_revoked");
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
    yield* selectRemoteDesktopDisplayOp(targetServer, trimmed).pipe(
      Effect.mapError((error) => {
        const cause = (error as { cause?: unknown })?.cause;
        return isOpenBotChannelError(cause)
          ? cause
          : refused(
              cause instanceof Error ? cause.message : `Failed to select display "${trimmed}".`,
            );
      }),
    );
    changed();
    return remoteDesktopSnapshot();
  });

  const checkRemoteDesktopSetupInternal = Effect.fn("OpenBot.extensionsCheckRdSetup")(
    function* (): Effect.fn.Return<OpenBotRemoteDesktopSetupStatus, OpenBotChannelError> {
      const checkedAt = yield* nowIso();
      let screenRecording: OpenBotRemoteDesktopSetupStatus["screenRecording"] = "unavailable";
      let accessibility: OpenBotRemoteDesktopSetupStatus["accessibility"] = "unavailable";
      let service: OpenBotRemoteDesktopSetupStatus["service"] = "unavailable";
      let displays: OpenBotRemoteDesktopSetupStatus["displays"] = "unavailable";
      let guiSession: OpenBotRemoteDesktopSetupStatus["guiSession"] = "unavailable";
      let restartRequired = false;
      let message: string | null = null;
      const build = (): OpenBotRemoteDesktopSetupStatus => ({
        platform: runtimePlatform,
        hostName: NodeOS.hostname(),
        username: NodeOS.userInfo().username,
        checkedAt,
        screenRecording,
        accessibility,
        service,
        displays,
        guiSession,
        restartRequired,
        activeSessions: managedRdSessions.size,
        message,
      });

      if (runtimePlatform !== "darwin" || !resolvedRemoteRuntime) {
        message =
          runtimePlatform !== "darwin"
            ? "Remote desktop permission diagnostics are macOS-only."
            : "Install the embedded remote desktop runtime before checking setup.";
        return build();
      }
      if (!minimumMacosOk && minimumMacosVersion) {
        message = `macOS ${displayMacosVersion(minimumMacosVersion)} or newer is required.`;
        return build();
      }
      const runtime = ensureSunshineMoonlightRuntime(resolvedRemoteRuntime);
      const wasRunning = Boolean(runtime.state);
      const started = wasRunning ? null : yield* runtime.start().pipe(Effect.result);
      if (started && started._tag === "Failure") {
        service = "failed";
        message = "Could not start the Sunshine service for setup verification.";
        return build();
      }
      service = "allowed";
      const setupRes = yield* runtime.checkSetup().pipe(Effect.result);
      if (setupRes._tag === "Success") {
        screenRecording = setupRes.success.screenRecording;
        accessibility = setupRes.success.accessibility;
        displays = setupRes.success.displays;
        guiSession = setupRes.success.guiSession;
        restartRequired = setupRes.success.restartRequired;
        screenRecordingDenied = screenRecording === "blocked";
      } else {
        const cause = setupRes.failure.cause;
        const unavailable = isSunshineApiError(cause) && cause.status === 404;
        const state = unavailable ? "unavailable" : "failed";
        screenRecording = state;
        accessibility = state;
        guiSession = state;
        displays = state;
        message = unavailable
          ? "Update the embedded Sunshine runtime to enable setup verification."
          : "Remote desktop setup check failed.";
      }
      if (!wasRunning && managedRdSessions.size === 0) {
        yield* runtime.stop().pipe(Effect.ignore);
      }
      changed();
      return build();
    },
  );

  const recheckRemoteDesktopScreenRecordingInternal = Effect.fn(
    "OpenBot.extensionsRecheckScreenRecording",
  )(function* () {
    if (needsX11Session || !resolvedRemoteRuntime) {
      return { ok: true as const, denied: screenRecordingDenied };
    }
    const runtime = ensureSunshineMoonlightRuntime(resolvedRemoteRuntime);
    const wasRunning = Boolean(runtime.state);
    if (!wasRunning) {
      const started = yield* runtime.start().pipe(Effect.result);
      if (started._tag === "Failure") {
        return { ok: false as const, denied: screenRecordingDenied };
      }
    }
    screenRecordingDenied = Boolean(runtime.screenCaptureDenied());
    if (!wasRunning && managedRdSessions.size === 0) {
      yield* runtime.stop().pipe(Effect.ignore);
    }
    changed();
    return { ok: true as const, denied: screenRecordingDenied };
  });

  const openRemoteDesktopSetupInternal = Effect.fn("OpenBot.extensionsOpenRdSetup")(function* (
    target: OpenBotRemoteDesktopSetupTarget,
  ) {
    if (runtimePlatform !== "darwin") {
      return {
        ok: false as const,
        message: "Remote desktop setup links are only supported on macOS.",
      };
    }
    const openUrl =
      target === "screen-recording"
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        : target === "accessibility"
          ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
          : null;
    if (openUrl) {
      yield* Effect.try({
        try: () => {
          const child = NodeChildProcess.spawn("open", [openUrl], { stdio: "ignore" });
          child.unref();
        },
        catch: () => undefined,
      }).pipe(Effect.ignore);
      return { ok: true as const, message: `Opened macOS ${target} settings.` };
    }
    const revealPath = resolvedRemoteRuntime?.sunshine ?? sunshineBinaryPath;
    if (!revealPath) {
      return { ok: false as const, message: "Remote desktop binary is not installed." };
    }
    yield* Effect.try({
      try: () => {
        const child = NodeChildProcess.spawn("open", ["-R", revealPath], { stdio: "ignore" });
        child.unref();
      },
      catch: () => undefined,
    }).pipe(Effect.ignore);
    return { ok: true as const, message: `Revealed ${revealPath} in Finder.` };
  });

  const testRemoteDesktopInternal = Effect.fn("OpenBot.extensionsTestRd")(function* (
    sessionId: string,
    testAction: "start" | "status" | "stop",
  ): Effect.fn.Return<OpenBotRemoteDesktopTestStatus, OpenBotChannelError> {
    const trimmed = sessionId.trim();
    if (!managedRdSessions.has(trimmed)) {
      return yield* notFound(`Remote desktop session "${trimmed}" was not found.`);
    }
    if (runtimePlatform !== "darwin" || !sunshineMoonlightRuntime) {
      return yield* refused("Remote desktop interactive test requires the macOS Sunshine runtime.");
    }
    if (testAction === "start") {
      if (managedRdSessions.size !== 1 || displaySwitching || activeTestSessionId) {
        return yield* refused(
          "Close other remote desktop sessions before starting a remote desktop test.",
        );
      }
      activeTestSessionId = trimmed;
      const result = yield* sunshineMoonlightRuntime.test("start").pipe(
        Effect.mapError((err) => {
          activeTestSessionId = null;
          return refused(
            err.cause instanceof Error ? err.cause.message : "Remote desktop test failed to start.",
          );
        }),
      );
      if (!result.active) {
        activeTestSessionId = null;
        return yield* refused("Remote desktop test panel did not become active.");
      }
      return result;
    }
    if (activeTestSessionId !== trimmed) {
      return { active: false, mouse: false, keyboard: false, code: "" };
    }
    const result = yield* sunshineMoonlightRuntime
      .test(testAction)
      .pipe(
        Effect.mapError((err) =>
          refused(err.cause instanceof Error ? err.cause.message : "Remote desktop test failed."),
        ),
      );
    if (testAction === "stop") {
      activeTestSessionId = null;
    }
    return result;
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
      const basicAuth = `Basic ${Buffer.from(`${sunshineCredentials.username}:${sunshineCredentials.password}`).toString("base64")}`;
      const certPath = path.join(remoteDesktopRuntimeDir, "sunshine-cert.pem");
      const hasPinnedCert = yield* fs.exists(certPath).pipe(Effect.orElseSucceed(() => false));
      const payload = encodeJsonUnknown({ pin: trimmedPin });

      if (hasPinnedCert) {
        const ca = yield* Effect.tryPromise({
          try: () => NodeFSP.readFile(certPath),
          catch: () => refused("Could not read pinned Sunshine TLS certificate."),
        });
        const expectedRaw = yield* Effect.try({
          try: () => new NodeCrypto.X509Certificate(ca).raw,
          catch: () => refused("Invalid pinned Sunshine TLS certificate."),
        });
        const statusCode = yield* Effect.callback<number, OpenBotChannelError>((resume) => {
          const req = NodeHttps.request(
            {
              hostname: "127.0.0.1",
              port: remoteDesktop.port,
              path: "/api/pin",
              method: "POST",
              headers: {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(payload)),
                authorization: basicAuth,
              },
              ca,
              checkServerIdentity: (_host: string, cert: NodeTls.PeerCertificate) => {
                if (
                  cert.raw.length === expectedRaw.length &&
                  NodeCrypto.timingSafeEqual(cert.raw, expectedRaw)
                ) {
                  return undefined;
                }
                return new Error(
                  "Sunshine TLS certificate did not match pinned sunshine-cert.pem.",
                );
              },
            },
            (res) => {
              res.resume();
              resume(Effect.succeed(res.statusCode ?? 502));
            },
          );
          req.setTimeout(FETCH_TIMEOUT_MS, () => {
            req.destroy(new Error("Sunshine pairing request timed out."));
          });
          req.once("error", (err) => {
            resume(
              Effect.fail(
                refused(
                  err instanceof Error
                    ? `Could not reach local Sunshine pairing API: ${err.message}`
                    : "Could not reach local Sunshine pairing API.",
                ),
              ),
            );
          });
          req.end(payload);
          return Effect.sync(() => req.destroy());
        });
        if (statusCode < 200 || statusCode >= 300) {
          const message = `Sunshine rejected pairing PIN (HTTP ${statusCode}).`;
          remoteDesktopLastError = message;
          changed();
          return yield* refused(message);
        }
      } else {
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(`https://localhost:${remoteDesktop.port}/api/pin`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: basicAuth,
              },
              body: payload,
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
          env: {
            ...process.env,
            [OPENBOT_AGENT_PROCESS_ENV]: "1",
          },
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

  const listOrphanedProcesses = (agents: readonly BackgroundProcessAgentRef[] = []) =>
    listOrphanedBackgroundProcesses(platform as NodeJS.Platform, agents).pipe(
      Effect.map((list) =>
        list === null
          ? { supported: false as const, processes: [] as OpenBotOrphanedBackgroundProcess[] }
          : { supported: true as const, processes: list },
      ),
    );

  const stopOrphanedProcess = (id: string) =>
    stopOrphanedBackgroundProcess(platform as NodeJS.Platform, id.trim());

  // ── 6. Organizations (Personal / Team / Enterprise) ───────────────────────

  const requireOrgAdmin = (
    org: OpenBotOrganizationSummary | null,
    actor?: OrgActorContext,
  ): Effect.Effect<void, OpenBotChannelError> => {
    if (
      !actor ||
      (actor.actorRole === undefined &&
        (actor.actorMemberId === undefined || actor.actorMemberId.trim().length === 0))
    ) {
      return Effect.fail(
        refused("Admin or owner actor context is required for this organization action."),
      );
    }
    let effectiveRole: OpenBotOrgRole | undefined = actor.actorRole;
    if (actor.actorMemberId !== undefined) {
      const trimmedMemberId = actor.actorMemberId.trim();
      if (!trimmedMemberId) {
        return Effect.fail(refused("Caller is not an active member of this organization."));
      }
      if (org !== null) {
        const caller = org.members.find((m) => m.id === trimmedMemberId);
        if (!caller || caller.disabled === true) {
          return Effect.fail(refused("Caller is not an active member of this organization."));
        }
        effectiveRole = caller.role;
      } else {
        const caller = orgs
          .flatMap((entry) => entry.members)
          .find((m) => m.id === trimmedMemberId && m.disabled !== true);
        if (!caller) {
          return Effect.fail(refused("Caller is not an active organization administrator."));
        }
        effectiveRole = caller.role;
      }
    }
    if (effectiveRole !== "owner" && effectiveRole !== "admin") {
      return Effect.fail(refused("Admin or owner role is required for this organization action."));
    }
    return Effect.void;
  };

  const activeMemberCount = (org: OpenBotOrganizationSummary): number =>
    org.members.filter((m) => m.disabled !== true).length;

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
          let addedKey = false;
          for (const org of orgs) {
            if (!orgHostKeys.has(org.id)) {
              const pair = generateOrgEd25519KeyPair();
              orgHostKeys.set(org.id, {
                orgId: org.id,
                publicKey: pair.publicKey,
                privateKey: pair.privateKey,
                fingerprint: pair.fingerprint,
                createdAt: yield* nowIso(),
                rotatedAt: null,
                rotationCount: 0,
              });
              addedKey = true;
            }
          }
          if (addedKey) {
            yield* persistOrgHostKeys();
          }
          yield* persistOrgs();
          changed();
        }
      }
    }
    return {
      orgs: orgs.map(publicOrgSummary),
      relayConnected,
    };
  });

  const createOrgInternal = Effect.fn("OpenBot.extensionsCreateOrg")(function* (
    input: CreateOrgInput,
  ) {
    yield* requireOrgAdmin(null, input);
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
        if (!orgHostKeys.has(remoteOrg.id)) {
          const pair = generateOrgEd25519KeyPair();
          orgHostKeys.set(remoteOrg.id, {
            orgId: remoteOrg.id,
            publicKey: pair.publicKey,
            privateKey: pair.privateKey,
            fingerprint: pair.fingerprint,
            createdAt: yield* nowIso(),
            rotatedAt: null,
            rotationCount: 0,
          });
          yield* persistOrgHostKeys();
        }
        orgs.push(remoteOrg);
        yield* persistOrgs();
        changed();
        return publicOrgSummary(remoteOrg);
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

    const orgId = yield* nextId("org");
    const pair = generateOrgEd25519KeyPair();
    orgHostKeys.set(orgId, {
      orgId,
      publicKey: pair.publicKey,
      privateKey: pair.privateKey,
      fingerprint: pair.fingerprint,
      createdAt: joinedAt,
      rotatedAt: null,
      rotationCount: 0,
    });
    const created: OpenBotOrganizationSummary = {
      id: orgId,
      slug,
      name,
      edition,
      seatLimit,
      memberCount: members.length,
      role: "owner",
      quotas: { ...quotas },
      relayUrl,
      members,
      hostKeyPublicKey: pair.publicKey,
      hostKeyFingerprint: pair.fingerprint,
      hostKeyRotatedAt: null,
    };
    orgs.push(created);
    yield* persistOrgHostKeys();
    yield* persistOrgs();
    changed();
    return publicOrgSummary(created);
  });

  const updateOrgInternal = Effect.fn("OpenBot.extensionsUpdateOrg")(function* (
    input: UpdateOrgInput,
  ) {
    const index = orgs.findIndex((entry) => entry.id === input.id);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${input.id}" was not found.`);
    yield* requireOrgAdmin(existing, input);

    const nextSeatLimit = input.seatLimit ?? existing.seatLimit;
    if (!Number.isInteger(nextSeatLimit) || nextSeatLimit < 1) {
      return yield* refused("Organization seatLimit must be a positive integer.");
    }
    if (nextSeatLimit < activeMemberCount(existing)) {
      return yield* refused(
        `Cannot reduce seatLimit to ${nextSeatLimit} while organization has ${activeMemberCount(existing)} active members.`,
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
    orgs[index] = updated;
    yield* persistOrgs();
    changed();
    return publicOrgSummary(updated);
  });

  const updateOrgMemberRoleInternal = Effect.fn("OpenBot.extensionsUpdateOrgMemberRole")(
    function* (input: {
      readonly orgId: string;
      readonly memberId: string;
      readonly role: OpenBotOrgRole;
      readonly disabled?: boolean;
      readonly authToken?: string;
      readonly actorRole?: OpenBotOrgRole;
      readonly actorMemberId?: string;
    }) {
      const index = orgs.findIndex((entry) => entry.id === input.orgId);
      const existing = index >= 0 ? orgs[index] : undefined;
      if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
      yield* requireOrgAdmin(existing, input);
      const memberIndex = existing.members.findIndex((m) => m.id === input.memberId);
      const member = memberIndex >= 0 ? existing.members[memberIndex] : undefined;
      if (!member) return yield* notFound(`Member "${input.memberId}" was not found.`);
      if (member.role === "owner") {
        return yield* refused("Cannot change the role or status of the organization owner.");
      }
      if (input.role === "owner") {
        return yield* refused("Cannot assign owner role via member role update.");
      }
      if (
        input.disabled === false &&
        member.disabled === true &&
        activeMemberCount(existing) >= existing.seatLimit
      ) {
        return yield* refused(
          `Organization "${existing.name}" has reached its seat limit (${existing.seatLimit}).`,
        );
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
                body: encodeJsonUnknown({
                  role: input.role,
                  ...(input.disabled !== undefined ? { disabled: input.disabled } : {}),
                }),
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
              },
            ),
          catch: () => refused("Could not reach relay organization service."),
        });
        if (!response.ok) {
          return yield* refused(`Relay rejected member role update (HTTP ${response.status}).`);
        }
      }
      const nextDisabled = input.disabled !== undefined ? input.disabled : member.disabled;
      const updatedMember: OpenBotOrgMember = {
        ...member,
        role: input.role,
        ...(nextDisabled !== undefined ? { disabled: nextDisabled } : {}),
      };
      const nextMembers = existing.members.map((m, idx) =>
        idx === memberIndex ? updatedMember : m,
      );
      orgs[index] = {
        ...existing,
        members: nextMembers,
        memberCount: nextMembers.filter((m) => m.disabled !== true).length,
      };
      if (input.disabled) {
        const revokedAt = yield* nowIso();
        let revokedAny = false;
        orgMemberSessions = orgMemberSessions.map((session) => {
          if (
            session.orgId === existing.id &&
            session.memberId === member.id &&
            session.revokedAt === null
          ) {
            revokedAny = true;
            return { ...session, revokedAt };
          }
          return session;
        });
        if (revokedAny) {
          yield* persistOrgSecurity();
        }
      }
      yield* persistOrgs();
      changed();
      return updatedMember;
    },
  );

  const updateOrgMemberDisabledInternal = Effect.fn("OpenBot.extensionsUpdateOrgMemberDisabled")(
    function* (input: {
      readonly orgId: string;
      readonly memberId: string;
      readonly disabled: boolean;
      readonly authToken?: string;
      readonly actorRole?: OpenBotOrgRole;
      readonly actorMemberId?: string;
    }) {
      const index = orgs.findIndex((entry) => entry.id === input.orgId);
      const existing = index >= 0 ? orgs[index] : undefined;
      if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
      yield* requireOrgAdmin(existing, input);
      const memberIndex = existing.members.findIndex((m) => m.id === input.memberId);
      const member = memberIndex >= 0 ? existing.members[memberIndex] : undefined;
      if (!member) return yield* notFound(`Member "${input.memberId}" was not found.`);
      if (member.role === "owner") {
        return yield* refused("Cannot disable the organization owner.");
      }
      if (
        !input.disabled &&
        member.disabled === true &&
        activeMemberCount(existing) >= existing.seatLimit
      ) {
        return yield* refused(
          `Organization "${existing.name}" has reached its seat limit (${existing.seatLimit}).`,
        );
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
                body: encodeJsonUnknown({ disabled: input.disabled }),
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
              },
            ),
          catch: () => refused("Could not reach relay organization service."),
        });
        if (!response.ok) {
          return yield* refused(`Relay rejected member status update (HTTP ${response.status}).`);
        }
      }
      const updatedMember: OpenBotOrgMember = {
        ...member,
        disabled: input.disabled,
      };
      const nextMembers = existing.members.map((m, idx) =>
        idx === memberIndex ? updatedMember : m,
      );
      orgs[index] = {
        ...existing,
        members: nextMembers,
        memberCount: nextMembers.filter((m) => m.disabled !== true).length,
      };
      if (input.disabled) {
        const revokedAt = yield* nowIso();
        let revokedAny = false;
        orgMemberSessions = orgMemberSessions.map((session) => {
          if (
            session.orgId === existing.id &&
            session.memberId === member.id &&
            session.revokedAt === null
          ) {
            revokedAny = true;
            return { ...session, revokedAt };
          }
          return session;
        });
        if (revokedAny) {
          yield* persistOrgSecurity();
        }
      }
      yield* persistOrgs();
      changed();
      return updatedMember;
    },
  );

  const updateOrgMemberRole = (input: {
    readonly orgId: string;
    readonly memberId: string;
    readonly role: OpenBotOrgRole;
    readonly disabled?: boolean;
    readonly authToken?: string;
    readonly actorRole?: OpenBotOrgRole;
    readonly actorMemberId?: string;
  }) => lock.withPermit(updateOrgMemberRoleInternal(input));

  const updateOrgMemberDisabled = (input: {
    readonly orgId: string;
    readonly memberId: string;
    readonly disabled: boolean;
    readonly authToken?: string;
    readonly actorRole?: OpenBotOrgRole;
    readonly actorMemberId?: string;
  }) => lock.withPermit(updateOrgMemberDisabledInternal(input));

  const addOrgMemberInternal = Effect.fn("OpenBot.extensionsAddOrgMember")(function* (
    input: AddOrgMemberInput,
  ) {
    const index = orgs.findIndex((entry) => entry.id === input.orgId);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
    yield* requireOrgAdmin(existing, input);

    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return yield* refused("A valid member email address is required.");
    }
    if (existing.members.some((member) => member.email.toLowerCase() === email)) {
      return yield* refused(`Member "${email}" is already in organization "${existing.name}".`);
    }
    if (activeMemberCount(existing) >= existing.seatLimit) {
      return yield* refused(
        `Organization "${existing.name}" has reached its seat limit (${existing.seatLimit}).`,
      );
    }

    const role: OpenBotOrgRole = input.role ?? "member";
    const displayName = input.displayName?.trim() || email;

    let relayMemberId: string | null = null;
    let relayJoinedAt: string | null = null;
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
      const responseText = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: () => "",
      }).pipe(Effect.orElseSucceed(() => ""));
      if (responseText) {
        const parsed = yield* Effect.try({
          try: () => parseJsonUnknown(responseText),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        const candidate = isRecord(parsed) && isRecord(parsed.member) ? parsed.member : parsed;
        if (isRecord(candidate)) {
          const remoteId =
            typeof candidate.id === "string" && candidate.id.trim()
              ? candidate.id.trim()
              : typeof candidate.membershipId === "string" && candidate.membershipId.trim()
                ? candidate.membershipId.trim()
                : null;
          if (remoteId) relayMemberId = remoteId;
          const remoteJoined =
            typeof candidate.joinedAt === "string" && candidate.joinedAt.trim()
              ? candidate.joinedAt.trim()
              : typeof candidate.createdAt === "string" && candidate.createdAt.trim()
                ? candidate.createdAt.trim()
                : null;
          if (remoteJoined) relayJoinedAt = remoteJoined;
        }
      }
    }

    const member: OpenBotOrgMember = {
      id: relayMemberId ?? (yield* nextId("member")),
      email,
      displayName,
      role,
      joinedAt: relayJoinedAt ?? (yield* nowIso()),
    };
    const nextMembers = [...existing.members, member];
    const updated: OpenBotOrganizationSummary = {
      ...existing,
      members: nextMembers,
      memberCount: nextMembers.filter((m) => m.disabled !== true).length,
    };
    orgs[index] = updated;
    orgs[index] = updated;
    yield* persistOrgs();
    changed();
    return publicOrgSummary(updated);
  });

  const removeOrgMemberInternal = Effect.fn("OpenBot.extensionsRemoveOrgMember")(function* (
    orgId: string,
    memberId: string,
    authToken?: string,
    actor?: OrgActorContext,
  ) {
    const index = orgs.findIndex((entry) => entry.id === orgId);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${orgId}" was not found.`);
    yield* requireOrgAdmin(existing, actor);

    const memberIndex = existing.members.findIndex((member) => member.id === memberId);
    const targetMember = memberIndex >= 0 ? existing.members[memberIndex] : undefined;
    if (!targetMember) {
      return yield* notFound(`Member "${memberId}" was not found in organization "${orgId}".`);
    }
    if (targetMember.role === "owner") {
      return yield* refused("Cannot remove the organization owner.");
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
      memberCount: nextMembers.filter((m) => m.disabled !== true).length,
    };
    orgs[index] = updated;
    const revokedAt = yield* nowIso();
    let revokedAny = false;
    orgMemberSessions = orgMemberSessions.map((session) => {
      if (
        session.orgId === existing.id &&
        session.memberId === memberId &&
        session.revokedAt === null
      ) {
        revokedAny = true;
        return { ...session, revokedAt };
      }
      return session;
    });
    if (revokedAny) {
      yield* persistOrgSecurity();
    }
    yield* persistOrgs();
    changed();
    return publicOrgSummary(updated);
  });

  const ensureOrgHostKeyInternal = Effect.fn("OpenBot.extensionsEnsureOrgHostKey")(function* (
    orgId: string,
  ) {
    const existingKey = orgHostKeys.get(orgId);
    if (existingKey) return existingKey;
    const pair = generateOrgEd25519KeyPair();
    const created: StoredOrgHostKeyEntry = {
      orgId,
      publicKey: pair.publicKey,
      privateKey: pair.privateKey,
      fingerprint: pair.fingerprint,
      createdAt: yield* nowIso(),
      rotatedAt: null,
      rotationCount: 0,
    };
    orgHostKeys.set(orgId, created);
    yield* persistOrgHostKeys();
    return created;
  });

  const rotateOrgHostKeyInternal = Effect.fn("OpenBot.extensionsRotateOrgHostKey")(function* (
    input: RotateOrgHostKeyInput,
  ) {
    const index = orgs.findIndex((entry) => entry.id === input.orgId);
    const existing = index >= 0 ? orgs[index] : undefined;
    if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
    yield* requireOrgAdmin(existing, input);

    const previous = yield* ensureOrgHostKeyInternal(existing.id);
    const nextPair = generateOrgEd25519KeyPair();
    const issuedAt = clock.currentTimeMillisUnsafe();
    const rotatedAt = DateTime.formatIso(DateTime.makeUnsafe(issuedAt));
    const statement = orgHostKeyHandoverStatement({
      hostId: existing.id,
      issuedAt,
      previousPublicKey: previous.publicKey,
      publicKey: nextPair.publicKey,
    });
    const message = Buffer.from(statement, "utf8");
    const handover: OpenBotOrgHostKeyHandover = {
      hostId: existing.id,
      issuedAt,
      previousPublicKey: previous.publicKey,
      publicKey: nextPair.publicKey,
      previousSignature: NodeCrypto.sign(null, message, previous.privateKey).toString("base64url"),
      signature: NodeCrypto.sign(null, message, nextPair.privateKey).toString("base64url"),
    };
    const nextEntry: StoredOrgHostKeyEntry = {
      orgId: existing.id,
      publicKey: nextPair.publicKey,
      privateKey: nextPair.privateKey,
      fingerprint: nextPair.fingerprint,
      createdAt: previous.createdAt,
      rotatedAt,
      rotationCount: previous.rotationCount + 1,
    };
    orgHostKeys.set(existing.id, nextEntry);
    orgs[index] = {
      ...existing,
      hostKeyPublicKey: nextEntry.publicKey,
      hostKeyFingerprint: nextEntry.fingerprint,
      hostKeyRotatedAt: nextEntry.rotatedAt,
    };
    yield* persistOrgHostKeys().pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          orgHostKeys.set(existing.id, previous);
          orgs[index] = existing;
        }),
      ),
    );
    yield* persistOrgs();
    changed();

    const hostKey: OpenBotOrgHostKeySummary = {
      publicKey: nextEntry.publicKey,
      fingerprint: nextEntry.fingerprint,
      createdAt: nextEntry.createdAt,
      rotatedAt: nextEntry.rotatedAt,
      rotationCount: nextEntry.rotationCount,
    };
    return { orgId: existing.id, hostKey, handover };
  });

  const createOrgInviteInternal = Effect.fn("OpenBot.extensionsCreateOrgInvite")(function* (
    input: CreateOrgInviteInput,
  ) {
    const existing = orgs.find((entry) => entry.id === input.orgId);
    if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
    yield* requireOrgAdmin(existing, input);

    const role: OpenBotOrgRole = input.role ?? "member";
    if (role === "owner") {
      return yield* refused("Cannot create an organization invite with the owner role.");
    }
    const permanent = input.permanent === true;
    const rawEmail = input.email?.trim() ?? "";
    const email = rawEmail.length > 0 ? rawEmail.toLowerCase() : null;
    if (email !== null && !email.includes("@")) {
      return yield* refused("A valid email address is required when restricting an invite.");
    }
    if (permanent && email !== null) {
      return yield* refused("Permanent organization invites cannot be bound to a single email.");
    }

    const maxUses: number | null =
      input.maxUses !== undefined ? input.maxUses : permanent ? null : 1;
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
      return yield* refused("Invite maxUses must be a positive integer or null.");
    }

    const nowMs = clock.currentTimeMillisUnsafe();
    const expiresInMs = permanent
      ? ORG_PERMANENT_INVITE_TTL_MS
      : (input.expiresInMs ?? ORG_INVITE_DEFAULT_TTL_MS);
    if (
      !Number.isFinite(expiresInMs) ||
      expiresInMs <= 0 ||
      (!permanent && expiresInMs > ORG_INVITE_MAX_TTL_MS)
    ) {
      return yield* refused(
        `Invite expiresInMs must be between 1ms and ${ORG_INVITE_MAX_TTL_MS}ms.`,
      );
    }

    const orgSpecificInvites = orgInvites.filter((invite) => invite.orgId === existing.id);
    if (permanent) {
      const activePermanent = orgSpecificInvites.filter(
        (invite) => invite.permanent && invite.revokedAt === null,
      ).length;
      if (activePermanent >= ORG_MAX_PERMANENT_INVITES) {
        return yield* refused(
          `Organization "${existing.name}" has reached the maximum of ${ORG_MAX_PERMANENT_INVITES} permanent invites.`,
        );
      }
    } else {
      const activeStandard = orgSpecificInvites.filter(
        (invite) =>
          !invite.permanent &&
          invite.revokedAt === null &&
          invite.usedAt === null &&
          Date.parse(invite.expiresAt) > nowMs,
      ).length;
      if (activeStandard >= ORG_MAX_ACTIVE_INVITES) {
        return yield* refused(
          `Organization "${existing.name}" has reached the maximum of ${ORG_MAX_ACTIVE_INVITES} active invites.`,
        );
      }
    }

    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const expiresAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + expiresInMs));
    const stored: StoredOrgInviteEntry = {
      id: yield* nextId("org_inv"),
      orgId: existing.id,
      tokenHash: hashOrgSecretToken(token),
      role,
      email,
      createdAt,
      expiresAt,
      maxUses,
      useCount: 0,
      permanent,
      usedAt: null,
      revokedAt: null,
    };
    orgInvites.push(stored);
    yield* persistOrgSecurity();
    changed();
    return { invite: publicOrgInvite(stored), token };
  });

  const revokeOrgInviteInternal = Effect.fn("OpenBot.extensionsRevokeOrgInvite")(function* (
    input: RevokeOrgInviteInput,
  ) {
    const existing = orgs.find((entry) => entry.id === input.orgId);
    if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
    yield* requireOrgAdmin(existing, input);

    const inviteIndex = orgInvites.findIndex(
      (invite) => invite.orgId === existing.id && invite.id === input.inviteId,
    );
    const invite = inviteIndex >= 0 ? orgInvites[inviteIndex] : undefined;
    if (!invite) {
      return yield* notFound(
        `Invite "${input.inviteId}" was not found in organization "${existing.id}".`,
      );
    }
    if (invite.revokedAt === null) {
      orgInvites[inviteIndex] = { ...invite, revokedAt: yield* nowIso() };
      yield* persistOrgSecurity();
      changed();
    }
  });

  const issueMemberSession = Effect.fn("OpenBot.extensionsIssueMemberSession")(function* (
    orgId: string,
    member: OpenBotOrgMember,
  ) {
    const nowMs = clock.currentTimeMillisUnsafe();
    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const expiresAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + ORG_SESSION_TTL_MS));

    // Prune expired sessions for this member and cap active sessions per member.
    const memberActive = orgMemberSessions
      .filter(
        (session) =>
          session.orgId === orgId &&
          session.memberId === member.id &&
          session.revokedAt === null &&
          Date.parse(session.expiresAt) > nowMs,
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
    const excess = memberActive.length - ORG_MAX_SESSIONS_PER_MEMBER + 1;
    if (excess > 0) {
      const evictedIds = new Set(memberActive.slice(0, excess).map((session) => session.id));
      orgMemberSessions = orgMemberSessions.filter((session) => !evictedIds.has(session.id));
    }

    const sessionToken = NodeCrypto.randomBytes(32).toString("base64url");
    const stored: StoredOrgMemberSessionEntry = {
      id: yield* nextId("org_sess"),
      orgId,
      memberId: member.id,
      tokenHash: hashOrgSecretToken(sessionToken),
      createdAt,
      expiresAt,
      lastSeenAt: createdAt,
      revokedAt: null,
    };
    orgMemberSessions.push(stored);
    return { session: publicOrgMemberSession(stored, member), sessionToken };
  });

  const redeemOrgInviteInternal = Effect.fn("OpenBot.extensionsRedeemOrgInvite")(function* (
    input: RedeemOrgInviteInput,
  ) {
    const token = input.token.trim();
    if (!token) return yield* refused("An invite token is required.");
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return yield* refused("A valid email address is required to redeem an invite.");
    }
    const nowMs = clock.currentTimeMillisUnsafe();
    const tokenHash = hashOrgSecretToken(token);
    const inviteIndex = orgInvites.findIndex(
      (candidate) =>
        (input.orgId === undefined || candidate.orgId === input.orgId) &&
        safeOrgHashEqual(candidate.tokenHash, tokenHash),
    );
    const invite = inviteIndex >= 0 ? orgInvites[inviteIndex] : undefined;
    if (!invite) {
      return yield* refused("Organization invite token is invalid.");
    }
    if (invite.revokedAt !== null) {
      return yield* refused("Organization invite has been revoked.");
    }
    if (Date.parse(invite.expiresAt) <= nowMs) {
      return yield* refused("Organization invite has expired.");
    }
    if (invite.maxUses !== null && invite.useCount >= invite.maxUses) {
      return yield* refused("Organization invite has reached its maximum number of uses.");
    }
    if (invite.email !== null && invite.email !== email) {
      return yield* refused("Organization invite is restricted to a different email address.");
    }

    const orgIndex = orgs.findIndex((entry) => entry.id === invite.orgId);
    const existingOrg = orgIndex >= 0 ? orgs[orgIndex] : undefined;
    if (!existingOrg) {
      return yield* notFound(`Organization "${invite.orgId}" was not found.`);
    }

    const displayName = input.displayName?.trim() || email;
    const nowString = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const existingMemberIndex = existingOrg.members.findIndex(
      (member) => member.email.toLowerCase() === email,
    );
    let member: OpenBotOrgMember;
    let nextMembers: OpenBotOrgMember[];
    if (existingMemberIndex >= 0) {
      const existingMember = existingOrg.members[existingMemberIndex]!;
      if (existingMember.disabled === true) {
        return yield* refused("This organization member account is disabled.");
      }
      member = {
        ...existingMember,
        ...(input.displayName?.trim() ? { displayName } : {}),
      };
      nextMembers = existingOrg.members.map((entry, idx) =>
        idx === existingMemberIndex ? member : entry,
      );
    } else {
      if (activeMemberCount(existingOrg) >= existingOrg.seatLimit) {
        return yield* refused(
          `Organization "${existingOrg.name}" has reached its seat limit (${existingOrg.seatLimit}).`,
        );
      }
      member = {
        id: yield* nextId("member"),
        email,
        displayName,
        role: invite.role,
        joinedAt: nowString,
      };
      nextMembers = [...existingOrg.members, member];
    }

    const nextUseCount = invite.useCount + 1;
    const exhausted = invite.maxUses !== null && nextUseCount >= invite.maxUses;
    orgInvites[inviteIndex] = {
      ...invite,
      useCount: nextUseCount,
      usedAt: exhausted ? nowString : invite.usedAt,
    };

    orgs[orgIndex] = {
      ...existingOrg,
      members: nextMembers,
      memberCount: nextMembers.filter((m) => m.disabled !== true).length,
    };

    const issued = yield* issueMemberSession(existingOrg.id, member);
    yield* persistOrgs();
    yield* persistOrgSecurity();
    changed();
    return {
      orgId: existingOrg.id,
      member,
      session: issued.session,
      sessionToken: issued.sessionToken,
    };
  });

  const listOrgMemberSessionsInternal = Effect.fn("OpenBot.extensionsListOrgMemberSessions")(
    function* (input: ListOrgMemberSessionsInput) {
      const existing = orgs.find((entry) => entry.id === input.orgId);
      if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);
      yield* requireOrgAdmin(existing, input);

      const nowMs = clock.currentTimeMillisUnsafe();
      const memberById = new Map(existing.members.map((member) => [member.id, member] as const));
      const sessions = orgMemberSessions
        .filter(
          (session) =>
            session.orgId === existing.id &&
            session.revokedAt === null &&
            Date.parse(session.expiresAt) > nowMs &&
            (input.memberId === undefined || session.memberId === input.memberId),
        )
        .map((session) => publicOrgMemberSession(session, memberById.get(session.memberId)))
        .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
      return { orgId: existing.id, sessions };
    },
  );

  const revokeOrgMemberSessionInternal = Effect.fn("OpenBot.extensionsRevokeOrgMemberSession")(
    function* (input: RevokeOrgMemberSessionInput) {
      const existing = orgs.find((entry) => entry.id === input.orgId);
      if (!existing) return yield* notFound(`Organization "${input.orgId}" was not found.`);

      const sessionIndex = orgMemberSessions.findIndex(
        (session) => session.orgId === existing.id && session.id === input.sessionId,
      );
      const targetSession = sessionIndex >= 0 ? orgMemberSessions[sessionIndex] : undefined;
      if (!targetSession) {
        yield* requireOrgAdmin(existing, input);
        return yield* notFound(
          `Session "${input.sessionId}" was not found in organization "${existing.id}".`,
        );
      }

      const selfRevoke =
        input.actorMemberId !== undefined &&
        input.actorMemberId.trim() === targetSession.memberId &&
        existing.members.some(
          (member) => member.id === targetSession.memberId && member.disabled !== true,
        );
      if (!selfRevoke) {
        yield* requireOrgAdmin(existing, input);
      }

      if (targetSession.revokedAt === null) {
        orgMemberSessions[sessionIndex] = { ...targetSession, revokedAt: yield* nowIso() };
        yield* persistOrgSecurity();
        changed();
      }
    },
  );

  const validateOrgMemberSession = (
    token: string,
    orgId?: string,
  ): {
    readonly orgId: string;
    readonly member: OpenBotOrgMember;
    readonly session: OpenBotOrgMemberSession;
  } | null => {
    const trimmed = token.trim();
    if (!trimmed) return null;
    const nowMs = clock.currentTimeMillisUnsafe();
    const tokenHash = hashOrgSecretToken(trimmed);
    const sessionIndex = orgMemberSessions.findIndex(
      (candidate) =>
        (orgId === undefined || candidate.orgId === orgId) &&
        candidate.revokedAt === null &&
        Date.parse(candidate.expiresAt) > nowMs &&
        safeOrgHashEqual(candidate.tokenHash, tokenHash),
    );
    if (sessionIndex < 0) return null;
    const stored = orgMemberSessions[sessionIndex]!;
    const org = orgs.find((entry) => entry.id === stored.orgId);
    if (!org) return null;
    const member = org.members.find((entry) => entry.id === stored.memberId && !entry.disabled);
    if (!member) return null;
    const updatedLastSeen = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const nextStored: StoredOrgMemberSessionEntry = { ...stored, lastSeenAt: updatedLastSeen };
    orgMemberSessions[sessionIndex] = nextStored;
    return {
      orgId: org.id,
      member: { ...member },
      session: publicOrgMemberSession(nextStored, member),
    };
  };

  // ── Shutdown finalizers ───────────────────────────────────────────────────

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      unsubscribeNearWallet();
      yield* nearWalletService.dispose().pipe(Effect.ignore);
      for (const sessionId of Array.from(managedRdSessions.keys())) {
        yield* teardownManagedRdSession(sessionId, "session_revoked").pipe(Effect.ignore);
      }
      for (const approval of Array.from(pendingSiteApprovals.values())) {
        approval.resolve(false);
      }
      pendingSiteApprovals.clear();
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
  const createRemoteSession = (serverId?: string, publicHttpBaseUrl?: string) =>
    lock.withPermit(createRemoteSessionInternal(serverId, publicHttpBaseUrl));
  const closeRemoteSession = (sessionId: string) =>
    lock.withPermit(closeRemoteSessionInternal(sessionId));
  const selectRemoteDisplay = (displayId: string, serverId?: string) =>
    lock.withPermit(selectRemoteDisplayInternal(displayId, serverId));
  const checkRemoteDesktopSetup = () => lock.withPermit(checkRemoteDesktopSetupInternal());
  const recheckRemoteDesktopScreenRecording = () =>
    lock.withPermit(recheckRemoteDesktopScreenRecordingInternal());
  const openRemoteDesktopSetup = (target: OpenBotRemoteDesktopSetupTarget) =>
    lock.withPermit(openRemoteDesktopSetupInternal(target));
  const testRemoteDesktop = (sessionId: string, testAction: "start" | "status" | "stop") =>
    lock.withPermit(testRemoteDesktopInternal(sessionId, testAction));

  const startProcess = (input: StartProcessInput) => lock.withPermit(startProcessInternal(input));
  const stopProcess = (id: string) => lock.withPermit(stopProcessInternal(id));
  const removeProcess = (id: string) => lock.withPermit(removeProcessInternal(id));

  const listOrgs = (authToken?: string) => lock.withPermit(listOrgsInternal(authToken));
  const createOrg = (input: CreateOrgInput) => lock.withPermit(createOrgInternal(input));
  const updateOrg = (input: UpdateOrgInput) => lock.withPermit(updateOrgInternal(input));
  const addOrgMember = (input: AddOrgMemberInput) => lock.withPermit(addOrgMemberInternal(input));
  const removeOrgMember = (
    orgId: string,
    memberId: string,
    authToken?: string,
    actor?: OrgActorContext,
  ) => lock.withPermit(removeOrgMemberInternal(orgId, memberId, authToken, actor));
  const rotateOrgHostKey = (input: RotateOrgHostKeyInput) =>
    lock.withPermit(rotateOrgHostKeyInternal(input));
  const createOrgInvite = (input: CreateOrgInviteInput) =>
    lock.withPermit(createOrgInviteInternal(input));
  const revokeOrgInvite = (input: RevokeOrgInviteInput) =>
    lock.withPermit(revokeOrgInviteInternal(input));
  const redeemOrgInvite = (input: RedeemOrgInviteInput) =>
    lock.withPermit(redeemOrgInviteInternal(input));
  const listOrgMemberSessions = (input: ListOrgMemberSessionsInput) =>
    lock.withPermit(listOrgMemberSessionsInternal(input));
  const revokeOrgMemberSession = (input: RevokeOrgMemberSessionInput) =>
    lock.withPermit(revokeOrgMemberSessionInternal(input));

  const action = Effect.fn("OpenBot.extensionsAction")(function* (
    input: OpenBotExtensionsAction,
  ): Effect.fn.Return<OpenBotExtensionsResult, OpenBotChannelError> {
    switch (input._tag) {
      case "getSnapshot":
        triggerThrottledNearRefresh();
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
          ...(input.spaFallback !== undefined ? { spaFallback: input.spaFallback } : {}),
          files: input.files,
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
        });
        return { _tag: "sitePublished" as const, site, snapshot: snapshot() };
      }
      case "deleteSite": {
        yield* deleteSite(input.slug, input.authToken);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "respondHostedSiteApproval": {
        const handled = respondHostedSiteApproval(input.id, input.approved);
        if (!handled) {
          return yield* notFound(`No pending hosted site approval "${input.id}".`);
        }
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
        const created = yield* createRemoteSession(input.serverId, input.publicHttpBaseUrl);
        return {
          _tag: "remoteSessionCreated" as const,
          session: created.createdSession,
          snapshot: snapshot(),
        };
      }
      case "closeRemoteSession": {
        yield* closeRemoteSession(input.sessionId);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "selectRemoteDisplay": {
        yield* selectRemoteDisplay(input.displayId, input.serverId);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "checkRemoteDesktopSetup": {
        const status = yield* checkRemoteDesktopSetup();
        return { _tag: "remoteDesktopSetup" as const, status, snapshot: snapshot() };
      }
      case "recheckRemoteDesktopScreenRecording": {
        const res = yield* recheckRemoteDesktopScreenRecording();
        return {
          _tag: "ok" as const,
          ok: res.ok,
          message: res.denied
            ? MACOS_SCREEN_RECORDING_ERROR
            : "Screen recording permission verified.",
          snapshot: snapshot(),
        };
      }
      case "openRemoteDesktopSetup": {
        const res = yield* openRemoteDesktopSetup(input.target);
        return { _tag: "ok" as const, ok: res.ok, message: res.message, snapshot: snapshot() };
      }
      case "testRemoteDesktop": {
        const status = yield* testRemoteDesktop(input.sessionId, input.action);
        return { _tag: "remoteDesktopTest" as const, status, snapshot: snapshot() };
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
      case "listOrphanedProcesses": {
        const res = yield* listOrphanedProcesses(options?.listAgents?.());
        return { _tag: "orphanedProcesses" as const, ...res };
      }
      case "stopOrphanedProcess": {
        yield* stopOrphanedProcess(input.id);
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "listOrgs": {
        const res = yield* listOrgs(input.authToken);
        return { _tag: "orgs" as const, ...res };
      }
      case "createOrg": {
        const viewer = yield* ChannelViewer;
        yield* createOrg({
          name: input.name,
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
          ...(input.edition !== undefined ? { edition: input.edition } : {}),
          ...(input.seatLimit !== undefined ? { seatLimit: input.seatLimit } : {}),
          ...(input.ownerEmail !== undefined ? { ownerEmail: input.ownerEmail } : {}),
          ...(input.ownerName !== undefined ? { ownerName: input.ownerName } : {}),
          ...(input.quotas !== undefined ? { quotas: input.quotas } : {}),
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
          ...(viewer.admin ? { actorRole: "owner" as const } : {}),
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
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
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
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "updateOrgMemberRole": {
        yield* updateOrgMemberRole({
          orgId: input.orgId,
          memberId: input.memberId,
          role: input.role,
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "updateOrgMemberDisabled": {
        yield* updateOrgMemberDisabled({
          orgId: input.orgId,
          memberId: input.memberId,
          disabled: input.disabled,
          ...(input.authToken !== undefined ? { authToken: input.authToken } : {}),
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "removeOrgMember": {
        yield* removeOrgMember(input.orgId, input.memberId, input.authToken, {
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "rotateOrgHostKey": {
        const res = yield* rotateOrgHostKey({
          orgId: input.orgId,
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "orgHostKeyRotated" as const, ...res, snapshot: snapshot() };
      }
      case "createOrgInvite": {
        const res = yield* createOrgInvite({
          orgId: input.orgId,
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.expiresInMs !== undefined ? { expiresInMs: input.expiresInMs } : {}),
          ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
          ...(input.permanent !== undefined ? { permanent: input.permanent } : {}),
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "orgInviteCreated" as const, ...res, snapshot: snapshot() };
      }
      case "revokeOrgInvite": {
        yield* revokeOrgInvite({
          orgId: input.orgId,
          inviteId: input.inviteId,
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
      case "redeemOrgInvite": {
        const res = yield* redeemOrgInvite({
          ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
          token: input.token,
          email: input.email,
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        });
        return { _tag: "orgInviteRedeemed" as const, ...res, snapshot: snapshot() };
      }
      case "listOrgMemberSessions": {
        const res = yield* listOrgMemberSessions({
          orgId: input.orgId,
          ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "orgMemberSessions" as const, ...res };
      }
      case "revokeOrgMemberSession": {
        yield* revokeOrgMemberSession({
          orgId: input.orgId,
          sessionId: input.sessionId,
          ...(input.actorRole !== undefined ? { actorRole: input.actorRole } : {}),
          ...(input.actorMemberId !== undefined ? { actorMemberId: input.actorMemberId } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }
    }
  });

  return {
    snapshot,
    action,
    listCatalog,
    queuePendingPluginListing,
    takePendingPluginListing,
    installPlugin,
    setPluginEnabled,
    uninstallPlugin,
    publishPlugin,
    publishSite,
    deleteSite,
    readSiteFile,
    siteVisibility,
    siteRequiresAuth,
    checkSiteAccess,
    prepareHostedSiteFromDirectory,
    needsHostedSiteApproval,
    setHostedSiteApprovalRequired,
    requestHostedSiteApproval,
    respondHostedSiteApproval,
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
    rememberRelayedNearSignature,
    handleNearSignatureCallback,
    disconnectNearWallet,
    configureRemoteDesktop,
    startRemoteDesktop,
    stopRemoteDesktop,
    pairRemoteDesktop,
    createRemoteSession,
    closeRemoteSession,
    selectRemoteDisplay,
    checkRemoteDesktopSetup,
    recheckRemoteDesktopScreenRecording,
    openRemoteDesktopSetup,
    testRemoteDesktop,
    ensureRemoteDesktopProxy,
    bindRemoteDesktopRouter(resolveOrigin: () => string | null): void {
      boundRdOriginResolver = resolveOrigin;
    },
    handleRemoteDesktopHttpRequest,
    resolveRemoteDesktopStreamUpgrade,
    startProcess,
    stopProcess,
    listProcesses,
    readProcessLogs,
    removeProcess,
    listOrphanedProcesses,
    stopOrphanedProcess,
    listOrgs,
    createOrg,
    updateOrg,
    addOrgMember,
    updateOrgMemberRole,
    updateOrgMemberDisabled,
    removeOrgMember,
    rotateOrgHostKey,
    createOrgInvite,
    revokeOrgInvite,
    redeemOrgInvite,
    listOrgMemberSessions,
    revokeOrgMemberSession,
    validateOrgMemberSession,
  };
});
