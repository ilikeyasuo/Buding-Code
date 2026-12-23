import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

export type WatchCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

export const WATCH_PROTOCOL_VERSION = 1;
export const WATCH_TICKET_AUDIENCE = "openbot-watch";
export const WATCH_TICKET_TTL_SECONDS = 10 * 60;
export const WATCH_SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
export const WATCH_RELAY_PATH = "/v1/watch/request";
export const WATCH_RELAY_VERSION = 1;
export const WATCH_RELAY_BODY_BYTES_LIMIT = 16 * 1024;
export const WATCH_RELAY_SEALED_LIMIT = 12 * 1024;
export const WATCH_RELAY_REPLY_SEALED_LIMIT = 60 * 1024;
export const WATCH_RELAY_HOST_TIMEOUT_MS = 20_000;
export const WATCH_RELAY_CLOCK_SKEW_MS = 5 * 60_000;
export const WATCH_RELAY_PENDING_PER_HOST = 8;
export const WATCH_RELAY_CAPABILITY = "watch-relay";

export const WATCH_TEXT_LIMIT = 600;
export const WATCH_APPROVAL_LIMIT = 1_500;
export const WATCH_REPLY_LIMIT = 1_200;
export const WATCH_AGENT_LIMIT = 40;
export const WATCH_CHANNEL_LIMIT = 20;
export const WATCH_CHANNEL_MEMBERS = 4;
export const WATCH_WIDGET_PUSH_TOKEN_PATTERN = /^(?:[0-9a-f]{2}){8,256}$/u;
const ANDROID_PUSH_TOKEN_PATTERN = /^[A-Za-z0-9:_-]{20,512}$/u;

const WATCH_REQUEST_GRANT_VERSION = 1;
const WATCH_REQUEST_GRANT_INFO = "openbot-watch-request-v1";
const PROOF_LABEL = "openbot-watch-request-v1";
const TICKET_PROOF_LABEL = "openbot-watch-ticket-v1";
const RESPONSE_KEY_BYTES = 32;
const REPLY_IV_BYTES = 12;
const RAW_P256_PUBLIC_KEY_BYTES = 65;

const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/u;
const HOST_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const PROOF_PATTERN = /^[A-Za-z0-9_-]{80,100}$/u;
const RAW_P256_KEY_PATTERN = /^B[A-Za-z0-9_-]{86}$/u;
const AVATAR_NAME_PATTERN = /^[A-Za-z0-9_-]{1,100}\.[A-Za-z0-9]{1,8}$/u;
const MESSAGE_ID_PATTERN = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/iu;

const COMMAND_TEXT_LIMIT = 4_000;
const ANSWER_LIMIT = 20;
const AVATAR_REPLY_LIMIT = 48_000;
const REPLAY_WINDOW_MS = 10 * 60_000;
const REPLAY_LIMIT = 10_000;
const WANTED_WRITE_STEP_MS = 60 * 60_000;
const LANGUAGE_LIMIT = 1_000;
const TIMER_LIMIT_MS = 2_147_483_647;
const REPLY_PLAINTEXT_LIMIT = Math.floor((WATCH_RELAY_REPLY_SEALED_LIMIT * 3) / 4) - 28;

const EVENT_DELAY_MS = 2_000;
const WAIT_INTERVAL_MS = 10_000;
const CHANGE_INTERVAL_MS = 60_000;
const TOKEN_LIFETIME_MS = 12 * 60 * 60_000;
const TOKENS_PER_MEMBER = 5;

const SHELL_WRAPPER = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:'([^']*)'|"([^"\\$`]*)")$/su;
const HOME_FOLDER = /^(?:\/Users|\/home)\/[^/]+(?=\/|$)/u;
const AVATAR_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
};

export type WatchMemberRole = "owner" | "admin" | "member";
export type WatchPushEnvironment = "production" | "development";
export type WatchAgentState = "waiting" | "working" | "idle";
export type WatchErrorCode = "inactive" | "offline" | "locked" | "failed" | "timeout" | "asleep";
export type WatchRelayHostStatus = 200 | 400 | 401 | 403 | 404 | 413 | 429 | 503;

export interface WatchApprovalWait {
  readonly kind: "approval";
  readonly requestId: string;
  readonly title: string;
  readonly body: string;
  readonly where: string | null;
  readonly why: string | null;
  readonly whole: boolean;
}

export interface WatchQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly multiSelect: boolean;
}

export interface WatchQuestionWait {
  readonly kind: "question";
  readonly requestId: string;
  readonly questions: readonly WatchQuestion[];
}

export interface WatchPhoneWait {
  readonly kind: "phone";
  readonly reason: "question" | "approval" | "takeover";
  readonly text: string | null;
}

export type WatchWait = WatchApprovalWait | WatchQuestionWait | WatchPhoneWait;

export interface WatchChannel {
  readonly serverId: string;
  readonly id: string;
  readonly name: string;
  readonly server: string;
  readonly color: string;
  readonly members: readonly string[];
  readonly pinned?: boolean;
  readonly folder?: string;
  readonly position?: number;
  readonly unread: number;
  readonly working: boolean;
  readonly updated: string | null;
  readonly author: string | null;
  readonly reply: string | null;
}

export interface WatchAgent {
  readonly serverId: string;
  readonly id: string;
  readonly name: string;
  readonly server: string;
  readonly color: string;
  readonly avatar?: string;
  readonly pinned: boolean;
  readonly folder?: string;
  readonly position?: number;
  readonly unread: number;
  readonly state: WatchAgentState;
  readonly detail: string | null;
  readonly updated: string | null;
  readonly updatedAt?: number;
  readonly turnId: string | null;
  readonly reply: string | null;
  readonly wait: WatchWait | null;
}

export interface WatchServer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly color?: string;
  readonly shape?: string;
  readonly watchKey?: string;
}

export type WatchSnapshot =
  | {
      readonly version: typeof WATCH_PROTOCOL_VERSION;
      readonly state: "ready";
      readonly generatedAt: number;
      readonly live: boolean;
      readonly paused: boolean;
      readonly accent: string;
      readonly language: string;
      readonly text: Readonly<Record<string, string>>;
      readonly servers: readonly WatchServer[];
      readonly agents: readonly WatchAgent[];
      readonly channels?: readonly WatchChannel[];
    }
  | {
      readonly version: typeof WATCH_PROTOCOL_VERSION;
      readonly state: "locked";
      readonly generatedAt: number;
      readonly text: Readonly<Record<string, string>>;
    }
  | {
      readonly version: typeof WATCH_PROTOCOL_VERSION;
      readonly state: "signedOut";
      readonly generatedAt: number;
    };

export type WatchCommand =
  | { readonly type: "refresh"; readonly language?: string }
  | { readonly type: "pair"; readonly publicKey: string }
  | { readonly type: "avatars"; readonly names: readonly string[] }
  | {
      readonly type: "approve" | "deny";
      readonly serverId: string;
      readonly agentId: string;
      readonly requestId: string;
    }
  | {
      readonly type: "answer";
      readonly serverId: string;
      readonly agentId: string;
      readonly requestId: string;
      readonly answers: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly type: "send";
      readonly serverId: string;
      readonly agentId: string;
      readonly text: string;
      readonly messageId?: string;
    }
  | {
      readonly type: "stop";
      readonly serverId: string;
      readonly agentId: string;
      readonly turnId: string;
    }
  | { readonly type: "open" | "read"; readonly serverId: string; readonly agentId: string }
  | {
      readonly type: "sendChannel";
      readonly serverId: string;
      readonly channelId: string;
      readonly text: string;
      readonly messageId?: string;
    }
  | { readonly type: "readChannel"; readonly serverId: string; readonly channelId: string }
  | {
      readonly type: "widgetPush";
      readonly token: string;
      readonly environment: WatchPushEnvironment;
    }
  | { readonly type: "wearPush"; readonly token: string };

export type WatchResult =
  | {
      readonly ok: true;
      readonly snapshot?: string;
      readonly avatars?: Readonly<Record<string, string>>;
    }
  | {
      readonly ok: false;
      readonly error: WatchErrorCode;
      readonly message: string;
      readonly snapshot?: string;
    };

export interface WatchTicketClaims {
  readonly aud: typeof WATCH_TICKET_AUDIENCE;
  readonly jti: string;
  readonly watchSessionId: string;
  readonly hostId: string;
  readonly userId: string;
  readonly membershipId: string;
  readonly role: WatchMemberRole;
  readonly authEpoch: number;
  readonly clientPublicKey: string;
  readonly iat: number;
  readonly exp: number;
}

export interface WatchRelayHttpRequest {
  readonly v: typeof WATCH_RELAY_VERSION;
  readonly ts: number;
  readonly sealed: string;
  readonly proof: string;
}

export interface WatchRelayRequest {
  readonly id: string;
  readonly ts: number;
  readonly responseKey: string;
  readonly command: WatchCommand;
}

export interface WatchTicketRequest {
  readonly hostId: string;
  readonly ts: number;
  readonly proof: string;
}

export interface WatchIngressDelivery {
  readonly ticket: string;
  readonly ts: number;
  readonly sealed: string;
  readonly proof: string;
}

export interface WatchIngressAnswer {
  readonly status: WatchRelayHostStatus;
  readonly sealed?: string;
}

export interface WatchRelayKey {
  readonly privateKey: WatchCryptoKey;
  readonly publicKey: string;
}

export interface WatchRelaySetup {
  readonly hostId: string;
  readonly watchKey: string;
}

export interface WatchRelayWanted {
  readonly wantedUntil: number;
}

export class WatchRelayError extends Schema.TaggedError<WatchRelayError>()("WatchRelayError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class WatchWidgetPushFailure extends Schema.TaggedError<WatchWidgetPushFailure>()(
  "WatchWidgetPushFailure",
  {
    cause: Schema.Defect(),
  },
) {}

export interface WatchRelayWantedStore {
  load(): Effect.Effect<WatchRelayWanted, WatchRelayError>;
  get(): WatchRelayWanted;
  set(next: WatchRelayWanted): Effect.Effect<void, WatchRelayError>;
}

export interface WatchRelayMember {
  readonly id: string;
  readonly userId: string;
  readonly role: WatchMemberRole;
  readonly disabled?: boolean;
}

export interface WatchRelayContext {
  readonly hostId: string;
  readonly watchKey: string;
  readonly language: string | undefined;
}

export interface WatchCommandReply {
  readonly result: WatchResult;
  readonly snapshot: WatchSnapshot | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function boundedString(value: unknown, limit = 200): value is string {
  return isString(value) && value.length > 0 && value.length <= limit;
}

function toBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) {
    throw new Error("The value is not valid base64url.");
  }
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

export function isRawP256PublicKey(value: string): boolean {
  try {
    const bytes = fromBase64Url(value);
    return bytes.byteLength === RAW_P256_PUBLIC_KEY_BYTES && bytes[0] === 4;
  } catch {
    return false;
  }
}

export async function createWatchRelayKeyPair(): Promise<WatchRelayKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: toBase64Url(raw) };
}

export async function createStoredWatchRelayKeyPair(): Promise<{
  readonly privateKey: string;
  readonly publicKey: string;
}> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return { privateKey: toBase64Url(pkcs8), publicKey: toBase64Url(raw) };
}

export function importWatchRelayPrivateKey(privateKey: string): Promise<WatchCryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    fromBase64Url(privateKey),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
}

export function watchRequestNonce(hostId: string, ticketId: string): string {
  return `${hostId}\n${ticketId}`;
}

export function watchProofMessage(
  hostId: string,
  ticketId: string,
  sealedDigest: string,
  ts: number,
): string {
  return JSON.stringify([PROOF_LABEL, hostId, ticketId, sealedDigest, ts]);
}

export function watchTicketProofMessage(
  watchSessionId: string,
  hostId: string,
  ts: number,
): string {
  return JSON.stringify([TICKET_PROOF_LABEL, watchSessionId, hostId, ts]);
}

export async function watchSealedDigest(sealed: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sealed)),
  );
  return toBase64Url(digest);
}

export async function signWatchProof(privateKey: WatchCryptoKey, message: string): Promise<string> {
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(message),
    ),
  );
  return toBase64Url(signature);
}

export async function verifyWatchProof(
  publicKey: string,
  message: string,
  proof: string,
): Promise<boolean> {
  if (!PROOF_PATTERN.test(proof)) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      fromBase64Url(publicKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      fromBase64Url(proof),
      new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}

async function deriveGrantKey(
  privateKey: WatchCryptoKey,
  publicKey: WatchCryptoKey,
  salt: Uint8Array<ArrayBuffer>,
): Promise<WatchCryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: new TextEncoder().encode(WATCH_REQUEST_GRANT_INFO),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealWatchRequest(
  hostWatchKey: string,
  hostId: string,
  ticketId: string,
  request: WatchRelayRequest,
): Promise<string> {
  const recipient = await crypto.subtle.importKey(
    "raw",
    fromBase64Url(hostWatchKey),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const key = await deriveGrantKey(ephemeral.privateKey, recipient, ephemeralPublic);
  const iv = crypto.getRandomValues(new Uint8Array(REPLY_IV_BYTES));
  const payload = {
    id: request.id,
    ts: request.ts,
    responseKey: request.responseKey,
    command: JSON.stringify(request.command),
  };
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(watchRequestNonce(hostId, ticketId)),
      },
      key,
      new TextEncoder().encode(JSON.stringify(payload)),
    ),
  );
  return toBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        v: WATCH_REQUEST_GRANT_VERSION,
        epk: toBase64Url(ephemeralPublic),
        iv: toBase64Url(iv),
        ct: toBase64Url(ciphertext),
      }),
    ),
  );
}

export async function openWatchRequest(
  privateKey: WatchCryptoKey,
  hostId: string,
  ticketId: string,
  sealed: string,
): Promise<WatchRelayRequest> {
  const envelope: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(sealed)));
  if (
    !isRecord(envelope) ||
    envelope.v !== WATCH_REQUEST_GRANT_VERSION ||
    !isString(envelope.epk) ||
    !isString(envelope.iv) ||
    !isString(envelope.ct)
  ) {
    throw new Error("The watch request envelope is invalid.");
  }
  const ephemeralPublic = fromBase64Url(envelope.epk);
  const sender = await crypto.subtle.importKey(
    "raw",
    ephemeralPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const key = await deriveGrantKey(privateKey, sender, ephemeralPublic);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64Url(envelope.iv),
      additionalData: new TextEncoder().encode(watchRequestNonce(hostId, ticketId)),
    },
    key,
    fromBase64Url(envelope.ct),
  );
  const decoded: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  return decodeWatchRelayRequest(decoded);
}

export function decodeWatchRelayRequest(value: unknown): WatchRelayRequest {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !ID_PATTERN.test(value.id) ||
    !isNumber(value.ts) ||
    !Number.isSafeInteger(value.ts) ||
    !isString(value.responseKey) ||
    !isString(value.command)
  ) {
    throw new Error("The watch request is invalid.");
  }
  if (fromBase64Url(value.responseKey).byteLength !== RESPONSE_KEY_BYTES) {
    throw new Error("The watch response key is invalid.");
  }
  const command = decodeWatchCommand(value.command);
  if (!command) throw new Error("The watch command is invalid.");
  return { id: value.id, ts: value.ts, responseKey: value.responseKey, command };
}

async function importReplyKey(responseKey: string): Promise<WatchCryptoKey> {
  const raw = fromBase64Url(responseKey);
  if (raw.byteLength !== RESPONSE_KEY_BYTES) {
    throw new Error("The watch response key is invalid.");
  }
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function sealWatchReply(
  responseKey: string,
  requestId: string,
  reply: string,
): Promise<string> {
  const key = await importReplyKey(responseKey);
  const iv = crypto.getRandomValues(new Uint8Array(REPLY_IV_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(requestId) },
      key,
      new TextEncoder().encode(reply),
    ),
  );
  const sealed = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  sealed.set(iv, 0);
  sealed.set(ciphertext, iv.byteLength);
  return toBase64Url(sealed);
}

export async function openWatchReply(
  responseKey: string,
  requestId: string,
  sealed: string,
): Promise<string> {
  const bytes = fromBase64Url(sealed);
  if (bytes.byteLength <= REPLY_IV_BYTES) throw new Error("The watch reply is invalid.");
  const key = await importReplyKey(responseKey);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, REPLY_IV_BYTES),
      additionalData: new TextEncoder().encode(requestId),
    },
    key,
    bytes.slice(REPLY_IV_BYTES),
  );
  return new TextDecoder().decode(plaintext);
}

export function decodeWatchRelayHttpRequest(value: unknown): WatchRelayHttpRequest | null {
  if (
    !isRecord(value) ||
    value.v !== WATCH_RELAY_VERSION ||
    !isNumber(value.ts) ||
    !Number.isSafeInteger(value.ts) ||
    !isString(value.sealed) ||
    value.sealed.length === 0 ||
    value.sealed.length > WATCH_RELAY_SEALED_LIMIT ||
    !BASE64URL_PATTERN.test(value.sealed) ||
    !isString(value.proof) ||
    !PROOF_PATTERN.test(value.proof)
  ) {
    return null;
  }
  return { v: WATCH_RELAY_VERSION, ts: value.ts, sealed: value.sealed, proof: value.proof };
}

export function decodeWatchTicketRequest(value: unknown): WatchTicketRequest | null {
  if (
    !isRecord(value) ||
    !isString(value.hostId) ||
    !HOST_ID_PATTERN.test(value.hostId) ||
    !isNumber(value.ts) ||
    !Number.isSafeInteger(value.ts) ||
    !isString(value.proof) ||
    !PROOF_PATTERN.test(value.proof)
  ) {
    return null;
  }
  return { hostId: value.hostId, ts: value.ts, proof: value.proof };
}

export function watchClockAccepts(ts: number, now: number): boolean {
  return Math.abs(now - ts) <= WATCH_RELAY_CLOCK_SKEW_MS;
}

export function decodeWatchCommand(text: string): WatchCommand | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const { type, serverId, agentId } = value;
  if (type === "refresh") {
    return boundedString(value.language, 35) ? { type, language: value.language } : { type };
  }
  if (type === "pair") {
    return isString(value.publicKey) && RAW_P256_KEY_PATTERN.test(value.publicKey)
      ? { type, publicKey: value.publicKey }
      : null;
  }
  if (type === "avatars") {
    if (
      !Array.isArray(value.names) ||
      value.names.length === 0 ||
      value.names.length > WATCH_AGENT_LIMIT
    ) {
      return null;
    }
    const valid = value.names.filter(
      (item): item is string => isString(item) && AVATAR_NAME_PATTERN.test(item),
    );
    return valid.length === value.names.length ? { type, names: valid } : null;
  }
  if (type === "widgetPush") {
    if (
      !isString(value.token) ||
      !WATCH_WIDGET_PUSH_TOKEN_PATTERN.test(value.token) ||
      (value.environment !== "production" && value.environment !== "development")
    ) {
      return null;
    }
    return { type, token: value.token, environment: value.environment };
  }
  if (type === "wearPush") {
    return isString(value.token) && ANDROID_PUSH_TOKEN_PATTERN.test(value.token)
      ? { type, token: value.token }
      : null;
  }
  if (type === "sendChannel" || type === "readChannel") {
    const { channelId, messageId } = value;
    if (!boundedString(serverId) || !boundedString(channelId)) return null;
    if (type === "readChannel") return { type, serverId, channelId };
    if (!boundedString(value.text, COMMAND_TEXT_LIMIT) || !value.text.trim()) return null;
    if (messageId === undefined) return { type, serverId, channelId, text: value.text };
    return isString(messageId) && MESSAGE_ID_PATTERN.test(messageId)
      ? { type, serverId, channelId, text: value.text, messageId: messageId.toLowerCase() }
      : null;
  }
  if (!boundedString(serverId) || !boundedString(agentId)) return null;
  switch (type) {
    case "approve":
    case "deny":
      return boundedString(value.requestId)
        ? { type, serverId, agentId, requestId: value.requestId }
        : null;
    case "answer": {
      if (!boundedString(value.requestId) || !isRecord(value.answers)) return null;
      const entries = Object.entries(value.answers);
      if (entries.length === 0 || entries.length > ANSWER_LIMIT) return null;
      const answers: Record<string, readonly string[]> = {};
      for (const [questionId, values] of entries) {
        if (!boundedString(questionId) || !Array.isArray(values)) return null;
        if (values.length === 0 || values.length > ANSWER_LIMIT) return null;
        const texts = values.filter((item): item is string =>
          boundedString(item, COMMAND_TEXT_LIMIT),
        );
        if (texts.length !== values.length) return null;
        answers[questionId] = texts;
      }
      return { type, serverId, agentId, requestId: value.requestId, answers };
    }
    case "send": {
      if (!boundedString(value.text, COMMAND_TEXT_LIMIT) || !value.text.trim()) return null;
      const { messageId } = value;
      if (messageId === undefined) return { type, serverId, agentId, text: value.text };
      return isString(messageId) && MESSAGE_ID_PATTERN.test(messageId)
        ? { type, serverId, agentId, text: value.text, messageId: messageId.toLowerCase() }
        : null;
    }
    case "stop":
      return boundedString(value.turnId) ? { type, serverId, agentId, turnId: value.turnId } : null;
    case "open":
    case "read":
      return { type, serverId, agentId };
    default:
      return null;
  }
}

export function watchText(
  value: string | null | undefined,
  limit = WATCH_TEXT_LIMIT,
): string | null {
  const text = value?.trim();
  if (!text) return null;
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

export function watchTimestamp(value: string | null | undefined): Pick<WatchAgent, "updatedAt"> {
  const updatedAt = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(updatedAt) ? { updatedAt } : {};
}

export async function watchAvatarName(
  agentId: string,
  avatar: { readonly mimeType: string; readonly version: string },
): Promise<string | null> {
  const extension = AVATAR_EXTENSIONS[avatar.mimeType];
  if (!extension) return null;
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${agentId}\n${avatar.version}`),
    ),
  );
  return `${toBase64Url(digest).slice(0, 32)}.${extension}`;
}

export function watchAgentsWithinLimit<T extends Pick<WatchAgent, "serverId" | "state">>(
  agents: readonly T[],
): T[] {
  const kept = new Set(agents.filter((agent) => agent.state === "waiting"));
  const byServer = new Map<string, T[]>();
  for (const agent of agents) {
    if (kept.has(agent)) continue;
    const queue = byServer.get(agent.serverId) ?? [];
    queue.push(agent);
    byServer.set(agent.serverId, queue);
  }
  const queues = [...byServer.values()];
  let room = Math.max(0, WATCH_AGENT_LIMIT - kept.size);
  for (let index = 0; room > 0 && queues.some((queue) => index < queue.length); index += 1) {
    for (const queue of queues) {
      const agent = queue[index];
      if (!agent || room === 0) continue;
      kept.add(agent);
      room -= 1;
    }
  }
  return agents.filter((agent) => kept.has(agent)).slice(0, WATCH_AGENT_LIMIT);
}

export function watchChannelsWithinLimit<T extends Pick<WatchChannel, "unread" | "working">>(
  channels: readonly T[],
): T[] {
  const active = (channel: T) => channel.unread > 0 || channel.working;
  const room = Math.max(0, WATCH_CHANNEL_LIMIT - channels.filter(active).length);
  let others = 0;
  return channels
    .filter((channel) => {
      if (active(channel)) return true;
      others += 1;
      return others <= room;
    })
    .slice(0, WATCH_CHANNEL_LIMIT);
}

export function formatWatchApprovalCommand(command: string): string {
  const match = SHELL_WRAPPER.exec(command);
  return match?.[1] ?? match?.[2] ?? command;
}

export function shortWatchPath(path: string): string {
  return path.replace(HOME_FOLDER, "~");
}

export function shrunkWatchSnapshots(snapshot: WatchSnapshot): WatchSnapshot[] {
  if (snapshot.state !== "ready") return [snapshot];
  const replies = (limit: number | null) =>
    snapshot.agents.map((agent) => ({
      ...agent,
      reply: limit === null ? null : watchText(agent.reply, limit),
      detail: limit === null ? null : agent.detail,
    }));
  const fewer = (count: number) => {
    const waiting = snapshot.agents.filter((agent) => agent.state === "waiting");
    const others = snapshot.agents.filter((agent) => agent.state !== "waiting").slice(0, count);
    const kept = new Set([...waiting, ...others].map((agent) => agent.id));
    return replies(null).filter((agent) => kept.has(agent.id));
  };
  return [
    snapshot,
    { ...snapshot, agents: replies(300) },
    { ...snapshot, agents: replies(null) },
    { ...snapshot, agents: fewer(20) },
    { ...snapshot, agents: fewer(5) },
    { ...snapshot, agents: fewer(0) },
  ];
}

export interface WatchRelayIngress {
  acquireWatchRelay(): () => void;
  authEpoch(): number | null;
}

export interface WatchRelayCommandRunner {
  run(
    member: WatchRelayMember,
    command: WatchCommand,
    context: WatchRelayContext,
  ): Effect.Effect<WatchCommandReply, WatchRelayError>;
}

export interface WatchRelayServiceOptions {
  readonly hostId: () => string | null;
  readonly key: Effect.Effect<WatchRelayKey | null>;
  readonly wanted: WatchRelayWantedStore;
  readonly ingress: WatchRelayIngress;
  readonly verifyTicket: (ticket: string) => Effect.Effect<WatchTicketClaims, WatchRelayError>;
  readonly member: (membershipId: string, role: WatchMemberRole) => WatchRelayMember | null;
  readonly commands: () => WatchRelayCommandRunner | null;
  readonly now?: () => number;
}

const answer = (status: WatchRelayHostStatus): WatchIngressAnswer => ({ status });

export class WatchRelayService {
  readonly #options: WatchRelayServiceOptions;
  readonly #now: () => number;
  readonly #seen = new Map<string, number>();
  readonly #languages = new Map<string, string>();
  readonly #scope = Scope.makeUnsafe();
  #loadedKey: WatchRelayKey | null = null;
  #keyLoaded = false;
  #release: (() => void) | null = null;
  #holdFiber: Fiber.Fiber<void, never> | null = null;
  #heldUntil = 0;
  #disposed = false;

  constructor(options: WatchRelayServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  available(): boolean {
    return this.#loadedKey !== null;
  }

  readonly #loadKey = Effect.fn("WatchRelay.loadKey")(function* (this: WatchRelayService) {
    if (!this.#keyLoaded) {
      this.#loadedKey = yield* this.#options.key;
      this.#keyLoaded = true;
    }
    return this.#loadedKey;
  });

  readonly start = Effect.fn("WatchRelay.start")(function* (this: WatchRelayService) {
    yield* this.#options.wanted.load().pipe(Effect.ignore);
    yield* this.#loadKey();
    yield* this.#hold(this.#options.wanted.get().wantedUntil);
  });

  readonly setup = Effect.fn("WatchRelay.setup")(function* (
    this: WatchRelayService,
  ): Effect.fn.Return<WatchRelaySetup | null> {
    const hostId = this.#options.hostId();
    const key = yield* this.#loadKey();
    if (!hostId || !key) return null;
    yield* this.#want();
    return { hostId, watchKey: key.publicKey };
  });

  readonly deliver = Effect.fn("WatchRelay.deliver")(function* (
    this: WatchRelayService,
    delivery: WatchIngressDelivery,
  ): Effect.fn.Return<WatchIngressAnswer> {
    const hostId = this.#options.hostId();
    const key = yield* this.#loadKey();
    const commands = this.#options.commands();
    if (!hostId || !key || !commands) return answer(503);
    const verified = yield* this.#options.verifyTicket(delivery.ticket).pipe(Effect.result);
    if (Result.isFailure(verified)) return answer(401);
    const claims = verified.success;
    if (claims.hostId !== hostId) return answer(403);
    const epoch = this.#options.ingress.authEpoch();
    if (epoch === null || claims.authEpoch !== epoch) return answer(401);
    const member = this.#options.member(claims.membershipId, claims.role) ?? {
      id: claims.membershipId,
      userId: claims.userId,
      role: claims.role,
      disabled: false,
    };
    if (member.disabled) return answer(403);
    if (!watchClockAccepts(delivery.ts, this.#now())) return answer(401);
    const proven = yield* Effect.tryPromise({
      try: async () =>
        verifyWatchProof(
          claims.clientPublicKey,
          watchProofMessage(
            hostId,
            claims.jti,
            await watchSealedDigest(delivery.sealed),
            delivery.ts,
          ),
          delivery.proof,
        ),
      catch: (cause) => new WatchRelayError({ message: "Watch proof verification failed.", cause }),
    }).pipe(Effect.orElseSucceed(() => false));
    if (!proven) return answer(401);
    const opened = yield* Effect.tryPromise({
      try: () => openWatchRequest(key.privateKey, hostId, claims.jti, delivery.sealed),
      catch: (cause) =>
        new WatchRelayError({ message: "Watch request could not be opened.", cause }),
    }).pipe(Effect.result);
    if (Result.isFailure(opened)) return answer(400);
    const request = opened.success;
    if (!this.#firstSight(request.id)) return answer(400);
    yield* this.#want();
    const context: WatchRelayContext = {
      hostId,
      watchKey: key.publicKey,
      language: this.#language(claims.watchSessionId, request.command),
    };
    const exit = yield* commands.run(member, request.command, context).pipe(Effect.exit);
    const reply: WatchCommandReply = Exit.isSuccess(exit)
      ? exit.value
      : { result: { ok: false, error: "failed", message: "" }, snapshot: null };
    const sealed = yield* this.#seal(request, reply).pipe(Effect.result);
    if (Result.isFailure(sealed)) return answer(503);
    return { status: 200, sealed: sealed.success };
  });

  readonly dispose = Effect.fn("WatchRelay.dispose")(function* (this: WatchRelayService) {
    this.#disposed = true;
    const fiber = this.#holdFiber;
    this.#holdFiber = null;
    if (fiber) {
      yield* Fiber.interrupt(fiber);
    }
    this.#release?.();
    this.#release = null;
    yield* Scope.close(this.#scope, Exit.void);
  });

  #language(watchSessionId: string, command: WatchCommand): string | undefined {
    if (command.type === "refresh" && command.language) {
      this.#languages.delete(watchSessionId);
      this.#languages.set(watchSessionId, command.language);
      if (this.#languages.size > LANGUAGE_LIMIT) {
        const oldest = this.#languages.keys().next().value;
        if (oldest !== undefined) this.#languages.delete(oldest);
      }
    }
    return this.#languages.get(watchSessionId);
  }

  #firstSight(requestId: string): boolean {
    const now = this.#now();
    for (const [id, expiresAt] of this.#seen) {
      if (expiresAt > now && this.#seen.size < REPLAY_LIMIT) break;
      this.#seen.delete(id);
    }
    if (this.#seen.has(requestId)) return false;
    this.#seen.set(requestId, now + REPLAY_WINDOW_MS);
    return true;
  }

  readonly #seal = Effect.fn("WatchRelay.seal")(function* (
    this: WatchRelayService,
    request: WatchRelayRequest,
    reply: WatchCommandReply,
  ) {
    const text = fittedWatchReply(reply);
    return yield* Effect.tryPromise({
      try: () => sealWatchReply(request.responseKey, request.id, text),
      catch: (cause) => new WatchRelayError({ message: "Watch reply could not be sealed.", cause }),
    });
  });

  readonly #want = Effect.fn("WatchRelay.want")(function* (this: WatchRelayService) {
    const until = this.#now() + WATCH_SESSION_TTL_MS;
    if (until - this.#options.wanted.get().wantedUntil >= WANTED_WRITE_STEP_MS) {
      yield* this.#options.wanted.set({ wantedUntil: until }).pipe(Effect.ignore);
    }
    yield* this.#hold(until);
  });

  readonly #hold = Effect.fn("WatchRelay.hold")(function* (
    this: WatchRelayService,
    until: number,
  ): Effect.fn.Return<void> {
    if (this.#disposed) return;
    this.#heldUntil = Math.max(this.#heldUntil, until);
    const remaining = this.#heldUntil - this.#now();
    if (remaining <= 0) {
      const existing = this.#holdFiber;
      this.#holdFiber = null;
      if (existing) yield* Fiber.interrupt(existing);
      this.#release?.();
      this.#release = null;
      return;
    }
    this.#release ??= this.#options.ingress.acquireWatchRelay();
    const existing = this.#holdFiber;
    this.#holdFiber = null;
    if (existing) yield* Fiber.interrupt(existing);
    const delayMs = Math.min(remaining, TIMER_LIMIT_MS);
    const self = this;
    this.#holdFiber = yield* Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(Effect.suspend(() => self.#hold(self.#heldUntil))),
      Effect.forkIn(this.#scope),
    );
  });
}

export class WatchRelay extends Context.Service<WatchRelay, WatchRelayService>()(
  "t3/openbot/watchRelay",
) {}

export function fittedWatchReply({ result, snapshot }: WatchCommandReply): string {
  const fits = (text: string) => Buffer.byteLength(text) <= REPLY_PLAINTEXT_LIMIT;
  if (snapshot) {
    for (const candidate of shrunkWatchSnapshots(snapshot)) {
      const text = JSON.stringify({ ...result, snapshot: JSON.stringify(candidate) });
      if (fits(text)) return text;
    }
    return JSON.stringify(result);
  }
  const whole = JSON.stringify(result);
  if (fits(whole) || !result.ok || !result.avatars) return whole;
  const avatars: Record<string, string> = {};
  let totalBytes = 0;
  for (const [name, data] of Object.entries(result.avatars)) {
    if (totalBytes + data.length > AVATAR_REPLY_LIMIT) break;
    if (!fits(JSON.stringify({ ...result, avatars: { ...avatars, [name]: data } }))) break;
    avatars[name] = data;
    totalBytes += data.length;
  }
  return JSON.stringify({ ...result, avatars });
}

export interface WatchWidgetPush {
  readonly token: string;
  readonly environment: WatchPushEnvironment;
}

export interface WatchWearPush {
  readonly token: string;
  readonly urgent: boolean;
}

type WatchPushTarget =
  | { readonly kind: "widget"; readonly push: WatchWidgetPush }
  | { readonly kind: "wear"; readonly token: string };

export type WatchPushKind = WatchPushTarget["kind"];

export interface WatchAgentViewState {
  readonly state: WatchAgentState;
  readonly waits: readonly string[];
  readonly reply: string | null;
  readonly updatedAt: string | null;
  readonly unread: number;
}

export interface WatchWidgetPushOptions {
  readonly readView: (member: {
    readonly id: string;
    readonly role: WatchMemberRole;
  }) => ReadonlyMap<string, WatchAgentViewState>;
  readonly memberActive: (memberId: string) => boolean;
  readonly send: (push: WatchWidgetPush) => Effect.Effect<"sent" | "gone", WatchWidgetPushFailure>;
  readonly sendWear: (
    push: WatchWearPush,
  ) => Effect.Effect<"sent" | "gone", WatchWidgetPushFailure>;
  readonly now?: () => number;
}

interface RegisteredPushToken {
  readonly key: string;
  target: WatchPushTarget;
  registeredAt: number;
  sentAt: number | null;
  pending: { readonly fiber: Fiber.Fiber<void, never>; readonly at: number } | null;
  urgent: boolean;
  sending: boolean;
  again: boolean;
}

interface RegisteredWatchMember {
  readonly id: string;
  role: WatchMemberRole;
  view: ReadonlyMap<string, WatchAgentViewState>;
  readonly tokens: Map<string, RegisteredPushToken>;
}

export class WatchWidgetPushService {
  readonly #options: WatchWidgetPushOptions;
  readonly #now: () => number;
  readonly #members = new Map<string, RegisteredWatchMember>();
  #flushFiber: Fiber.Fiber<void, never> | null = null;
  #expiryFiber: { readonly fiber: Fiber.Fiber<void, never>; readonly at: number } | null = null;
  #scope = Scope.makeUnsafe();

  constructor(options: WatchWidgetPushOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  readonly register = Effect.fn("WatchWidgetPush.register")(function* (
    this: WatchWidgetPushService,
    relayMember: Pick<WatchRelayMember, "id" | "role">,
    push: WatchWidgetPush,
  ) {
    yield* this.#register(relayMember, { kind: "widget", push });
  });

  readonly registerWear = Effect.fn("WatchWidgetPush.registerWear")(function* (
    this: WatchWidgetPushService,
    relayMember: Pick<WatchRelayMember, "id" | "role">,
    token: string,
  ) {
    yield* this.#register(relayMember, { kind: "wear", token });
  });

  readonly notifyChange = Effect.fn("WatchWidgetPush.notifyChange")(function* (
    this: WatchWidgetPushService,
  ) {
    if (this.#flushFiber || this.#members.size === 0) return;
    const self = this;
    this.#flushFiber = yield* Effect.sleep(Duration.millis(EVENT_DELAY_MS)).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          self.#flushFiber = null;
          return self.#flush();
        }),
      ),
      Effect.forkIn(this.#scope),
    );
  });

  readonly flushNow = Effect.fn("WatchWidgetPush.flushNow")(function* (
    this: WatchWidgetPushService,
  ) {
    if (this.#flushFiber) {
      const existing = this.#flushFiber;
      this.#flushFiber = null;
      yield* Fiber.interrupt(existing);
    }
    yield* this.#flush();
  });

  tokenCount(memberId: string, kind?: WatchPushKind): number {
    const tokens = Array.from(this.#members.get(memberId)?.tokens.values() ?? []);
    return kind ? tokens.filter((token) => token.target.kind === kind).length : tokens.length;
  }

  readonly dispose = Effect.fn("WatchWidgetPush.dispose")(function* (this: WatchWidgetPushService) {
    for (const member of Array.from(this.#members.values())) {
      yield* this.#forgetMember(member);
    }
    if (this.#flushFiber) {
      const existing = this.#flushFiber;
      this.#flushFiber = null;
      yield* Fiber.interrupt(existing);
    }
    yield* Scope.close(this.#scope, Exit.void);
    this.#scope = Scope.makeUnsafe();
  }, Effect.uninterruptible);

  readonly #register = Effect.fn("WatchWidgetPush.registerTarget")(function* (
    this: WatchWidgetPushService,
    relayMember: Pick<WatchRelayMember, "id" | "role">,
    target: WatchPushTarget,
  ) {
    const now = this.#now();
    const existing = this.#members.get(relayMember.id);
    const member: RegisteredWatchMember = existing ?? {
      id: relayMember.id,
      role: relayMember.role,
      view: this.#options.readView({ id: relayMember.id, role: relayMember.role }),
      tokens: new Map(),
    };
    member.role = relayMember.role;
    if (!existing) {
      this.#members.set(member.id, member);
    }
    const key = targetKey(target);
    const token: RegisteredPushToken = member.tokens.get(key) ?? {
      key,
      target,
      registeredAt: now,
      sentAt: null,
      pending: null,
      urgent: false,
      sending: false,
      again: false,
    };
    token.target = target;
    token.registeredAt = now;
    member.tokens.delete(key);
    member.tokens.set(key, token);
    let sameKind = Array.from(member.tokens.values()).filter(
      (entry) => entry.target.kind === target.kind,
    ).length;
    for (const [entryKey, entry] of Array.from(member.tokens.entries())) {
      if (sameKind <= TOKENS_PER_MEMBER) break;
      if (entry.target.kind !== target.kind) continue;
      yield* this.#clearPending(entry);
      member.tokens.delete(entryKey);
      sameKind -= 1;
    }
    yield* this.#scheduleExpiry();
  });

  readonly #flush = Effect.fn("WatchWidgetPush.flush")(function* (this: WatchWidgetPushService) {
    yield* this.#forgetExpired();
    for (const member of Array.from(this.#members.values())) {
      if (!this.#options.memberActive(member.id)) {
        yield* this.#forgetMember(member);
        continue;
      }
      const view = this.#options.readView({ id: member.id, role: member.role });
      const change = diffWatchView(member.view, view);
      member.view = view;
      if (change === "none") continue;
      for (const token of Array.from(member.tokens.values())) {
        yield* this.#request(member, token, change === "wait");
      }
    }
  });

  readonly #request = Effect.fn("WatchWidgetPush.request")(function* (
    this: WatchWidgetPushService,
    member: RegisteredWatchMember,
    token: RegisteredPushToken,
    urgent: boolean,
  ): Effect.fn.Return<void> {
    token.urgent ||= urgent;
    if (token.sending) {
      token.again = true;
      return;
    }
    const now = this.#now();
    const interval = token.urgent ? WAIT_INTERVAL_MS : CHANGE_INTERVAL_MS;
    const at = token.sentAt === null ? now : Math.max(now, token.sentAt + interval);
    if (token.pending && token.pending.at <= at) return;
    yield* this.#clearPending(token);
    const delay = Math.max(0, at - now);
    const self = this;
    const runSend = Effect.suspend(() => {
      token.pending = null;
      return self.#send(member, token);
    });
    if (delay === 0) {
      const fiber = yield* runSend.pipe(
        Effect.uninterruptible,
        Effect.forkIn(this.#scope, { startImmediately: true }),
      );
      token.pending = { fiber, at };
    } else {
      const fiber = yield* Effect.sleep(Duration.millis(delay)).pipe(
        Effect.andThen(runSend),
        Effect.forkIn(this.#scope),
      );
      token.pending = { fiber, at };
    }
  });

  readonly #send = Effect.fn("WatchWidgetPush.send")(function* (
    this: WatchWidgetPushService,
    member: RegisteredWatchMember,
    token: RegisteredPushToken,
  ): Effect.fn.Return<void> {
    if (this.#members.get(member.id) !== member || member.tokens.get(token.key) !== token) return;
    const { target, urgent } = token;
    token.sending = true;
    token.urgent = false;
    token.again = false;
    token.sentAt = this.#now();
    const sent =
      target.kind === "widget"
        ? this.#options.send(target.push)
        : this.#options.sendWear({ token: target.token, urgent });
    const result = yield* sent.pipe(Effect.orElseSucceed(() => "sent" as const));
    if (result === "gone") {
      yield* this.#forgetToken(member, token);
    }
    token.sending = false;
    if (token.again && member.tokens.get(token.key) === token) {
      yield* this.#request(member, token, false);
    }
  });

  readonly #forgetExpired = Effect.fn("WatchWidgetPush.forgetExpired")(function* (
    this: WatchWidgetPushService,
  ) {
    const oldest = this.#now() - TOKEN_LIFETIME_MS;
    for (const member of Array.from(this.#members.values())) {
      for (const token of Array.from(member.tokens.values())) {
        if (token.registeredAt <= oldest) yield* this.#forgetToken(member, token);
      }
    }
  });

  readonly #scheduleExpiry = Effect.fn("WatchWidgetPush.scheduleExpiry")(function* (
    this: WatchWidgetPushService,
  ): Effect.fn.Return<void> {
    let first = Number.POSITIVE_INFINITY;
    for (const member of this.#members.values()) {
      for (const token of member.tokens.values()) {
        first = Math.min(first, token.registeredAt + TOKEN_LIFETIME_MS);
      }
    }
    if (this.#expiryFiber && this.#expiryFiber.at === first) return;
    if (this.#expiryFiber) {
      const existing = this.#expiryFiber.fiber;
      this.#expiryFiber = null;
      yield* Fiber.interrupt(existing);
    }
    if (!Number.isFinite(first)) return;
    const self = this;
    const fiber = yield* Effect.sleep(Duration.millis(Math.max(0, first - this.#now()))).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          self.#expiryFiber = null;
          yield* self.#forgetExpired();
          yield* self.#scheduleExpiry();
        }),
      ),
      Effect.forkIn(this.#scope),
    );
    this.#expiryFiber = { fiber, at: first };
  });

  readonly #forgetToken = Effect.fn("WatchWidgetPush.forgetToken")(function* (
    this: WatchWidgetPushService,
    member: RegisteredWatchMember,
    token: RegisteredPushToken,
  ) {
    yield* this.#clearPending(token);
    if (member.tokens.get(token.key) === token) member.tokens.delete(token.key);
    if (member.tokens.size === 0) yield* this.#forgetMember(member);
  });

  readonly #forgetMember = Effect.fn("WatchWidgetPush.forgetMember")(function* (
    this: WatchWidgetPushService,
    member: RegisteredWatchMember,
  ) {
    for (const token of Array.from(member.tokens.values())) {
      yield* this.#clearPending(token);
    }
    member.tokens.clear();
    if (this.#members.get(member.id) === member) this.#members.delete(member.id);
    if (this.#members.size > 0) return;
    if (this.#expiryFiber) {
      const existing = this.#expiryFiber.fiber;
      this.#expiryFiber = null;
      yield* Fiber.interrupt(existing);
    }
  });

  readonly #clearPending = Effect.fn("WatchWidgetPush.clearPending")(function* (
    this: WatchWidgetPushService,
    token: RegisteredPushToken,
  ) {
    if (token.pending) {
      const fiber = token.pending.fiber;
      token.pending = null;
      yield* Fiber.interrupt(fiber);
    }
  });
}

function targetKey(target: WatchPushTarget): string {
  return target.kind === "widget" ? `widget:${target.push.token}` : `wear:${target.token}`;
}

export function diffWatchView(
  before: ReadonlyMap<string, WatchAgentViewState>,
  after: ReadonlyMap<string, WatchAgentViewState>,
): "none" | "change" | "wait" {
  let change: "none" | "change" = before.size === after.size ? "none" : "change";
  for (const [agentId, now] of after) {
    const was = before.get(agentId);
    if (now.waits.some((wait) => !was?.waits.includes(wait))) return "wait";
    if (
      !was ||
      was.state !== now.state ||
      was.waits.length !== now.waits.length ||
      was.reply !== now.reply ||
      was.updatedAt !== now.updatedAt ||
      now.unread > was.unread
    ) {
      change = "change";
    }
  }
  return change;
}

export function createWatchRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
