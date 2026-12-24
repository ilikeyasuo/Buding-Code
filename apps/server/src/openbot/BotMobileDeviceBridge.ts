// oxlint-disable effecttsgo/node-builtin-import -- Constant-time digest comparison requires node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import {
  decodeHealthReadAnswer,
  decodeHealthWriteAnswer,
  decodeSharedLocationAnswer,
  HEALTH_LIMITS,
  HEALTH_UNITS,
  HEALTH_WRITE_RANGES,
  healthReadValueCount,
  isHealthRangeType,
  isHealthTotalType,
  isHealthWritableQuantityType,
  parseHealthReadAnswer,
  parseHealthRequest,
  parseHostedServerName,
  SHARED_LOCATION_ACCURACY_LIMIT,
  type HealthInterval,
  type HealthReadAnswer,
  type HealthReadRequest,
  type HealthType,
  type HealthUnit,
  type HealthWorkoutActivity,
  type HealthWriteEntry,
  type HealthWriteRequest,
  type HealthWriteResult,
  type OpenBotHealthReadSpec,
  type OpenBotHealthWriteEntry,
  type OpenBotHealthWriteSample,
  type OpenBotHealthWriteSpec,
  type OpenBotMobileBridgeAction,
  type OpenBotMobileBridgeRequest,
  type OpenBotMobileBridgeResult,
  type OpenBotMobileBridgeSnapshot,
  type OpenBotMobileLocationPayload,
} from "@t3tools/contracts/openbotMobileBridge";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export const OPENBOT_MOBILE_BRIDGE_INSTALL_PATH = "/api/openbot/mobile-bridge/install";
export const OPENBOT_MOBILE_BRIDGE_REDEEM_PATH = "/api/openbot/mobile-bridge/install/redeem";
const INSTALL_TOKENS_FILE = "openbot-mobile-install-tokens.json";

export const LOCATION_USE =
  "Use it only for this request. Do not repeat the coordinates unless the user asks, and do not save them to memory, files, or messages.";

export const HEALTH_READ_USE =
  "A missing type has no data or no read access: Apple Health does not say which. Use the data for this request only. Do not save it to memory, files or messages unless the user asks.";

const HEALTH_WRITE_NEXT =
  "denied: the user did not allow OpenBot to save this type in Apple Health. Tell the user which entries were not saved.";

export const SERVER_INSTALL_NEXT =
  'Run the command on the server over SSH, as one command, and wait for it to end. Send it to the shell of the server on standard input (for example `ssh <user@host> bash -s` with the command as input), not as an argument of ssh: other users of the server can see arguments. Do not show the command to the user or save it: it works once and signs a computer in to the user\'s account. When it ends with "OpenBot is connected to your account.", tell the user in one short sentence that the server is installed; the card in the chat shows when it connects. When it fails, show the user the last lines of the output without the command. When it says that the server is signed in to an account, do not run `openbot logout`: ask the user. The computer that you run on is already connected, and `openbot logout` there stops this OpenBot. A new command needs this tool again.';

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const shellQuoteSingle = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const sha256Hex = (value: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Hex.encode(new Uint8Array(digest));
  });
const constantTimeHexEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  return NodeCrypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
};
const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const MAX_PENDING_MOBILE_REQUESTS = 50;
const DEFAULT_INSTALL_TTL_MINUTES = 15;
const TURN_BOUND_DISPLAY_TTL_MS = 24 * 60 * 60_000;

export type HealthRow =
  | { readonly date: string; readonly sum: number }
  | { readonly date: string; readonly average: number; readonly min: number; readonly max: number }
  | {
      readonly date: string;
      readonly asleep: number;
      readonly inBed: number;
      readonly awake: number;
      readonly core: number;
      readonly deep: number;
      readonly rem: number;
    };

export interface HealthSeriesResult {
  readonly unit: HealthUnit;
  readonly values: readonly HealthRow[];
  readonly latest?: { readonly value: number; readonly at: string };
}

export interface HealthWorkoutRow {
  readonly activity: HealthWorkoutActivity;
  readonly start: string;
  readonly minutes: number;
  readonly energyKcal?: number;
  readonly distanceMeters?: number;
}

export type HealthReadData = Partial<
  Record<Exclude<HealthType, "workouts">, HealthSeriesResult>
> & {
  workouts?: { readonly list: readonly HealthWorkoutRow[]; readonly more?: true };
};

export interface HealthWriteEntryStatus {
  readonly type: HealthType;
  readonly status: HealthWriteResult | undefined;
}

export type MobileBridgeOutcome =
  | {
      readonly status: "shared";
      readonly location?: OpenBotMobileLocationPayload;
      readonly latitude?: number;
      readonly longitude?: number;
      readonly accuracyMeters?: number | null;
      readonly capturedAt?: string;
      readonly place?: string;
      readonly healthData?: unknown;
      readonly timeZone?: string;
      readonly interval?: HealthInterval;
      readonly start?: string;
      readonly end?: string;
      readonly data?: HealthReadData;
      readonly text?: string;
      readonly noData?: readonly string[];
      readonly next: string;
    }
  | {
      readonly status: "saved";
      readonly savedCount: number;
      readonly entries: readonly HealthWriteEntryStatus[];
      readonly next: string;
    }
  | {
      readonly status: "notSaved";
      readonly text: string;
      readonly next: string;
    }
  | {
      readonly status: "declined";
      readonly reason?: string;
      readonly next: string;
    }
  | {
      readonly status: "expired";
    };

export interface MobileBridgeViewer {
  readonly id: string;
  readonly admin?: boolean;
}

interface PendingMobileEntry {
  readonly request: OpenBotMobileBridgeRequest;
  readonly viewerId: string | null;
  readonly turnId: string | null;
  readonly healthReadRequest: HealthReadRequest | null;
  readonly healthWriteRequest: HealthWriteRequest | null;
  readonly deferred: Deferred.Deferred<MobileBridgeOutcome>;
}

interface StoredInstallToken {
  readonly id: string;
  readonly digest: string;
  readonly label: string | null;
  readonly hostName: string | null;
  readonly createdAt: string;
  readonly expiresAtMs: number;
  used: boolean;
}

export interface BotMobileDeviceBridgeOptions {
  readonly stateDir?: string;
  readonly installBaseUrl?: string;
  readonly resolveInstallBaseUrl?: () => Effect.Effect<string> | string;
  readonly registerSecret?: (value: string) => void;
}

const isLoopbackUrl = (rawUrl: string): boolean => {
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1");
  return host === "localhost" || host === "::1" || host === "127.0.0.1" || host.startsWith("127.");
};

const normalizeExplicitInstallBaseUrl = (
  raw: string,
): Effect.Effect<string, OpenBotChannelError> => {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  const parsed = URL.parse(trimmed);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return Effect.fail(refused("installBaseUrl must be an http:// or https:// URL."));
  }
  return Effect.succeed(trimmed);
};

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

const parseStoredInstallTokens = (raw: string, nowMs: number): Map<string, StoredInstallToken> => {
  const out = new Map<string, StoredInstallToken>();
  let parsed: unknown;
  try {
    parsed = decodeUnknownJson(raw);
  } catch {
    return out;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tokens)) {
    return out;
  }
  for (const item of parsed.tokens) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.digest !== "string" ||
      typeof item.createdAt !== "string" ||
      typeof item.expiresAtMs !== "number" ||
      !Number.isFinite(item.expiresAtMs)
    ) {
      continue;
    }
    const used = item.used === true;
    if (used || item.expiresAtMs <= nowMs) continue;
    out.set(item.id, {
      id: item.id,
      digest: item.digest,
      label: typeof item.label === "string" ? item.label : null,
      hostName: typeof item.hostName === "string" ? item.hostName : null,
      createdAt: item.createdAt,
      expiresAtMs: item.expiresAtMs,
      used,
    });
  }
  return out;
};

const formatOriginFromServerConfig = (config: {
  readonly host: string | undefined;
  readonly port: number;
}): string => {
  const rawHost = config.host?.trim();
  const host =
    !rawHost || rawHost === "0.0.0.0" || rawHost === "::"
      ? "127.0.0.1"
      : rawHost.includes(":") && !rawHost.startsWith("[")
        ? `[${rawHost}]`
        : rawHost;
  return `http://${host}:${config.port}`;
};

const renderMobileBridgeInstallScript = (origin: string): string => {
  const normalizedOrigin = origin.replace(/\/+$/u, "");
  const redeemUrl = `${normalizedOrigin}${OPENBOT_MOBILE_BRIDGE_REDEEM_PATH}`;
  const isHttps = normalizedOrigin.toLowerCase().startsWith("https://");
  const curlProtoFlags = isHttps
    ? "--proto '=https' --proto-redir '=https' --tlsv1.2"
    : "--proto '=http,https' --proto-redir '=http,https'";
  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "export LC_ALL=C",
    "",
    `HUB_ORIGIN=${shellQuoteSingle(normalizedOrigin)}`,
    `REDEEM_URL=${shellQuoteSingle(redeemUrl)}`,
    'TOKEN="${OPENBOT_CLAIM:-}"',
    "unset OPENBOT_CLAIM",
    'HOST_NAME=""',
    'SERVICE_USER=""',
    'CONFIG_DIR="${OPENBOT_CONFIG_DIR:-}"',
    'SERVER_PORT="${OPENBOT_SERVER_PORT:-3773}"',
    'INSTALL_SERVICE="1"',
    'FORCE_ENROLL="0"',
    "",
    "fail() {",
    '  echo "$*" >&2',
    "  exit 1",
    "}",
    "",
    "usage() {",
    "  cat <<'EOF'",
    "Installs and enrolls an OpenBot server against your Bud Code hub.",
    "",
    "Options:",
    "  --token <token>       One-time enrollment token (or pass OPENBOT_CLAIM on stdin/env).",
    "  --name <name>         Server name (6-32 characters).",
    "  --user <user>         Linux service user when configuring systemd (default: openbot).",
    "  --config-dir <dir>    Directory for server enrollment state (default: ~/.t3 or /var/lib/openbot).",
    "  --port <port>         Local server port (default: 3773).",
    "  --no-service          Skip systemd service registration.",
    "  --force               Overwrite an existing server enrollment.",
    "  -h, --help            Show this help.",
    "EOF",
    "}",
    "",
    "json_escape() {",
    '  local raw="$1"',
    "  raw=${raw//\\\\/\\\\\\\\}",
    '  raw=${raw//\\"/\\\\\\"}',
    "  raw=${raw//$'\t'/\\\\t}",
    "  raw=${raw//$'\r'/}",
    "  raw=${raw//$'\n'/}",
    "  printf '%s' \"$raw\"",
    "}",
    "",
    "fetch_redeem() {",
    `  curl ${curlProtoFlags} --silent --show-error --retry 3 --retry-delay 1 --connect-timeout 15 --max-time 30 "$@"`,
    "}",
    "",
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in',
    "    --token)",
    '      [ "$#" -ge 2 ] || fail "Add a token after --token."',
    '      TOKEN="$2"',
    "      shift 2",
    "      ;;",
    "    --name)",
    '      [ "$#" -ge 2 ] || fail "Add a server name after --name."',
    '      HOST_NAME="$2"',
    "      shift 2",
    "      ;;",
    "    --user)",
    '      [ "$#" -ge 2 ] || fail "Add a user name after --user."',
    '      SERVICE_USER="$2"',
    "      shift 2",
    "      ;;",
    "    --config-dir)",
    '      [ "$#" -ge 2 ] || fail "Add a directory after --config-dir."',
    '      CONFIG_DIR="$2"',
    "      shift 2",
    "      ;;",
    "    --port)",
    '      [ "$#" -ge 2 ] || fail "Add a port number after --port."',
    '      SERVER_PORT="$2"',
    "      shift 2",
    "      ;;",
    "    --no-service)",
    '      INSTALL_SERVICE="0"',
    "      shift",
    "      ;;",
    "    --force)",
    '      FORCE_ENROLL="1"',
    "      shift",
    "      ;;",
    "    -h | --help)",
    "      usage",
    "      exit 0",
    "      ;;",
    "    *)",
    '      fail "Unknown option: $1"',
    "      ;;",
    "  esac",
    "done",
    "",
    '[ -n "$TOKEN" ] || fail "Missing required enrollment token (--token or OPENBOT_CLAIM)."',
    'case "$TOKEN" in',
    "  *[!$'\x21'-$'\x7e']*) fail \"Enrollment token contains invalid characters.\" ;;",
    "esac",
    'case "$SERVER_PORT" in',
    "  ''|*[!0-9]*) fail \"Invalid --port value: $SERVER_PORT\" ;;",
    "esac",
    "",
    'if [ -z "$CONFIG_DIR" ]; then',
    '  if [ "$(id -u)" -eq 0 ] && [ -d /run/systemd/system ]; then',
    '    CONFIG_DIR="/var/lib/openbot"',
    "  else",
    '    CONFIG_DIR="${HOME}/.t3"',
    "  fi",
    "fi",
    "",
    'ENROLLMENT_FILE="${CONFIG_DIR}/server-enrollment.json"',
    'if [ -f "$ENROLLMENT_FILE" ] && [ "$FORCE_ENROLL" != "1" ]; then',
    '  fail "This server is already signed in to an account (${ENROLLMENT_FILE}). Run with --force only if you intend to replace it."',
    "fi",
    "",
    "# Ensure curl is available",
    "if ! command -v curl >/dev/null 2>&1; then",
    '  if [ "$(uname -s)" = "Linux" ] && [ "$(id -u)" -eq 0 ] && command -v apt-get >/dev/null 2>&1; then',
    "    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 update >/dev/null",
    "    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 install -y --no-install-recommends ca-certificates curl >/dev/null",
    "  else",
    '    fail "curl is required to redeem the OpenBot install token."',
    "  fi",
    "fi",
    "",
    "# Verify Node.js runtime (>= 22)",
    'if [ "${OPENBOT_SKIP_NODE_CHECK:-0}" != "1" ]; then',
    '  command -v node >/dev/null 2>&1 || fail "Node.js 22 or newer is required. Install Node.js from https://nodejs.org and retry."',
    "  NODE_MAJOR=$(node -p 'Number(process.versions.node.split(\".\")[0])' 2>/dev/null || echo 0)",
    '  if [ "$NODE_MAJOR" -lt 22 ]; then',
    '    fail "Node.js 22 or newer is required (found $(node -v 2>/dev/null || echo unknown))."',
    "  fi",
    "fi",
    "",
    "# Redeem one-time install token via HTTP(S) without logging the token",
    'SAFE_TOKEN=$(json_escape "$TOKEN")',
    'if [ -n "$HOST_NAME" ]; then',
    '  SAFE_NAME=$(json_escape "$HOST_NAME")',
    '  PAYLOAD="{\\"token\\":\\"${SAFE_TOKEN}\\",\\"hostName\\":\\"${SAFE_NAME}\\"}"',
    "else",
    '  PAYLOAD="{\\"token\\":\\"${SAFE_TOKEN}\\"}"',
    "fi",
    "unset TOKEN SAFE_TOKEN",
    "",
    "WORK_DIR=$(mktemp -d)",
    'cleanup() { rm -rf "$WORK_DIR"; }',
    "trap cleanup EXIT",
    "umask 077",
    'PAYLOAD_FILE="${WORK_DIR}/redeem.json"',
    'RESPONSE_FILE="${WORK_DIR}/response.json"',
    'printf \'%s\' "$PAYLOAD" > "$PAYLOAD_FILE"',
    "unset PAYLOAD",
    "",
    'HTTP_STATUS=$(fetch_redeem -o "$RESPONSE_FILE" -w "%{http_code}" -X POST -H "Content-Type: application/json" --data-binary "@${PAYLOAD_FILE}" "$REDEEM_URL") || fail "Could not reach the OpenBot hub at ${HUB_ORIGIN}."',
    'rm -f "$PAYLOAD_FILE"',
    'RESPONSE=$(cat "$RESPONSE_FILE" 2>/dev/null || true)',
    'if [ "$HTTP_STATUS" -lt 200 ] || [ "$HTTP_STATUS" -ge 300 ]; then',
    '  fail "Install token redemption failed (HTTP ${HTTP_STATUS})."',
    "fi",
    'case "$RESPONSE" in',
    "  *'\"valid\":true'*) ;;",
    '  *) fail "Install token was rejected by the hub." ;;',
    "esac",
    "",
    "# Install or verify the Bud Code / OpenBot CLI",
    'if [ "${OPENBOT_SKIP_NPM_INSTALL:-0}" != "1" ]; then',
    "  if ! command -v t3 >/dev/null 2>&1; then",
    '    command -v npm >/dev/null 2>&1 || fail "npm is required to install @t3tools/t3."',
    '    npm install -g @t3tools/t3 || fail "Failed to install @t3tools/t3."',
    "  fi",
    "fi",
    "",
    "# Persist enrollment metadata atomically",
    'mkdir -p "$CONFIG_DIR"',
    'chmod 700 "$CONFIG_DIR"',
    'RESOLVED_HOST="${HOST_NAME:-$(hostname 2>/dev/null || echo openbot-server)}"',
    'SAFE_HUB=$(json_escape "$HUB_ORIGIN")',
    'SAFE_HOST=$(json_escape "$RESOLVED_HOST")',
    'ENROLLED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"',
    'TMP_ENROLL="${CONFIG_DIR}/.server-enrollment.json.$$.tmp"',
    'printf \'{"hubOrigin":"%s","hostName":"%s","port":%s,"enrolledAt":"%s"}\\n\' "$SAFE_HUB" "$SAFE_HOST" "$SERVER_PORT" "$ENROLLED_AT" > "$TMP_ENROLL"',
    'chmod 600 "$TMP_ENROLL"',
    'mv "$TMP_ENROLL" "$ENROLLMENT_FILE"',
    "",
    "# Configure systemd service on Linux root hosts when available",
    'T3_BIN="$(command -v t3 2>/dev/null || echo /usr/local/bin/t3)"',
    'if [ "$INSTALL_SERVICE" = "1" ] && [ "$(uname -s)" = "Linux" ] && [ "$(id -u)" -eq 0 ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then',
    '  RUN_USER="${SERVICE_USER:-openbot}"',
    '  if ! id -u "$RUN_USER" >/dev/null 2>&1; then',
    "    if command -v useradd >/dev/null 2>&1; then",
    '      useradd --system --create-home --shell /usr/sbin/nologin "$RUN_USER"',
    "    else",
    '      RUN_USER="root"',
    "    fi",
    "  fi",
    '  chown -R "${RUN_USER}:${RUN_USER}" "$CONFIG_DIR" 2>/dev/null || true',
    '  UNIT_FILE="/etc/systemd/system/openbot-server.service"',
    '  cat > "$UNIT_FILE" <<EOF',
    "[Unit]",
    "Description=OpenBot Server (Bud Code)",
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    "User=${RUN_USER}",
    "Environment=T3_STATE_DIR=${CONFIG_DIR}",
    "Environment=T3_PORT=${SERVER_PORT}",
    "ExecStart=${T3_BIN} --port ${SERVER_PORT}",
    "Restart=on-failure",
    "RestartSec=5",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "EOF",
    '  chmod 644 "$UNIT_FILE"',
    "  systemctl daemon-reload",
    '  systemctl enable --now openbot-server.service || fail "Failed to start openbot-server.service."',
    '  systemctl is-active --quiet openbot-server.service || fail "The server is not online. Run \\"systemctl status openbot-server.service\\" to see why."',
    "else",
    '  START_SCRIPT="${CONFIG_DIR}/start-server.sh"',
    '  cat > "$START_SCRIPT" <<EOF',
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "export T3_STATE_DIR=${CONFIG_DIR}",
    'exec "${T3_BIN}" --port "${SERVER_PORT}" "$@"',
    "EOF",
    '  chmod 700 "$START_SCRIPT"',
    "fi",
    "",
    'echo "OpenBot is connected to your account."',
    "",
  ].join("\n");
};

// ── Health Read/Write Validation & Formatting (1:1 with OpenBot) ──────────────

function healthEntryRule(entry: HealthWriteEntry | { readonly type: string }): string {
  if (isHealthWritableQuantityType(entry.type)) {
    const [min, max] = HEALTH_WRITE_RANGES[entry.type];
    return `value must be ${min} to ${max} ${HEALTH_UNITS[entry.type]}, and end, when you give it, after start and at most ${HEALTH_LIMITS.entryHours} hours later.`;
  }
  if (entry.type === "workouts") {
    return `it needs activity, start and end, at most ${HEALTH_LIMITS.entryHours} hours apart; energyKcal 1 to ${HEALTH_LIMITS.workoutEnergyKcal} and distanceMeters 1 to ${HEALTH_LIMITS.workoutDistanceMeters}.`;
  }
  return `it needs start and end, at most ${HEALTH_LIMITS.entryHours} hours apart.`;
}

export function prepareHealthReadRequest(
  input: {
    readonly types: readonly HealthType[];
    readonly start?: string;
    readonly end?: string;
    readonly interval?: HealthInterval;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly groupBy?: HealthInterval;
  },
  nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe()),
):
  | { readonly ok: true; readonly request: HealthReadRequest; readonly spec: OpenBotHealthReadSpec }
  | { readonly ok: false; readonly error: string } {
  const rawStart = input.start ?? input.startDate;
  if (!rawStart) return { ok: false, error: "start is required." };
  const startMs = Date.parse(rawStart);
  if (!Number.isFinite(startMs)) {
    return { ok: false, error: "start must be a valid ISO-8601 datetime." };
  }
  const rawEnd = input.end ?? input.endDate;
  let endMs = nowMs;
  if (rawEnd !== undefined) {
    const parsedEnd = Date.parse(rawEnd);
    if (!Number.isFinite(parsedEnd)) {
      return { ok: false, error: "end must be a valid ISO-8601 datetime." };
    }
    endMs = Math.min(parsedEnd, nowMs);
  }
  if (startMs >= endMs) {
    return { ok: false, error: "start must be before end and before now." };
  }
  if (endMs - startMs > HEALTH_LIMITS.rangeDays * 86_400_000) {
    return { ok: false, error: `The range is longer than ${HEALTH_LIMITS.rangeDays} days.` };
  }
  const interval: HealthInterval = input.interval ?? input.groupBy ?? "day";
  const candidate = {
    action: "read" as const,
    types: [...input.types],
    start: isoFromMs(startMs),
    end: isoFromMs(endMs),
    interval,
  };
  if (candidate.types.length === 0) {
    return { ok: false, error: "Provide at least one Apple Health metric type." };
  }
  const values = healthReadValueCount(candidate);
  if (values > HEALTH_LIMITS.values) {
    return {
      ok: false,
      error: `This asks for about ${values} values; the most is ${HEALTH_LIMITS.values}. Use fewer types, a longer interval or a shorter range.`,
    };
  }
  const parsed = parseHealthRequest(candidate);
  if (!parsed || parsed.action !== "read") {
    return { ok: false, error: "types must not repeat." };
  }
  return {
    ok: true,
    request: parsed,
    spec: {
      types: [...parsed.types],
      startDate: parsed.start,
      endDate: parsed.end,
      groupBy: parsed.interval,
      start: parsed.start,
      end: parsed.end,
      interval: parsed.interval,
    },
  };
}

export function validateHealthReadSpec(
  spec: OpenBotHealthReadSpec,
  nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): string | null {
  const prepared = prepareHealthReadRequest(spec, nowMs);
  return prepared.ok ? null : prepared.error;
}

export function prepareHealthWriteRequest(
  input: {
    readonly entries?: readonly OpenBotHealthWriteEntry[];
    readonly samples?: readonly OpenBotHealthWriteSample[];
  },
  nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe()),
):
  | {
      readonly ok: true;
      readonly request: HealthWriteRequest;
      readonly spec: OpenBotHealthWriteSpec;
    }
  | { readonly ok: false; readonly error: string } {
  const rawList: readonly Record<string, unknown>[] = input.entries
    ? (input.entries as readonly Record<string, unknown>[])
    : input.samples
      ? (input.samples as readonly Record<string, unknown>[])
      : [];

  if (rawList.length === 0) {
    return { ok: false, error: "Provide at least one health entry to write." };
  }
  if (rawList.length > HEALTH_LIMITS.writeEntries) {
    return {
      ok: false,
      error: `Cannot write more than ${HEALTH_LIMITS.writeEntries} health entries in one call.`,
    };
  }
  const latest = nowMs + HEALTH_LIMITS.futureMs;
  const nowIso = isoFromMs(nowMs);
  const normalized = rawList.map((raw) => {
    const start =
      typeof raw.start === "string"
        ? raw.start
        : typeof raw.startDate === "string"
          ? raw.startDate
          : nowIso;
    const end =
      typeof raw.end === "string"
        ? raw.end
        : typeof raw.endDate === "string"
          ? raw.endDate
          : undefined;
    const activity =
      typeof raw.activity === "string"
        ? raw.activity
        : raw.type === "workouts" && typeof raw.note === "string"
          ? raw.note
          : undefined;
    return {
      type: raw.type,
      ...(raw.value !== undefined ? { value: raw.value } : {}),
      start,
      ...(end !== undefined ? { end } : {}),
      ...(activity !== undefined ? { activity } : {}),
      ...(raw.energyKcal !== undefined ? { energyKcal: raw.energyKcal } : {}),
      ...(raw.distanceMeters !== undefined ? { distanceMeters: raw.distanceMeters } : {}),
    };
  });

  for (const [index, entry] of normalized.entries()) {
    const typeLabel = typeof entry.type === "string" ? entry.type : "unknown";
    if (!parseHealthRequest({ action: "write", entries: [entry] })) {
      return {
        ok: false,
        error: `Entry ${index + 1} (${typeLabel}): ${healthEntryRule({ type: typeLabel })}`,
      };
    }
    const startMs = Date.parse(entry.start);
    const endMs = entry.end !== undefined ? Date.parse(entry.end) : undefined;
    if (startMs > latest || (endMs !== undefined && endMs > latest)) {
      return { ok: false, error: `Entry ${index + 1} (${typeLabel}) is in the future.` };
    }
  }
  const parsed = parseHealthRequest({ action: "write", entries: normalized });
  if (!parsed || parsed.action !== "write") {
    return { ok: false, error: "The entries are not valid." };
  }
  const samples: OpenBotHealthWriteSample[] = parsed.entries.map((entry) => {
    if (entry.type === "workouts") {
      return {
        type: entry.type,
        startDate: entry.start,
        endDate: entry.end,
        start: entry.start,
        end: entry.end,
        activity: entry.activity,
        ...(entry.energyKcal !== undefined ? { energyKcal: entry.energyKcal } : {}),
        ...(entry.distanceMeters !== undefined ? { distanceMeters: entry.distanceMeters } : {}),
        note: entry.activity,
      };
    }
    if ("value" in entry) {
      return {
        type: entry.type,
        value: entry.value,
        unit: HEALTH_UNITS[entry.type],
        startDate: entry.start,
        start: entry.start,
        ...(entry.end !== undefined ? { endDate: entry.end, end: entry.end } : {}),
      };
    }
    return {
      type: entry.type,
      startDate: entry.start,
      endDate: entry.end,
      start: entry.start,
      end: entry.end,
    };
  });
  const contractEntries: OpenBotHealthWriteEntry[] = parsed.entries.map((entry) => ({ ...entry }));
  return {
    ok: true,
    request: parsed,
    spec: {
      samples,
      entries: contractEntries,
    },
  };
}

export function validateHealthWriteSpec(
  spec: OpenBotHealthWriteSpec,
  nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): string | null {
  const prepared = prepareHealthWriteRequest(spec, nowMs);
  return prepared.ok ? null : prepared.error;
}

function datedRows<T>(
  buckets: readonly string[],
  values: readonly (T | null)[] | undefined,
  row: (date: string, value: T) => HealthRow,
): HealthRow[] | null {
  if (!values) return null;
  const rows = buckets.flatMap((date, index) => {
    const value = values[index];
    return value === null || value === undefined ? [] : [row(date, value)];
  });
  return rows.length > 0 ? rows : null;
}

function healthSeries(
  type: Exclude<HealthType, "workouts">,
  answer: HealthReadAnswer,
): HealthRow[] | null {
  if (type === "sleep") {
    return datedRows(
      answer.buckets,
      answer.sleep,
      (date, [asleep, inBed, awake, core, deep, rem]) => ({
        date,
        asleep,
        inBed,
        awake,
        core,
        deep,
        rem,
      }),
    );
  }
  if (type === "mindfulMinutes" || isHealthTotalType(type)) {
    return datedRows(answer.buckets, answer.totals[type], (date, sum) => ({ date, sum }));
  }
  return datedRows(answer.buckets, answer.ranges[type], (date, [average, min, max]) => ({
    date,
    average,
    min,
    max,
  }));
}

function healthWorkouts(answer: HealthReadAnswer): HealthWorkoutRow[] {
  return (answer.workouts ?? []).map(([activity, start, minutes, energyKcal, distanceMeters]) => ({
    activity,
    start,
    minutes,
    ...(energyKcal === null ? {} : { energyKcal }),
    ...(distanceMeters === null ? {} : { distanceMeters }),
  }));
}

function formatHealthReadData(request: HealthReadRequest, answer: HealthReadAnswer) {
  const data: HealthReadData = {};
  const noData: HealthType[] = [];
  for (const type of request.types) {
    if (type === "workouts") {
      const list = healthWorkouts(answer);
      if (list.length === 0) noData.push(type);
      else data.workouts = answer.moreWorkouts ? { list, more: true } : { list };
      continue;
    }
    const values = healthSeries(type, answer);
    if (!values) {
      noData.push(type);
      continue;
    }
    const latest = isHealthRangeType(type) ? answer.latest[type] : undefined;
    data[type] = {
      unit: HEALTH_UNITS[type],
      values,
      ...(latest ? { latest: { value: latest[0], at: latest[1] } } : {}),
    };
  }
  return { data, noData };
}

function validateLocationPayload(
  location: OpenBotMobileLocationPayload | undefined,
  text: string | undefined,
):
  | { readonly ok: true; readonly normalized: OpenBotMobileLocationPayload }
  | { readonly ok: false; readonly error: string } {
  if (text !== undefined && text.trim().length > 0) {
    const decoded = decodeSharedLocationAnswer(text.trim());
    if (decoded) {
      return {
        ok: true,
        normalized: {
          latitude: decoded.latitude,
          longitude: decoded.longitude,
          accuracyMeters: decoded.accuracyMeters,
          capturedAt: decoded.capturedAt,
        },
      };
    }
    return { ok: true, normalized: { place: text.trim().slice(0, 400) } };
  }
  if (!location) {
    return { ok: false, error: "Location response requires coordinates or a place." };
  }
  if (location.latitude !== undefined || location.longitude !== undefined) {
    if (!finiteIn(location.latitude, -90, 90) || !finiteIn(location.longitude, -180, 180)) {
      return {
        ok: false,
        error: "Location latitude must be in [-90, 90] and longitude in [-180, 180].",
      };
    }
    if (
      location.accuracyMeters !== undefined &&
      location.accuracyMeters !== null &&
      !finiteIn(location.accuracyMeters, 0, SHARED_LOCATION_ACCURACY_LIMIT)
    ) {
      return {
        ok: false,
        error: `Location accuracyMeters must be between 0 and ${SHARED_LOCATION_ACCURACY_LIMIT}.`,
      };
    }
    if (location.capturedAt !== undefined && Number.isNaN(Date.parse(location.capturedAt))) {
      return { ok: false, error: "Location capturedAt must be a valid ISO-8601 timestamp." };
    }
    return {
      ok: true,
      normalized: {
        latitude: location.latitude,
        longitude: location.longitude,
        ...(location.accuracyMeters !== undefined
          ? { accuracyMeters: location.accuracyMeters }
          : {}),
        ...(location.capturedAt !== undefined ? { capturedAt: location.capturedAt } : {}),
        ...(location.place !== undefined ? { place: location.place.trim() } : {}),
      },
    };
  }
  if (typeof location.place === "string" && location.place.trim().length > 0) {
    return { ok: true, normalized: { place: location.place.trim().slice(0, 400) } };
  }
  return { ok: false, error: "Location response requires valid coordinates or a place." };
}

export const makeBotMobileDeviceBridge = Effect.fn("OpenBot.mobileDeviceBridge")(function* (
  changed: () => void,
  options: BotMobileDeviceBridgeOptions = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const [configOpt, fsOpt, pathOpt] = yield* Effect.all([
    Effect.serviceOption(ServerConfig.ServerConfig),
    Effect.serviceOption(FileSystem.FileSystem),
    Effect.serviceOption(Path.Path),
  ]);
  const resolvedStateDir =
    options.stateDir ?? (Option.isSome(configOpt) ? configOpt.value.stateDir : undefined);
  const tokensFilePath =
    resolvedStateDir && Option.isSome(fsOpt) && Option.isSome(pathOpt)
      ? pathOpt.value.join(resolvedStateDir, INSTALL_TOKENS_FILE)
      : null;

  const pending = new Map<string, PendingMobileEntry>();
  const tokenLock = Semaphore.makeUnsafe(1);
  const initialNowMs = yield* Clock.currentTimeMillis;
  let installTokens = new Map<string, StoredInstallToken>();

  if (tokensFilePath && Option.isSome(fsOpt)) {
    const raw = yield* fsOpt.value
      .readFileString(tokensFilePath)
      .pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      installTokens = parseStoredInstallTokens(raw, initialNowMs);
    }
  }

  const persistInstallTokens = Effect.fn("BotMobileDeviceBridge.persistInstallTokens")(function* (
    nowMs: number,
  ) {
    for (const [id, token] of installTokens) {
      if (token.expiresAtMs <= nowMs || token.used) installTokens.delete(id);
    }
    if (!tokensFilePath || Option.isNone(fsOpt) || Option.isNone(pathOpt) || !resolvedStateDir) {
      return;
    }
    yield* fsOpt.value.makeDirectory(resolvedStateDir, { recursive: true }).pipe(Effect.ignore);
    const payload = encodeUnknownJson({
      version: 1,
      tokens: [...installTokens.values()],
    });
    yield* writeFileStringAtomically({
      filePath: tokensFilePath,
      contents: `${payload}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fsOpt.value),
      Effect.provideService(Path.Path, pathOpt.value),
      Effect.ignore,
    );
  });

  const resolveInstallBaseUrlSync = (override?: string): string => {
    const configured =
      override?.trim() ||
      options.installBaseUrl?.trim() ||
      process.env.OPENBOT_INSTALL_BASE_URL?.trim() ||
      process.env.T3_PUBLIC_URL?.trim();
    if (configured) return configured.replace(/\/+$/u, "");
    if (Option.isSome(configOpt)) {
      return formatOriginFromServerConfig(configOpt.value);
    }
    return `http://127.0.0.1:${ServerConfig.DEFAULT_PORT}`;
  };

  const resolveInstallBaseUrlEffect = Effect.fn("BotMobileDeviceBridge.resolveInstallBaseUrl")(
    function* (override?: string): Effect.fn.Return<string, OpenBotChannelError> {
      if (override !== undefined && override.trim().length > 0) {
        return yield* normalizeExplicitInstallBaseUrl(override);
      }
      const envInstallBase = yield* Config.option(Config.String("OPENBOT_INSTALL_BASE_URL")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const envT3PublicUrl = yield* Config.option(Config.String("T3_PUBLIC_URL")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const staticConfigured =
        options.installBaseUrl?.trim() ||
        Option.getOrElse(envInstallBase, () => "").trim() ||
        Option.getOrElse(envT3PublicUrl, () => "").trim();
      if (staticConfigured) return staticConfigured.replace(/\/+$/u, "");
      if (options.resolveInstallBaseUrl) {
        const candidate = options.resolveInstallBaseUrl();
        const resolved = Effect.isEffect(candidate) ? yield* candidate : candidate;
        const trimmed = resolved.trim().replace(/\/+$/u, "");
        if (trimmed.length > 0) return trimmed;
      }
      if (Option.isSome(configOpt)) {
        return formatOriginFromServerConfig(configOpt.value);
      }
      return `http://127.0.0.1:${ServerConfig.DEFAULT_PORT}`;
    },
  );

  const visibleToViewer = (entry: PendingMobileEntry, viewer?: MobileBridgeViewer): boolean => {
    if (!viewer) return true;
    if (!entry.viewerId) return true;
    return entry.viewerId === viewer.id;
  };

  const snapshot = (viewer?: MobileBridgeViewer): OpenBotMobileBridgeSnapshot => ({
    pendingRequests: [...pending.values()]
      .filter((entry) => visibleToViewer(entry, viewer))
      .map((entry) => entry.request),
  });

  const enqueueRequest = Effect.fn("BotMobileDeviceBridge.enqueueRequest")(function* (input: {
    readonly kind: OpenBotMobileBridgeRequest["kind"];
    readonly agentId: string;
    readonly agentName: string;
    readonly threadId?: string | null;
    readonly viewerId?: string | null;
    readonly turnId?: string | null;
    readonly reason: string;
    readonly healthRead?: OpenBotHealthReadSpec;
    readonly healthReadRequest?: HealthReadRequest;
    readonly healthWrite?: OpenBotHealthWriteSpec;
    readonly healthWriteRequest?: HealthWriteRequest;
    readonly timeoutMs?: number;
  }): Effect.fn.Return<MobileBridgeOutcome, OpenBotChannelError> {
    if (pending.size >= MAX_PENDING_MOBILE_REQUESTS) {
      return yield* refused("Too many pending mobile device requests.");
    }
    const now = yield* DateTime.now;
    const explicitTimeoutMs =
      input.timeoutMs !== undefined ? Math.max(1_000, Math.min(600_000, input.timeoutMs)) : null;
    const requestId = yield* random.uuidV4();
    const viewerId = input.viewerId ?? null;
    const request: OpenBotMobileBridgeRequest = {
      requestId,
      kind: input.kind,
      agentId: input.agentId,
      agentName: input.agentName,
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      ...(viewerId !== null ? { viewerId } : {}),
      reason: input.reason.trim().slice(0, 400),
      ...(input.healthRead !== undefined ? { healthRead: input.healthRead } : {}),
      ...(input.healthWrite !== undefined ? { healthWrite: input.healthWrite } : {}),
      createdAt: DateTime.formatIso(now),
      expiresAt: DateTime.formatIso(
        DateTime.addDuration(now, Duration.millis(explicitTimeoutMs ?? TURN_BOUND_DISPLAY_TTL_MS)),
      ),
      status: "pending",
    };
    const deferred = yield* Deferred.make<MobileBridgeOutcome>();
    pending.set(requestId, {
      request,
      viewerId,
      turnId: input.turnId ?? null,
      healthReadRequest: input.healthReadRequest ?? null,
      healthWriteRequest: input.healthWriteRequest ?? null,
      deferred,
    });
    changed();

    const waitEffect =
      explicitTimeoutMs !== null
        ? Deferred.await(deferred).pipe(
            Effect.timeoutOption(Duration.millis(explicitTimeoutMs)),
            Effect.map((opt) =>
              Option.isNone(opt) ? ({ status: "expired" } as const) : opt.value,
            ),
          )
        : Deferred.await(deferred);

    return yield* waitEffect.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.delete(requestId)) changed();
        }),
      ),
    );
  });

  const cancelMatching = Effect.fn("BotMobileDeviceBridge.cancelMatching")(function* (
    predicate: (entry: PendingMobileEntry) => boolean,
  ) {
    const matched: PendingMobileEntry[] = [];
    for (const [id, entry] of pending) {
      if (predicate(entry)) {
        pending.delete(id);
        matched.push(entry);
      }
    }
    if (matched.length === 0) return;
    for (const entry of matched) {
      yield* Deferred.succeed(entry.deferred, { status: "expired" });
    }
    changed();
  });

  const cancelForTurn = (turnId: string) =>
    cancelMatching((entry) => entry.turnId !== null && entry.turnId === turnId);

  const cancelForThread = (threadId: string) =>
    cancelMatching((entry) => entry.request.threadId === threadId);

  const action = Effect.fn("BotMobileDeviceBridge.action")(function* (
    input: OpenBotMobileBridgeAction,
    viewer?: MobileBridgeViewer,
  ): Effect.fn.Return<OpenBotMobileBridgeResult, OpenBotChannelError> {
    if (input._tag === "createInstallCommand") {
      const issued = yield* createServerInstallCommand({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.hostName !== undefined ? { hostName: input.hostName } : {}),
        ...(input.expiresInMinutes !== undefined
          ? { expiresInMinutes: input.expiresInMinutes }
          : {}),
        ...(input.installBaseUrl !== undefined ? { installBaseUrl: input.installBaseUrl } : {}),
      });
      return { _tag: "installCommand" as const, ...issued };
    }
    const entry = pending.get(input.requestId);
    if (!entry) {
      return yield* notFound(`No pending mobile device request ${input.requestId}.`);
    }
    if (viewer && entry.viewerId && entry.viewerId !== viewer.id) {
      return yield* refused("This mobile device request belongs to another user.");
    }

    if (input._tag === "decline" || input.status === "declined") {
      pending.delete(input.requestId);
      const declineNext =
        entry.request.kind === "location"
          ? "Do not ask again in this turn. Ask the user for a place if you still need one."
          : "Do not ask again in this turn. Ask the user for the values in your answer if you still need them.";
      yield* Deferred.succeed(entry.deferred, {
        status: "declined",
        ...(input._tag === "decline" && input.reason ? { reason: input.reason } : {}),
        next: declineNext,
      });
      changed();
      return { _tag: "snapshot" as const, snapshot: snapshot(viewer) };
    }

    // Validate response payload against request.kind BEFORE settling or deleting.
    if (entry.request.kind === "location") {
      if (input.status !== "shared") {
        return yield* refused("Location requests must respond with status 'shared' or 'declined'.");
      }
      const checked = validateLocationPayload(input.location, input.text);
      if (!checked.ok) {
        return yield* refused(checked.error);
      }
      pending.delete(input.requestId);
      yield* Deferred.succeed(entry.deferred, {
        status: "shared",
        location: checked.normalized,
        ...(checked.normalized.latitude !== undefined
          ? { latitude: checked.normalized.latitude }
          : {}),
        ...(checked.normalized.longitude !== undefined
          ? { longitude: checked.normalized.longitude }
          : {}),
        ...(checked.normalized.accuracyMeters !== undefined
          ? { accuracyMeters: checked.normalized.accuracyMeters }
          : {}),
        ...(checked.normalized.capturedAt !== undefined
          ? { capturedAt: checked.normalized.capturedAt }
          : {}),
        ...(checked.normalized.place !== undefined ? { place: checked.normalized.place } : {}),
        next: LOCATION_USE,
      });
      changed();
      return { _tag: "snapshot" as const, snapshot: snapshot(viewer) };
    }

    if (entry.request.kind === "health_read") {
      if (input.status !== "shared") {
        return yield* refused(
          "Health read requests must respond with status 'shared' or 'declined'.",
        );
      }
      const req =
        entry.healthReadRequest ??
        (entry.request.healthRead
          ? (() => {
              const p = prepareHealthReadRequest(entry.request.healthRead);
              return p.ok ? p.request : null;
            })()
          : null);

      const parsedAnswer =
        typeof input.healthData === "string"
          ? decodeHealthReadAnswer(input.healthData)
          : input.healthData !== undefined
            ? parseHealthReadAnswer(input.healthData)
            : typeof input.text === "string"
              ? decodeHealthReadAnswer(input.text.trim())
              : null;

      if (parsedAnswer && req) {
        const { data, noData } = formatHealthReadData(req, parsedAnswer);
        pending.delete(input.requestId);
        yield* Deferred.succeed(entry.deferred, {
          status: "shared",
          timeZone: parsedAnswer.timeZone,
          interval: req.interval,
          start: req.start,
          end: req.end,
          data,
          healthData: parsedAnswer,
          ...(noData.length > 0 ? { noData } : {}),
          next: HEALTH_READ_USE,
        });
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot(viewer) };
      }

      if (typeof input.text === "string" && input.text.trim().length > 0) {
        pending.delete(input.requestId);
        yield* Deferred.succeed(entry.deferred, {
          status: "shared",
          text: input.text.trim(),
          next: HEALTH_READ_USE,
        });
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot(viewer) };
      }

      return yield* refused("Health read response requires valid healthData or text.");
    }

    // health_write
    if (input.status !== "saved" && input.status !== "shared") {
      return yield* refused(
        "Health write requests must respond with status 'saved' or 'declined'.",
      );
    }
    const writeEntries =
      entry.healthWriteRequest?.entries ??
      entry.request.healthWrite?.entries ??
      entry.request.healthWrite?.samples ??
      [];
    const expectedCount = writeEntries.length;

    let resolvedResults: readonly HealthWriteResult[] | null = null;
    if (input.results !== undefined) {
      if (expectedCount > 0 && input.results.length !== expectedCount) {
        return yield* refused(
          `Health write results length (${input.results.length}) must match requested entries (${expectedCount}).`,
        );
      }
      resolvedResults = input.results;
    } else if (typeof input.text === "string" && input.text.trim().length > 0) {
      const decoded = decodeHealthWriteAnswer(input.text.trim(), expectedCount);
      if (!decoded) {
        pending.delete(input.requestId);
        yield* Deferred.succeed(entry.deferred, {
          status: "notSaved",
          text: input.text.trim(),
          next: "The user typed an answer and nothing was saved. Read it before you continue.",
        });
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot(viewer) };
      }
      resolvedResults = decoded.results;
    } else if (input.savedCount !== undefined) {
      const clamped = Math.max(0, Math.min(expectedCount, input.savedCount));
      resolvedResults = Array.from({ length: expectedCount }, (_, index) =>
        index < clamped ? "saved" : "failed",
      );
    } else {
      return yield* refused("Health write response requires results, savedCount, or text.");
    }

    const perEntry: HealthWriteEntryStatus[] = writeEntries.map((item, index) => ({
      type: item.type,
      status: resolvedResults[index],
    }));
    const savedCount = resolvedResults.filter((status) => status === "saved").length;

    pending.delete(input.requestId);
    yield* Deferred.succeed(entry.deferred, {
      status: "saved",
      savedCount,
      entries: perEntry,
      next: HEALTH_WRITE_NEXT,
    });
    changed();
    return { _tag: "snapshot" as const, snapshot: snapshot(viewer) };
  });

  const createServerInstallCommand = Effect.fn("BotMobileDeviceBridge.createServerInstallCommand")(
    function* (input: {
      readonly name?: string;
      readonly label?: string;
      readonly hostName?: string;
      readonly expiresInMinutes?: number;
      readonly installBaseUrl?: string;
      readonly requireRemote?: boolean;
    }): Effect.fn.Return<
      {
        readonly id: string;
        readonly command: string;
        readonly installBaseUrl: string;
        readonly loopbackOnly: boolean;
        readonly warning?: string;
        readonly expiresAt: string;
        readonly ttlMinutes: number;
        readonly oneTime: true;
        readonly safetyNotice: string;
      },
      OpenBotChannelError
    > {
      if (input.name !== undefined) {
        const parsedName = parseHostedServerName(input.name);
        if (!parsedName) {
          return yield* refused("Use a server name of 6 to 32 characters, with letters or digits.");
        }
      }
      return yield* tokenLock.withPermit(
        Effect.gen(function* () {
          const baseUrl = yield* resolveInstallBaseUrlEffect(input.installBaseUrl);
          const loopbackOnly = isLoopbackUrl(baseUrl);
          if (input.requireRemote === true && loopbackOnly) {
            return yield* refused(
              `Cannot generate a remote server install command because only a loopback origin (${baseUrl}) is available. Configure a public, Tailscale, or relay origin, or pass installBaseUrl.`,
            );
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const ttlMinutes = Math.max(
            5,
            Math.min(30, Math.floor(input.expiresInMinutes ?? DEFAULT_INSTALL_TTL_MINUTES)),
          );
          const rawToken = `${yield* random.uuidV4()}${yield* random.uuidV4()}`.replaceAll("-", "");
          options.registerSecret?.(rawToken);
          const digest = yield* sha256Hex(rawToken);
          const expiresAtMs = nowMs + ttlMinutes * 60_000;
          const expiresAt = isoFromMs(expiresAtMs);
          const id = yield* random.uuidV4();
          const normalizedName =
            input.name !== undefined ? parseHostedServerName(input.name) : null;
          const hostName = normalizedName ?? input.hostName?.trim() ?? null;
          installTokens.set(id, {
            id,
            digest,
            label: input.label?.trim() || normalizedName || null,
            hostName,
            createdAt: isoFromMs(nowMs),
            expiresAtMs,
            used: false,
          });
          yield* persistInstallTokens(nowMs);
          const hostFlag = hostName ? ` --name ${shellQuoteSingle(hostName)}` : "";
          const installScriptUrl = shellQuoteSingle(
            `${baseUrl}${OPENBOT_MOBILE_BRIDGE_INSTALL_PATH}`,
          );
          const command = `curl -fsSL ${installScriptUrl} | bash -s -- --token ${rawToken}${hostFlag}`;
          const warning = loopbackOnly
            ? `Resolved install URL points to loopback (${baseUrl}); a remote Linux server or VPS cannot reach this host. Configure a public/Tailscale origin or pass installBaseUrl.`
            : undefined;
          return {
            id,
            command,
            installBaseUrl: baseUrl,
            loopbackOnly,
            ...(warning !== undefined ? { warning } : {}),
            expiresAt,
            ttlMinutes,
            oneTime: true as const,
            safetyNotice:
              "One-time install command valid for " +
              `${ttlMinutes} minutes. Run as root over SSH on a Linux server or VPS; never save, share, or log this token.`,
          };
        }),
      );
    },
  );

  const consumeInstallToken = Effect.fn("BotMobileDeviceBridge.consumeInstallToken")(function* (
    rawToken: string,
  ) {
    return yield* tokenLock.withPermit(
      Effect.gen(function* () {
        const trimmed = rawToken.trim();
        if (!trimmed) return { valid: false as const };
        const nowMs = yield* Clock.currentTimeMillis;
        const digest = yield* sha256Hex(trimmed);
        for (const [id, entry] of installTokens) {
          if (constantTimeHexEqual(entry.digest, digest)) {
            if (entry.used || entry.expiresAtMs <= nowMs) {
              installTokens.delete(id);
              yield* persistInstallTokens(nowMs);
              return { valid: false as const };
            }
            entry.used = true;
            const result = {
              valid: true as const,
              id: entry.id,
              label: entry.label,
              hostName: entry.hostName,
              createdAt: entry.createdAt,
            };
            installTokens.delete(id);
            yield* persistInstallTokens(nowMs);
            return result;
          }
        }
        return { valid: false as const };
      }),
    );
  });

  const close = Effect.fn("BotMobileDeviceBridge.close")(function* () {
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      yield* Deferred.succeed(entry.deferred, { status: "expired" });
    }
  });

  return {
    snapshot,
    enqueueRequest,
    cancelForTurn,
    cancelForThread,
    action,
    createServerInstallCommand,
    consumeInstallToken,
    installBaseUrl: () => resolveInstallBaseUrlSync(),
    resolveInstallBaseUrl: (override?: string) => resolveInstallBaseUrlEffect(override),
    renderInstallScript: (origin?: string) =>
      renderMobileBridgeInstallScript(origin?.trim() || resolveInstallBaseUrlSync()),
    close,
  };
});

export type BotMobileDeviceBridge = Effect.Success<ReturnType<typeof makeBotMobileDeviceBridge>>;
