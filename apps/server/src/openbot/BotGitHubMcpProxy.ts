// oxlint-disable effecttsgo/node-builtin-import -- Loopback GitHub MCP StreamableHTTP proxy uses node:http and node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { OpenBotChannelError } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import {
  type BotGitHub,
  type GitHubAccessChangeEvent,
  redactGitHubSecrets,
  registerGitHubSecretValue,
} from "./BotGitHub.ts";

const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

export const GITHUB_CONNECTOR_MCP_SERVER_ID = "openbot-github";
export const GITHUB_CONNECTOR_MCP_SERVER_NAME = "github";
export const GITHUB_COPILOT_MCP_URL = "https://api.githubcopilot.com/mcp/";
export const GITHUB_TEXT_PAGES_HEADER = "x-openbot-github-text-pages";

export const GITHUB_RESULT_BYTES = 40_000;
export const MAX_PENDING_BYTES = 8 * 1024 * 1024;
export const PAGE_LIFETIME_MS = 5 * 60_000;

const UPSTREAM_TIMEOUT_MS = 5 * 60_000;
const UPSTREAM_CONNECT_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_SEARCH_REPOS_PER_QUERY = 5;
const MCP_PROTOCOL_VERSION = "2025-03-26";
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;
const SAFE_REPO_RE = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u;
const QUERY_REPO_RE = /\brepo:([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\b/giu;
const QUERY_OWNER_RE = /\b(?:org|user):([A-Za-z0-9._-]+)\b/giu;
const REPO_URI_RE = /^repo:\/\/([^/]+)\/([^/]+)(?:\/|$)/u;
const REPO_URI_EMBEDDED_RE =
  /\brepo:\/\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)(?:\/|[\s"'`)\]}]|$)/gu;
const GITHUB_URL_REPO_RE =
  /^https?:\/\/(?:api\.)?github\.com\/(?:repos\/)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)(?:[/?#]|$)/iu;
const GITHUB_URL_REPO_EMBEDDED_RE =
  /https?:\/\/(?:api\.)?github\.com\/(?:repos\/)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)(?:[/?#\s"'`)\]}]|$)/giu;
const CURSOR_RE = /^([a-f0-9-]{36})\.([1-9]\d{0,6})$/u;

const SECRET_KEY_RE =
  /^(?:[A-Za-z0-9_.-]{0,64}(?:password|passwd|passphrase|secret|token|credential|authorization|cookie|api[_-]?key|private[_-]?key|signing[_-]?key)[A-Za-z0-9_.-]{0,64}|keys?)$/iu;
const HEADER_KEY_RE = /^headers$/iu;

const MISSING_PERMISSION = "Resource not accessible by integration";
export const REPOSITORY_CREATION_HINT =
  'OpenBot cannot create repositories for this owner. GitHub needs the "Administration: write" permission of the ' +
  "OpenBotGit app on that account. An owner of the account installs OpenBotGit there, or approves its pending " +
  "permission request, in GitHub settings: Applications > Installed GitHub Apps (for an organization, in the " +
  "organization settings). Organization policy can also block repository creation. Tell the user this, and do " +
  "not try another credential. The user can also create the repository on github.com.";
const NOT_FOUND_OR_REFUSED = /\b40[34]\b|Not Found/u;
const RATE_LIMIT = /rate limit/iu;
export const notVisibleHint = (repository: string): string =>
  `OpenBot cannot see ${repository} on GitHub. It does not exist, or it is a private repository where the OpenBot ` +
  'GitHub App is not installed: GitHub then answers "Not Found", and git answers "Write access to repository not ' +
  'granted". Check the owner and the name. When they are correct, tell the user to add the repository in OpenBot: ' +
  "Marketplace > Apps > GitHub > Choose repositories.";
const SAML_ENFORCEMENT = /SAML enforcement/iu;
export const singleSignOnHint = (owner: string): string =>
  `GitHub refused this request because the organization ${owner} uses single sign-on (SAML), and the GitHub ` +
  "sign-in of OpenBot does not have single sign-on access to it. This happens when the user signed in to GitHub " +
  "in OpenBot while their browser had no active single sign-on session for the organization. Repository " +
  'permissions are not the cause, and the "grant your OAuth token" step in the GitHub message does not apply to ' +
  "OpenBot. Do not try another credential. Tell the user to: 1. Open " +
  `https://github.com/orgs/${encodeURIComponent(owner)}/sso in their browser and complete the single sign-on. ` +
  '2. In OpenBot, open Marketplace > Apps > GitHub and click "Disconnect". On the GitHub page that opens, revoke ' +
  'OpenBotGit. 3. Click "Connect GitHub" and enter the code in the same browser. Then try again.';
const GITHUB_TOOL_SERVER_UNREACHABLE =
  "GitHub's MCP server could not be reached. Check your network connection and try again.";

export const GITHUB_PAGE_TOOL = {
  name: "openbot_read_result_page",
  description:
    "Read the next part of a large GitHub reply with its cursor. This never repeats the GitHub operation.",
  inputSchema: {
    type: "object",
    properties: { cursor: { type: "string" } },
    required: ["cursor"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
} as const;

export const GITHUB_MCP_PROXY_TOOLS = [
  "list_issues",
  "get_issue",
  "create_issue",
  "list_pulls",
  "get_pull",
  "get_file_contents",
  "search_code",
  "github_page",
  "openbot_read_result_page",
] as const;

export type GitHubMcpProxyToolName = (typeof GITHUB_MCP_PROXY_TOOLS)[number];

export interface GitHubMcpContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly uri?: string;
  readonly name?: string;
  readonly description?: string;
  readonly title?: string;
  readonly resource?: {
    readonly uri: string;
    readonly text?: string;
    readonly blob?: string;
    readonly mimeType?: string;
    readonly _meta?: Record<string, unknown>;
  };
  readonly _meta?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface GitHubMcpCallResult {
  readonly content: GitHubMcpContentBlock[];
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
  readonly _meta?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface GitHubMcpToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: Record<string, unknown>;
  readonly _meta?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface GitHubResultAccess {
  readonly user: symbol;
  source: symbol;
  readonly agentId: string | null;
  readonly owner: string | null;
  readonly name: string | null;
  readonly accountKey?: string | null | undefined;
}

export interface GitHubPageClearTarget {
  readonly agentId?: string | undefined;
  readonly accountKey?: string | undefined;
  readonly owner?: string | undefined;
  readonly repo?: string | undefined;
}

export interface GitHubAgentMcpConfig {
  readonly id: typeof GITHUB_CONNECTOR_MCP_SERVER_ID;
  readonly name: typeof GITHUB_CONNECTOR_MCP_SERVER_NAME;
  readonly transport: "http";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface GitHubMcpProxyOptions {
  readonly github: Pick<BotGitHub, "restRequest" | "snapshot"> & {
    readonly accountKeyForRepo?: (
      repoFullName?: string | null,
      login?: string | null,
    ) => string | null;
    readonly token?: (login?: string) => string | null;
    readonly tokenForRepo?: (repoFullName: string) => string | null;
    readonly accessToken?: (login?: string) => Effect.Effect<string | null>;
    readonly accessTokenForRepo?: (repoFullName: string) => Effect.Effect<string | null>;
    readonly repositoryToken?: (owner: string, name: string) => string | null;
    readonly canRead?: (
      owner: string,
      name: string,
      signal?: AbortSignal,
    ) => Effect.Effect<boolean | null>;
    readonly refused?: (token: string) => Effect.Effect<void>;
    readonly activeTokens?: () => ReadonlySet<string>;
    readonly onAccessChange?: (listener: (event: GitHubAccessChangeEvent) => void) => () => void;
    readonly onDisconnect?: (listener: () => void) => () => void;
  };
  readonly allowedReposForAgent: (agentId: string) => ReadonlyArray<string> | null | undefined;
  readonly httpFetch?: typeof fetch;
  readonly remoteMcpUrl?: string;
  readonly pageSizeChars?: number;
  readonly pageSizeBytes?: number;
  readonly maxCachedPages?: number;
  readonly maxPendingBytes?: number;
  readonly pageTtlMs?: number;
  readonly now?: () => number;
  readonly preferredPort?: number | null;
  readonly startServer?: boolean;
  readonly registerSecretValue?: (value: string) => void;
}

export interface GitHubMcpProxyCallInput {
  readonly agentId: string;
  readonly name: string;
  readonly arguments?: Record<string, unknown> | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === "string";

const jsonByteLength = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

const redactHeaderValues = (value: unknown): unknown => {
  if (typeof value === "string") return "[redacted]";
  if (Array.isArray(value)) return value.map(redactHeaderValues);
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactHeaderValues(v)]));
  }
  return value;
};

const toSecretSafeValue = (value: unknown, seen = new Set<object>(), depth = 0): unknown => {
  if (typeof value === "string") return redactGitHubSecrets(value);
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return `${value.toString()}n`;
  if (Array.isArray(value)) {
    if (seen.has(value) || depth >= 32) return "[circular]";
    seen.add(value);
    return value.map((item) => toSecretSafeValue(item, seen, depth + 1));
  }
  if (typeof value === "object") {
    if (seen.has(value) || depth >= 32) return "[circular]";
    seen.add(value);
    const entries = Object.entries(value as Record<string, unknown>);
    const secretPair = entries.some(
      ([k, v]) => (k === "name" || k === "key") && typeof v === "string" && SECRET_KEY_RE.test(v),
    );
    return Object.fromEntries(
      entries.map(([k, v]) => {
        const safeKey = redactGitHubSecrets(k);
        if (secretPair && k === "value") return [safeKey, "[redacted]"];
        if (SECRET_KEY_RE.test(k)) return [safeKey, "[redacted]"];
        const converted = toSecretSafeValue(v, seen, depth + 1);
        if (HEADER_KEY_RE.test(k) && v !== null && typeof v === "object") {
          return [safeKey, redactHeaderValues(converted)];
        }
        return [safeKey, converted];
      }),
    );
  }
  return redactGitHubSecrets(String(value));
};

const redactDeep = (value: unknown): unknown => toSecretSafeValue(value);

const failedResult = (text: string): GitHubMcpCallResult => ({
  isError: true,
  content: [{ type: "text", text }],
});

const resultOutcome = (result: GitHubMcpCallResult): string =>
  result.isError
    ? "GitHub reported an error."
    : "GitHub completed the operation. Do not repeat a write.";

const tooLargeResult = (result: GitHubMcpCallResult): GitHubMcpCallResult =>
  failedResult(
    `${resultOutcome(result)} The reply is too large to send. For reads, use smaller pages, select fewer fields or filter the data. Read large files in a local checkout.`,
  );

const maskBlockMetadata = <T extends { readonly _meta?: Record<string, unknown> | undefined }>(
  item: T,
): T => {
  if (!item._meta) return item;
  const masked = toSecretSafeValue(item._meta);
  return { ...item, _meta: isRecord(masked) ? masked : undefined };
};

const safeContentBlock = (input: GitHubMcpContentBlock): GitHubMcpContentBlock => {
  const block = maskBlockMetadata(input);
  if (block.type === "text" && typeof block.text === "string") {
    return { ...block, text: redactGitHubSecrets(block.text) };
  }
  if (block.type === "resource" && isRecord(block.resource)) {
    const resource = maskBlockMetadata(
      block.resource as {
        readonly uri: string;
        readonly text?: string;
        readonly _meta?: Record<string, unknown>;
      },
    );
    const uri = redactGitHubSecrets(String(resource.uri ?? ""));
    return {
      ...block,
      resource:
        typeof resource.text === "string"
          ? { ...resource, uri, text: redactGitHubSecrets(resource.text) }
          : { ...resource, uri },
    };
  }
  if (block.type === "resource_link") {
    return {
      ...block,
      ...(typeof block.uri === "string" ? { uri: redactGitHubSecrets(block.uri) } : {}),
      ...(typeof block.name === "string" ? { name: redactGitHubSecrets(block.name) } : {}),
      ...(typeof block.description === "string"
        ? { description: redactGitHubSecrets(block.description) }
        : {}),
      ...(typeof block.title === "string" ? { title: redactGitHubSecrets(block.title) } : {}),
    };
  }
  return block;
};

export const safeGitHubResult = (result: GitHubMcpCallResult): GitHubMcpCallResult => {
  const { content, ...details } = result;
  const masked = toSecretSafeValue(details);
  if (!isRecord(masked) || (result.structuredContent && !isRecord(masked.structuredContent))) {
    return failedResult(`${resultOutcome(result)} OpenBot could not mask the reply.`);
  }
  return {
    ...masked,
    content: content.map(safeContentBlock),
  };
};

/**
 * Splits a string into UTF-8 JSON-serialized byte-bounded chunks without ever splitting a UTF-16
 * surrogate pair across chunk boundaries (matching OpenBot `github-mcp-results.ts:92-117`).
 */
export const splitTextByUtf8JsonBytes = (text: string, maxJsonStringBytes: number): string[] => {
  if (text.length === 0) return [""];
  const room = Math.max(6, Math.trunc(maxJsonStringBytes));
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let high = Math.min(start + room, text.length);
    while (end < high) {
      const mid = Math.ceil((end + high) / 2);
      if (jsonByteLength(text.slice(start, mid)) - 2 <= room) end = mid;
      else high = mid - 1;
    }
    if (end <= start) {
      const firstCode = text.charCodeAt(start);
      const secondCode = text.charCodeAt(start + 1);
      end =
        firstCode >= 0xd800 && firstCode <= 0xdbff && secondCode >= 0xdc00 && secondCode <= 0xdfff
          ? start + 2
          : start + 1;
    } else if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      const next = text.charCodeAt(end);
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        end = end - 1 > start ? end - 1 : end + 1;
      }
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
};

function* splitBlocks(
  content: ReadonlyArray<GitHubMcpContentBlock>,
  blockBytes: number,
): Generator<GitHubMcpContentBlock> {
  for (const item of content) {
    if (
      item.type !== "text" ||
      typeof item.text !== "string" ||
      jsonByteLength(item) <= blockBytes
    ) {
      yield item;
      continue;
    }
    const room = blockBytes - jsonByteLength({ ...item, text: "" });
    if (room < 6) {
      yield item;
      continue;
    }
    for (const part of splitTextByUtf8JsonBytes(item.text, room)) {
      yield { ...item, text: part };
    }
  }
}

const withCursorNotice = (
  page: GitHubMcpCallResult,
  id: string,
  next: number,
): GitHubMcpCallResult => {
  const text = `[OpenBot split this result. Join text fragments in order. Call ${GITHUB_PAGE_TOOL.name} with cursor "${id}.${next}" within 5 minutes. Do not repeat the original call.]`;
  return { ...page, content: [...page.content, { type: "text", text }] };
};

interface PendingMcpResult {
  readonly pages: GitHubMcpContentBlock[][];
  readonly bytes: number;
  readonly access: GitHubResultAccess;
  readonly expiresAt: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface GitHubMcpResultsOptions {
  readonly maxResultBytes?: number;
  readonly maxPendingBytes?: number;
  readonly pageLifetimeMs?: number;
  readonly now?: () => number;
}

const scheduleUnrefTimeout = (
  callback: () => void,
  delayMs: number,
): ReturnType<typeof setTimeout> => {
  // oxlint-disable-next-line effecttsgo/global-timers -- Unref'd 5-minute page expiry timer matches upstream GitHubMcpResults.
  const timer = setTimeout(callback, delayMs);
  timer.unref?.();
  return timer;
};

/** Bounded UTF-8 MCP result pager (40 KB splits, 8 MiB cap, 5m unref'd expiry, cursor validation). */
export class GitHubMcpResults {
  readonly #pending = new Map<string, PendingMcpResult>();
  readonly #maxResultBytes: number;
  readonly #pageContentBytes: number;
  readonly #blockBytes: number;
  readonly #maxPendingBytes: number;
  readonly #pageLifetimeMs: number;
  readonly #now: () => number;
  #bytes = 0;

  constructor(options: GitHubMcpResultsOptions = {}) {
    this.#maxResultBytes = Math.max(
      1_024,
      Math.trunc(options.maxResultBytes ?? GITHUB_RESULT_BYTES),
    );
    this.#pageContentBytes = Math.max(512, this.#maxResultBytes - 512);
    this.#blockBytes = Math.max(256, this.#pageContentBytes - 256);
    this.#maxPendingBytes = Math.max(
      this.#maxResultBytes,
      Math.trunc(options.maxPendingBytes ?? MAX_PENDING_BYTES),
    );
    this.#pageLifetimeMs = Math.max(1_000, Math.trunc(options.pageLifetimeMs ?? PAGE_LIFETIME_MS));
    this.#now = options.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe()));
  }

  pendingBytes(): number {
    return this.#bytes;
  }

  pendingCount(): number {
    return this.#pending.size;
  }

  first(
    input: GitHubMcpCallResult,
    format: "text" | "optional" | "structured",
    access: GitHubResultAccess,
  ): GitHubMcpCallResult {
    if (jsonByteLength(input) > this.#maxPendingBytes) return tooLargeResult(input);
    const result = safeGitHubResult(input);
    const total = jsonByteLength(result);
    if (total <= this.#maxResultBytes) return result;
    if (total > this.#maxPendingBytes) return tooLargeResult(result);

    const { content, structuredContent, ...metadata } = result;
    let first: GitHubMcpCallResult = {
      ...metadata,
      ...(structuredContent !== undefined ? { structuredContent } : {}),
      content: [],
    };
    let items: ReadonlyArray<GitHubMcpContentBlock> = content;
    if (
      (format === "text" && structuredContent) ||
      jsonByteLength(first) > this.#pageContentBytes
    ) {
      if (!structuredContent) return tooLargeResult(result);
      const json = JSON.stringify(structuredContent);
      const parts = [...splitBlocks([{ type: "text", text: json }], this.#blockBytes)];
      const text = `${resultOutcome(result)} Join the next ${parts.length} text blocks as JSON, excluding cursor notices. Other content follows.`;
      first = {
        ...metadata,
        ...(format === "structured" ? { isError: true } : {}),
        content: [{ type: "text", text }],
      };
      if (jsonByteLength(first) > this.#pageContentBytes) return tooLargeResult(result);
      items = [
        ...parts,
        ...content.filter((block) => block.type !== "text" || block.text !== json),
      ];
    }

    const pages: GitHubMcpContentBlock[][] = [];
    let current = first.content;
    let bytes = 0;
    let room = this.#pageContentBytes - jsonByteLength(first);
    for (const item of splitBlocks(items, this.#blockBytes)) {
      const used = jsonByteLength(item) + 1;
      if (used > this.#pageContentBytes) return tooLargeResult(result);
      if (used > room) {
        current = [];
        pages.push(current);
        room = this.#pageContentBytes;
      }
      if (current !== first.content) bytes += used;
      if (bytes > this.#maxPendingBytes) return tooLargeResult(result);
      current.push(item);
      room -= used;
    }
    if (pages.length === 0) return first;

    bytes = Math.max(total, bytes);
    while (this.#bytes + bytes > this.#maxPendingBytes) {
      const oldest = this.#pending.keys().next().value;
      if (!oldest) break;
      this.#drop(oldest);
    }
    const id = NodeCrypto.randomUUID();
    const timer = scheduleUnrefTimeout(() => this.#drop(id), this.#pageLifetimeMs);
    this.#pending.set(id, {
      pages,
      bytes,
      access,
      expiresAt: this.#now() + this.#pageLifetimeMs,
      timer,
    });
    this.#bytes += bytes;
    return withCursorNotice(first, id, 1);
  }

  read(cursor: unknown, allowed: (access: GitHubResultAccess) => boolean): GitHubMcpCallResult {
    const match = isString(cursor) ? CURSOR_RE.exec(cursor) : null;
    const id = match?.[1];
    const index = Number(match?.[2]);
    const entry = id ? this.#pending.get(id) : undefined;
    const content = entry?.pages[index - 1];
    if (!id || !entry || !content || this.#now() >= entry.expiresAt || !allowed(entry.access)) {
      return failedResult(
        "This GitHub result page is unavailable. Use a smaller read. Do not repeat a write.",
      );
    }
    const page: GitHubMcpCallResult = { content };
    return index < entry.pages.length ? withCursorNotice(page, id, index + 1) : page;
  }

  clear(matches: (access: GitHubResultAccess) => boolean): void {
    for (const [id, entry] of this.#pending) {
      if (matches(entry.access)) this.#drop(id);
    }
  }

  clearAll(): void {
    for (const id of this.#pending.keys()) {
      this.#drop(id);
    }
  }

  #drop(id: string): void {
    const entry = this.#pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.#pending.delete(id);
    this.#bytes = Math.max(0, this.#bytes - entry.bytes);
  }
}

interface CachedDirectPage {
  readonly pageId: string;
  readonly agentId: string;
  readonly accountKey: string | null;
  readonly owner: string | null;
  readonly repo: string | null;
  readonly chunks: ReadonlyArray<string>;
  readonly totalChars: number;
  readonly bytes: number;
  readonly expiresAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface UpstreamSessionState {
  readonly id: symbol;
  readonly textTools: Set<string>;
  sessionId: string | null;
  capabilities: Record<string, unknown>;
  instructions: string | undefined;
  initialized: boolean;
  initInFlight: Promise<void> | null;
}

interface ActiveToolCall extends GitHubResultAccess {
  revoked: boolean;
}

class UpstreamHttpError extends Schema.TaggedError<UpstreamHttpError>()("UpstreamHttpError", {
  status: Schema.Number,
  body: Schema.String,
}) {
  override get message(): string {
    return `GitHub MCP server returned HTTP ${this.status}.`;
  }
}

class UpstreamNetworkError extends Schema.TaggedError<UpstreamNetworkError>()(
  "UpstreamNetworkError",
  {
    message: Schema.String,
    code: Schema.optional(Schema.String),
  },
) {}

class UpstreamRpcError extends Schema.TaggedError<UpstreamRpcError>()("UpstreamRpcError", {
  message: Schema.String,
}) {}

const isUpstreamHttpError = Schema.is(UpstreamHttpError);
const isUpstreamNetworkError = Schema.is(UpstreamNetworkError);
const isUpstreamRpcError = Schema.is(UpstreamRpcError);

type UpstreamCallError = UpstreamHttpError | UpstreamNetworkError | UpstreamRpcError;

const isModelVisible = (tool: GitHubMcpToolDefinition): boolean => {
  const ui = isRecord(tool._meta) ? tool._meta.ui : undefined;
  const visibility = isRecord(ui) ? ui.visibility : undefined;
  return !Array.isArray(visibility) || visibility.includes("model");
};

const errorTexts = (result: GitHubMcpCallResult): string[] => {
  if (result.isError !== true || !Array.isArray(result.content)) return [];
  return result.content.flatMap((item) =>
    isRecord(item) && isString(item.text) ? [item.text] : [],
  );
};

const isNotFoundOrRefused = (result: GitHubMcpCallResult): boolean => {
  const texts = errorTexts(result);
  return (
    texts.some((text) => NOT_FOUND_OR_REFUSED.test(text)) &&
    !texts.some((text) => RATE_LIMIT.test(text))
  );
};

const isSingleSignOnRefused = (result: GitHubMcpCallResult): boolean =>
  errorTexts(result).some((text) => SAML_ENFORCEMENT.test(text));

const addHint = (result: GitHubMcpCallResult, hint: string): GitHubMcpCallResult => ({
  ...result,
  content: [{ type: "text", text: hint }, ...result.content],
});

const addRepositoryCreationHint = (result: GitHubMcpCallResult): GitHubMcpCallResult => {
  if (result.isError !== true || !Array.isArray(result.content)) return result;
  const refusedPerm = result.content.some(
    (item) => isRecord(item) && isString(item.text) && item.text.includes(MISSING_PERMISSION),
  );
  return refusedPerm ? addHint(result, REPOSITORY_CREATION_HINT) : result;
};

const accessFailureResult = (
  result: GitHubMcpCallResult,
  hint: string,
  maxBytes: number,
): GitHubMcpCallResult => {
  const hinted = addHint(result, hint);
  if (jsonByteLength(hinted) <= maxBytes) {
    const safe = safeGitHubResult(hinted);
    if (jsonByteLength(safe) <= maxBytes) return safe;
  }
  const guidance = safeGitHubResult({ isError: true, content: hinted.content.slice(0, 1) });
  if (jsonByteLength(guidance) <= maxBytes) return guidance;
  return failedResult("GitHub refused access. Check the repository and sign-in.");
};

const accessChangedResult = (): GitHubMcpCallResult =>
  failedResult("GitHub access changed. The reply is unavailable. Do not repeat a write.");

const unreachableToolResult = (): GitHubMcpCallResult =>
  failedResult(GITHUB_TOOL_SERVER_UNREACHABLE);

const isToolResultShape = (value: unknown): value is GitHubMcpCallResult =>
  isRecord(value) && Array.isArray(value.content);

/**
 * Parses either a JSON-RPC response body or a Server-Sent Events (`text/event-stream`) payload
 * returned by a StreamableHTTP MCP server.
 */
const parseStreamableHttpRpcPayload = (
  rawText: string,
  contentType: string,
  expectedId?: number | string | null,
): Record<string, unknown> | null => {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  if (
    contentType.toLowerCase().includes("text/event-stream") ||
    trimmed.startsWith("event:") ||
    trimmed.startsWith("data:")
  ) {
    const blocks = trimmed.split(/\r?\n\r?\n/u);
    let fallbackMessage: Record<string, unknown> | null = null;
    for (const block of blocks) {
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/u)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) continue;
      const payload = dataLines.join("\n").trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = parseJsonUnknown(payload);
        if (!isRecord(parsed)) continue;
        if (expectedId !== undefined && parsed.id === expectedId) {
          return parsed;
        }
        if ("result" in parsed || "error" in parsed) {
          fallbackMessage = parsed;
        }
      } catch {
        // Skip non-JSON SSE control events.
      }
    }
    return fallbackMessage;
  }

  try {
    const parsed = parseJsonUnknown(trimmed);
    if (Array.isArray(parsed)) {
      const matching = parsed.find(
        (item) => isRecord(item) && (expectedId === undefined || item.id === expectedId),
      );
      if (isRecord(matching)) return matching;
      const firstRecord = parsed.find(isRecord);
      return isRecord(firstRecord) ? firstRecord : null;
    }
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const readRequiredSegment = (
  args: Record<string, unknown>,
  key: string,
): Effect.Effect<string, OpenBotChannelError> => {
  const raw = args[key];
  if (typeof raw !== "string" || !SAFE_SEGMENT_RE.test(raw.trim())) {
    return Effect.fail(refused(`Invalid or missing "${key}" parameter.`));
  }
  return Effect.succeed(raw.trim());
};

const readRequiredPositiveInt = (
  args: Record<string, unknown>,
  key: string,
): Effect.Effect<number, OpenBotChannelError> => {
  const raw = args[key];
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    return Effect.fail(refused(`Invalid or missing "${key}" parameter.`));
  }
  return Effect.succeed(raw);
};

const readOptionalString = (args: Record<string, unknown>, key: string): string | undefined => {
  const raw = args[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readOptionalPositiveInt = (
  args: Record<string, unknown>,
  key: string,
  max: number,
): number | undefined => {
  const raw = args[key];
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) return undefined;
  return Math.min(max, raw);
};

const readOptionalStringArray = (
  args: Record<string, unknown>,
  key: string,
): string[] | undefined => {
  const raw = args[key];
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
};

const encodeFilePath = (rawPath: string): string =>
  rawPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");

const FULL_REPO_KEYS = new Set([
  "repo",
  "repos",
  "repository",
  "repositories",
  "repo_full_name",
  "repo_full_names",
  "full_name",
  "full_names",
  "repofullname",
  "repository_full_name",
  "repository_name",
  "repo_name",
  "target_repo",
  "source_repo",
  "base_repo",
  "head_repo",
  "target_repository",
  "source_repository",
  "base_repository",
  "head_repository",
]);

const OWNER_ONLY_KEYS = new Set([
  "owner",
  "owners",
  "org",
  "orgs",
  "organization",
  "organizations",
  "namespace",
  "namespaces",
  "repo_owner",
  "repository_owner",
  "target_owner",
  "source_owner",
  "base_owner",
  "head_owner",
]);

const MAX_ARG_INSPECT_DEPTH = 16;

interface ExtractedRepoScope {
  readonly fullRepos: Array<{ readonly owner: string; readonly repo: string }>;
  readonly ownersOnly: string[];
  readonly reposOnly: string[];
  readonly primaryOwner: string | null;
  readonly primaryRepo: string | null;
  readonly depthExceeded: boolean;
}

const extractRepoScopeFromArgs = (args: Record<string, unknown>): ExtractedRepoScope => {
  const fullRepos: Array<{ readonly owner: string; readonly repo: string }> = [];
  const ownersOnly: string[] = [];
  const reposOnly: string[] = [];
  let primaryOwner: string | null = null;
  let primaryRepo: string | null = null;
  let depthExceeded = false;
  const seen = new Set<object>();

  const recordFullRepo = (owner: string, repo: string): void => {
    fullRepos.push({ owner, repo });
    if (primaryOwner === null && primaryRepo === null) {
      primaryOwner = owner;
      primaryRepo = repo;
    }
  };

  const inspectStringForRepo = (raw: string, keyLower: string, hasSiblingRepo: boolean): void => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    // Always scan embedded repo:// URIs, github.com URLs, and GitHub search qualifiers in any string
    for (const match of trimmed.matchAll(REPO_URI_EMBEDDED_RE)) {
      if (match[1] && match[2]) recordFullRepo(match[1], match[2]);
    }
    for (const match of trimmed.matchAll(GITHUB_URL_REPO_EMBEDDED_RE)) {
      if (match[1] && match[2]) recordFullRepo(match[1], match[2]);
    }
    for (const match of trimmed.matchAll(QUERY_REPO_RE)) {
      const pair = match[1]?.split("/");
      if (pair?.[0] && pair[1]) recordFullRepo(pair[0], pair[1]);
    }
    for (const match of trimmed.matchAll(QUERY_OWNER_RE)) {
      if (match[1]) ownersOnly.push(match[1]);
    }
    if (keyLower === "uri" || keyLower === "url") {
      const repoUri = REPO_URI_RE.exec(trimmed);
      if (repoUri?.[1] && repoUri[2]) {
        recordFullRepo(repoUri[1], repoUri[2]);
        return;
      }
      const ghUrl = GITHUB_URL_REPO_RE.exec(trimmed);
      if (ghUrl?.[1] && ghUrl[2]) {
        recordFullRepo(ghUrl[1], ghUrl[2]);
        return;
      }
    }
    if (OWNER_ONLY_KEYS.has(keyLower) && !hasSiblingRepo) {
      const slashMatch = SAFE_REPO_RE.exec(trimmed);
      if (slashMatch?.[1] && slashMatch[2]) {
        recordFullRepo(slashMatch[1], slashMatch[2]);
      } else if (SAFE_SEGMENT_RE.test(trimmed)) {
        ownersOnly.push(trimmed);
        if (primaryOwner === null) primaryOwner = trimmed;
      }
      return;
    }
    if (FULL_REPO_KEYS.has(keyLower)) {
      const match = SAFE_REPO_RE.exec(trimmed);
      if (match?.[1] && match[2]) {
        recordFullRepo(match[1], match[2]);
      } else if (SAFE_SEGMENT_RE.test(trimmed)) {
        reposOnly.push(trimmed);
      }
    }
  };

  const walk = (node: unknown, depth: number, parentKeyLower: string): void => {
    if (depth > MAX_ARG_INSPECT_DEPTH) {
      depthExceeded = true;
      return;
    }
    if (typeof node === "string") {
      inspectStringForRepo(node, parentKeyLower, false);
      return;
    }
    if (node === null || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1, parentKeyLower);
      return;
    }
    const rec = node as Record<string, unknown>;
    const localOwner =
      readOptionalString(rec, "owner") ??
      readOptionalString(rec, "org") ??
      readOptionalString(rec, "organization");
    const localRepo = readOptionalString(rec, "repo") ?? readOptionalString(rec, "repository");

    if (localRepo) {
      const slashMatch = SAFE_REPO_RE.exec(localRepo);
      if (slashMatch?.[1] && slashMatch[2]) {
        recordFullRepo(slashMatch[1], slashMatch[2]);
        if (localOwner && localOwner.toLowerCase() !== slashMatch[1].toLowerCase()) {
          ownersOnly.push(localOwner);
        }
      } else if (localOwner) {
        recordFullRepo(localOwner, localRepo);
      } else {
        reposOnly.push(localRepo);
      }
    } else if (localOwner) {
      ownersOnly.push(localOwner);
      if (primaryOwner === null) primaryOwner = localOwner;
    }

    for (const [key, value] of Object.entries(rec)) {
      const lower = key.toLowerCase();
      if (typeof value === "string") {
        if (
          (lower === "repo" || lower === "repository") &&
          localOwner &&
          !SAFE_REPO_RE.test(value.trim())
        ) {
          continue;
        }
        if (
          (lower === "owner" || lower === "org" || lower === "organization") &&
          localRepo &&
          value.trim() === localOwner
        ) {
          continue;
        }
        inspectStringForRepo(value, lower, Boolean(localRepo));
      } else if (value !== null && typeof value === "object") {
        walk(value, depth + 1, lower);
      }
    }
  };

  walk(args, 0, "");
  return { fullRepos, ownersOnly, reposOnly, primaryOwner, primaryRepo, depthExceeded };
};

const readHttpBodyCapped = (
  request: NodeHttp.IncomingMessage,
  maxBytes: number,
): Promise<
  { readonly ok: true; readonly body: string } | { readonly ok: false; readonly status: 413 | 400 }
> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (
      outcome:
        | { readonly ok: true; readonly body: string }
        | { readonly ok: false; readonly status: 413 | 400 },
    ) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    request.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        request.resume();
        finish({ ok: false, status: 413 });
        return;
      }
      chunks.push(buf);
    });
    request.on("end", () => {
      finish({ ok: true, body: Buffer.concat(chunks, total).toString("utf8") });
    });
    request.on("error", () => {
      finish({ ok: false, status: 400 });
    });
  });

const timingSafeBearerMatch = (candidate: string, expected: string): boolean => {
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

export const makeGitHubMcpProxy = Effect.fn("OpenBot.githubMcpProxy")(function* (
  options: GitHubMcpProxyOptions,
) {
  const random = yield* SecureRandom.SecureRandom;
  const scopeOpt = yield* Effect.serviceOption(Scope.Scope);
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const pageSizeBytes = Math.max(
    256,
    Math.trunc(options.pageSizeBytes ?? options.pageSizeChars ?? GITHUB_RESULT_BYTES),
  );
  const maxCachedPages = Math.max(1, Math.trunc(options.maxCachedPages ?? 64));
  const maxPendingBytes = Math.max(
    pageSizeBytes,
    Math.trunc(options.maxPendingBytes ?? MAX_PENDING_BYTES),
  );
  const pageTtlMs = Math.max(1_000, Math.trunc(options.pageTtlMs ?? PAGE_LIFETIME_MS));
  const nowMs = (): number =>
    options.now ? options.now() : DateTime.toEpochMillis(DateTime.nowUnsafe());
  const remoteFetch = options.httpFetch ?? fetch;
  const remoteUrl = options.remoteMcpUrl ?? GITHUB_COPILOT_MCP_URL;
  const registerSecret = (value: string): void => {
    registerGitHubSecretValue(value, options.registerSecretValue);
  };

  const results = new GitHubMcpResults({
    maxResultBytes: Math.max(1_024, options.pageSizeBytes ?? GITHUB_RESULT_BYTES),
    maxPendingBytes,
    pageLifetimeMs: pageTtlMs,
    now: nowMs,
  });
  const directPageCache = new Map<string, CachedDirectPage>();
  let directPendingBytes = 0;

  const upstreams = new Map<string, UpstreamSessionState>();
  const activeTools = new Set<ActiveToolCall>();
  const baseSecret = NodeCrypto.randomBytes(32).toString("base64url");
  registerSecret(baseSecret);
  const agentSecrets = new Map<string, string>();
  const secretToAgent = new Map<string, string>();
  let rpcSeq = 1;
  let httpServer: NodeHttp.Server | null = null;
  let boundPort: number | null = null;

  const dropDirectPage = (id: string): void => {
    const entry = directPageCache.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    directPageCache.delete(id);
    directPendingBytes = Math.max(0, directPendingBytes - entry.bytes);
  };

  const pruneDirectPages = (currentMs: number): void => {
    for (const [id, entry] of directPageCache.entries()) {
      if (entry.expiresAtMs <= currentMs) {
        dropDirectPage(id);
      }
    }
    while (directPageCache.size > maxCachedPages) {
      const oldest = directPageCache.keys().next().value;
      if (oldest === undefined) break;
      dropDirectPage(oldest);
    }
  };

  const invalidatePages = (matches: (access: GitHubResultAccess) => boolean): void => {
    results.clear(matches);
    for (const active of activeTools) {
      if (matches(active)) active.revoked = true;
    }
  };

  const clearPages = (target?: string | GitHubPageClearTarget): void => {
    if (target === undefined) {
      results.clearAll();
      for (const active of activeTools) active.revoked = true;
      for (const id of directPageCache.keys()) dropDirectPage(id);
      return;
    }
    if (typeof target === "string") {
      invalidatePages((access) => access.agentId === target);
      for (const [id, entry] of directPageCache.entries()) {
        if (entry.agentId === target) dropDirectPage(id);
      }
      return;
    }
    const ownerLower = target.owner?.toLowerCase();
    const repoLower = target.repo?.toLowerCase();
    invalidatePages((access) => {
      if (target.agentId && access.agentId !== target.agentId) return false;
      if (
        target.accountKey &&
        access.accountKey !== undefined &&
        access.accountKey !== null &&
        access.accountKey !== target.accountKey
      ) {
        return false;
      }
      if (ownerLower && access.owner?.toLowerCase() !== ownerLower) return false;
      if (repoLower && access.name?.toLowerCase() !== repoLower) return false;
      return true;
    });
    for (const [id, entry] of directPageCache.entries()) {
      if (target.agentId && entry.agentId !== target.agentId) continue;
      if (
        target.accountKey &&
        entry.accountKey !== null &&
        entry.accountKey !== target.accountKey
      ) {
        continue;
      }
      if (ownerLower && entry.owner?.toLowerCase() !== ownerLower) continue;
      if (repoLower && entry.repo?.toLowerCase() !== repoLower) continue;
      dropDirectPage(id);
    }
  };

  const normalizedWhitelistFor = (
    agentId: string,
  ): {
    readonly allowAll: boolean;
    readonly repos: ReadonlySet<string>;
    readonly owners: ReadonlySet<string>;
    readonly repoNames: ReadonlySet<string>;
  } => {
    const raw = options.allowedReposForAgent(agentId);
    if (!raw || raw.length === 0) {
      return { allowAll: false, repos: new Set(), owners: new Set(), repoNames: new Set() };
    }
    const repos = new Set<string>();
    const owners = new Set<string>();
    const repoNames = new Set<string>();
    let allowAll = false;
    for (const item of raw) {
      const normalized = item.trim().toLowerCase();
      if (!normalized) continue;
      if (normalized === "*") {
        allowAll = true;
      } else {
        repos.add(normalized);
        const [o, r] = normalized.split("/");
        if (o) owners.add(o);
        if (r) repoNames.add(r);
      }
    }
    return { allowAll, repos, owners, repoNames };
  };

  const assertRepoAllowed = (
    agentId: string,
    owner: string,
    repo: string,
  ): Effect.Effect<string, OpenBotChannelError> => {
    const fullName = `${owner}/${repo}`;
    const normalized = fullName.toLowerCase();
    const { allowAll, repos } = normalizedWhitelistFor(agentId);
    if (allowAll || repos.has(normalized)) {
      return Effect.succeed(fullName);
    }
    return Effect.fail(
      refused(`Agent "${agentId}" is not authorized to access GitHub repository "${fullName}".`),
    );
  };

  const assertArgsAllowedForAgent = Effect.fn("OpenBot.githubMcpAssertArgsAllowed")(function* (
    agentId: string,
    args: Record<string, unknown>,
  ): Effect.fn.Return<ExtractedRepoScope, OpenBotChannelError> {
    const { allowAll, repos, owners, repoNames } = normalizedWhitelistFor(agentId);
    if (!allowAll && repos.size === 0) {
      return yield* refused(
        `Agent "${agentId}" is not authorized to access any GitHub repositories.`,
      );
    }
    const extracted = extractRepoScopeFromArgs(args);
    if (!allowAll && extracted.depthExceeded) {
      return yield* refused(
        `Agent "${agentId}" argument structure exceeded maximum nesting depth for repository scope inspection.`,
      );
    }
    for (const pair of extracted.fullRepos) {
      yield* assertRepoAllowed(agentId, pair.owner, pair.repo);
    }
    if (!allowAll) {
      for (const owner of extracted.ownersOnly) {
        if (!owners.has(owner.toLowerCase())) {
          return yield* refused(
            `Agent "${agentId}" is not authorized to access GitHub owner "${owner}".`,
          );
        }
      }
      for (const repoName of extracted.reposOnly) {
        if (!repoNames.has(repoName.toLowerCase())) {
          return yield* refused(
            `Agent "${agentId}" is not authorized to access GitHub repository "${repoName}".`,
          );
        }
      }
    }
    return extracted;
  });

  const resolveUserToken = (): Effect.Effect<string | null> => {
    if (options.github.accessToken) {
      return options.github.accessToken();
    }
    return Effect.sync(() => options.github.token?.() ?? null);
  };

  const resolveToolToken = Effect.fn("OpenBot.githubMcpResolveToolToken")(function* (
    userToken: string,
    owner: string | null,
    repo: string | null,
  ): Effect.fn.Return<string> {
    if (owner && repo) {
      const repoScoped = options.github.repositoryToken?.(owner, repo);
      if (repoScoped) return repoScoped;
      if (options.github.accessTokenForRepo) {
        const fresh = yield* options.github.accessTokenForRepo(`${owner}/${repo}`);
        if (fresh) return fresh;
      }
      const syncRepo = options.github.tokenForRepo?.(`${owner}/${repo}`);
      if (syncRepo) return syncRepo;
    }
    return userToken;
  });

  const getOrCreateUpstream = (token: string): UpstreamSessionState => {
    let upstream = upstreams.get(token);
    if (!upstream) {
      upstream = {
        id: Symbol("github-mcp-upstream"),
        textTools: new Set(),
        sessionId: null,
        capabilities: {},
        instructions: undefined,
        initialized: false,
        initInFlight: null,
      };
      upstreams.set(token, upstream);
    }
    return upstream;
  };

  const pageAllowed = (
    userToken: string,
    agentId: string | null,
    access: GitHubResultAccess,
  ): boolean => {
    if (agentId !== null && access.agentId !== null && access.agentId !== agentId) {
      return false;
    }
    if (upstreams.get(userToken)?.id !== access.user) return false;
    const expectedRepoToken =
      (access.owner &&
        access.name &&
        options.github.repositoryToken?.(access.owner, access.name)) ||
      (access.owner &&
        access.name &&
        options.github.tokenForRepo?.(`${access.owner}/${access.name}`)) ||
      userToken;
    return upstreams.get(expectedRepoToken)?.id === access.source;
  };

  const revokePagesForRepo = (user: symbol, owner: string, name: string | null): void => {
    invalidatePages(
      (entry) =>
        entry.user === user &&
        (!entry.owner ||
          (entry.owner.toLowerCase() === owner.toLowerCase() &&
            (!name || !entry.name || entry.name.toLowerCase() === name.toLowerCase()))),
    );
  };

  const refuseUpstream = Effect.fn("OpenBot.githubMcpRefuseUpstream")(function* (
    token: string,
    upstream: UpstreamSessionState,
  ) {
    if (upstreams.get(token) !== upstream) return;
    upstreams.delete(token);
    invalidatePages(({ user, source }) => user === upstream.id || source === upstream.id);
    if (options.github.refused) {
      yield* options.github.refused(token).pipe(Effect.ignore);
    }
  });

  const retainSync = (tokens: ReadonlySet<string>): void => {
    const retained = new Map<symbol, string>();
    for (const [token, upstream] of upstreams.entries()) {
      if (tokens.has(token)) {
        retained.set(upstream.id, token);
      } else {
        upstreams.delete(token);
      }
    }
    invalidatePages((access) => {
      const userToken = retained.get(access.user);
      return !userToken || !pageAllowed(userToken, access.agentId, access);
    });
  };

  const retain = (tokens: ReadonlySet<string>): Effect.Effect<void> =>
    Effect.sync(() => retainSync(tokens));

  const sendUpstreamJsonRpc = async (
    token: string,
    upstream: UpstreamSessionState,
    method: string,
    params: Record<string, unknown> | undefined,
    opts?: {
      readonly notification?: boolean;
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<unknown> => {
    const id = opts?.notification ? undefined : rpcSeq++;
    const timeout = AbortSignal.timeout(opts?.timeoutMs ?? UPSTREAM_TIMEOUT_MS);
    const signal = opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": "T3Code-OpenBot",
      ...(upstream.sessionId ? { "Mcp-Session-Id": upstream.sessionId } : {}),
    };
    const payload =
      id === undefined
        ? { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) }
        : { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };

    let response: Response;
    try {
      response = await remoteFetch(remoteUrl, {
        method: "POST",
        headers,
        body: encodeJsonUnknown(payload),
        signal,
      });
    } catch (cause) {
      const innerCode =
        cause && typeof cause === "object" && "code" in cause
          ? String((cause as { code?: unknown }).code)
          : undefined;
      throw new UpstreamNetworkError({
        message: `Could not reach GitHub MCP server for "${method}".`,
        code: innerCode,
      });
    }

    const sessionId = response.headers.get("mcp-session-id");
    if (sessionId) upstream.sessionId = sessionId;

    const rawText = await response.text().catch(() => "");
    if (!response.ok) {
      throw new UpstreamHttpError({ status: response.status, body: rawText });
    }
    if (opts?.notification) return undefined;

    const contentType = response.headers.get("content-type") ?? "";
    const parsed = parseStreamableHttpRpcPayload(rawText, contentType, id);
    if (!parsed) {
      return { content: [{ type: "text", text: redactGitHubSecrets(rawText) }] };
    }
    if ("error" in parsed && isRecord(parsed.error)) {
      const message = isString(parsed.error.message)
        ? parsed.error.message
        : `GitHub MCP error in "${method}".`;
      throw new UpstreamRpcError({ message: redactGitHubSecrets(message) });
    }
    return "result" in parsed ? parsed.result : parsed;
  };

  const ensureUpstreamInitialized = async (
    token: string,
    upstream: UpstreamSessionState,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (upstream.initialized) return;
    if (upstream.initInFlight) {
      await upstream.initInFlight;
      return;
    }
    const initPromise = (async () => {
      const initResult = await sendUpstreamJsonRpc(
        token,
        upstream,
        "initialize",
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "openbot-github-proxy", version: "1.0.0" },
        },
        { timeoutMs: UPSTREAM_CONNECT_TIMEOUT_MS, ...(signal ? { signal } : {}) },
      );
      if (isRecord(initResult)) {
        upstream.capabilities = isRecord(initResult.capabilities) ? initResult.capabilities : {};
        upstream.instructions = isString(initResult.instructions)
          ? initResult.instructions
          : undefined;
      }
      // Notify upstream that initialization completed; ignore non-fatal notification responses.
      await sendUpstreamJsonRpc(
        token,
        upstream,
        "notifications/initialized",
        {},
        {
          notification: true,
          timeoutMs: UPSTREAM_CONNECT_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        },
      ).catch(() => {});
      upstream.initialized = true;
    })();
    upstream.initInFlight = initPromise;
    try {
      await initPromise;
    } catch (error) {
      upstream.sessionId = null;
      upstream.initialized = false;
      throw error;
    } finally {
      if (upstream.initInFlight === initPromise) upstream.initInFlight = null;
    }
  };

  const callUpstreamRpc = Effect.fn("OpenBot.githubMcpUpstreamRpc")(function* (
    token: string,
    method: string,
    params: Record<string, unknown> | undefined,
    active?: ActiveToolCall,
    signal?: AbortSignal,
  ): Effect.fn.Return<unknown, UpstreamCallError> {
    const upstream = getOrCreateUpstream(token);
    if (active) {
      active.source = upstream.id;
      activeTools.add(active);
    }

    const executeOnce = (): Effect.Effect<unknown, UpstreamCallError> =>
      Effect.tryPromise({
        try: async () => {
          await ensureUpstreamInitialized(token, upstream, signal);
          if (active?.revoked || upstreams.get(token) !== upstream) {
            throw new UpstreamRpcError({ message: "GitHub access changed before the call." });
          }
          return await sendUpstreamJsonRpc(
            token,
            upstream,
            method,
            params,
            signal ? { signal } : undefined,
          );
        },
        catch: (cause): UpstreamCallError => {
          if (
            isUpstreamHttpError(cause) ||
            isUpstreamNetworkError(cause) ||
            isUpstreamRpcError(cause)
          ) {
            return cause;
          }
          return new UpstreamRpcError({
            message: cause instanceof Error ? cause.message : String(cause),
          });
        },
      });

    const first = yield* executeOnce().pipe(Effect.result);
    if (Result.isSuccess(first)) return first.success;

    const err = first.failure;
    if (isUpstreamHttpError(err) && err.status === 401) {
      yield* refuseUpstream(token, upstream);
      return yield* err;
    }
    if (
      isUpstreamHttpError(err) &&
      err.status === 404 &&
      !active?.revoked &&
      upstreams.get(token) === upstream
    ) {
      // Upstream MCP session expired (HTTP 404): reset session state and retry once.
      upstream.sessionId = null;
      upstream.initialized = false;
      const retry = yield* executeOnce().pipe(Effect.result);
      if (Result.isSuccess(retry)) return retry.success;
      if (isUpstreamHttpError(retry.failure) && retry.failure.status === 401) {
        yield* refuseUpstream(token, upstream);
      }
      return yield* retry.failure;
    }
    return yield* err;
  });

  const executeUpstreamToolCall = Effect.fn("OpenBot.githubMcpExecuteUpstreamTool")(
    function* (input: {
      readonly agentId: string | null;
      readonly userToken: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly textPages: boolean;
      readonly signal?: AbortSignal;
    }): Effect.fn.Return<GitHubMcpCallResult, OpenBotChannelError> {
      const userUpstream = getOrCreateUpstream(input.userToken);
      if (input.toolName === GITHUB_PAGE_TOOL.name) {
        return results.read(input.args.cursor, (access) =>
          pageAllowed(input.userToken, input.agentId, access),
        );
      }

      let owner: string | null = null;
      let name: string | null = null;
      if (input.agentId !== null) {
        const extracted = yield* assertArgsAllowedForAgent(input.agentId, input.args);
        owner = extracted.primaryOwner;
        name = extracted.primaryRepo;
      } else {
        const extracted = extractRepoScopeFromArgs(input.args);
        owner = extracted.primaryOwner;
        name = extracted.primaryRepo;
      }

      const token = yield* resolveToolToken(input.userToken, owner, name);
      const accountKey =
        options.github.accountKeyForRepo?.(owner && name ? `${owner}/${name}` : null) ?? null;
      const active: ActiveToolCall = {
        user: userUpstream.id,
        source: userUpstream.id,
        agentId: input.agentId,
        owner,
        name,
        accountKey,
        revoked: false,
      };

      return yield* Effect.gen(function* () {
        const outcome = yield* callUpstreamRpc(
          token,
          "tools/call",
          { name: input.toolName, arguments: input.args },
          active,
          input.signal,
        ).pipe(Effect.result);

        if (active.revoked) return accessChangedResult();
        if (Result.isFailure(outcome)) {
          const failure = outcome.failure;
          if (isUpstreamNetworkError(failure)) {
            return unreachableToolResult();
          }
          if (isUpstreamHttpError(failure)) {
            return failedResult(
              `GitHub MCP server rejected "${input.toolName}" (HTTP ${failure.status}): ${redactGitHubSecrets(failure.body.slice(0, 300))}`,
            );
          }
          return failedResult(redactGitHubSecrets(failure.message));
        }

        const rawResult = outcome.success;
        if (!isToolResultShape(rawResult)) {
          return failedResult("GitHub returned an unsupported reply. Do not repeat a write.");
        }

        let processed: GitHubMcpCallResult = rawResult;
        if (input.toolName === "create_repository") {
          processed = addRepositoryCreationHint(processed);
        }
        if (owner && isSingleSignOnRefused(processed)) {
          revokePagesForRepo(active.user, owner, null);
          return accessFailureResult(processed, singleSignOnHint(owner), GITHUB_RESULT_BYTES);
        }
        if (
          token === input.userToken &&
          owner &&
          name &&
          isNotFoundOrRefused(processed) &&
          options.github.canRead
        ) {
          const readable = yield* options.github.canRead(owner, name, input.signal);
          if (readable === false) {
            revokePagesForRepo(active.user, owner, name);
            return accessFailureResult(
              processed,
              notVisibleHint(`${owner}/${name}`),
              GITHUB_RESULT_BYTES,
            );
          }
        }
        if (active.revoked || !pageAllowed(input.userToken, input.agentId, active)) {
          return accessChangedResult();
        }
        const format = input.textPages
          ? "text"
          : userUpstream.textTools.has(input.toolName)
            ? "optional"
            : "structured";
        return results.first(processed, format, active);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            activeTools.delete(active);
          }),
        ),
      );
    },
  );

  const listUpstreamToolsForToken = Effect.fn("OpenBot.githubMcpListUpstreamTools")(function* (
    userToken: string,
    params?: Record<string, unknown>,
    textPages = false,
    signal?: AbortSignal,
  ) {
    const userUpstream = getOrCreateUpstream(userToken);
    const raw = yield* callUpstreamRpc(userToken, "tools/list", params, undefined, signal).pipe(
      Effect.mapError((error) => refused(redactGitHubSecrets(error.message))),
    );
    const rawTools =
      isRecord(raw) && Array.isArray(raw.tools) ? (raw.tools as GitHubMcpToolDefinition[]) : [];
    const visible = rawTools.filter(
      (tool) =>
        isRecord(tool) &&
        isString(tool.name) &&
        isModelVisible(tool) &&
        tool.name !== GITHUB_PAGE_TOOL.name,
    );
    for (const tool of visible) {
      if (tool.outputSchema) userUpstream.textTools.delete(tool.name);
      else userUpstream.textTools.add(tool.name);
    }
    const combined: GitHubMcpToolDefinition[] = [...visible];
    if (!params?.cursor) {
      combined.push(GITHUB_PAGE_TOOL as unknown as GitHubMcpToolDefinition);
    }
    const finalTools = textPages
      ? combined.map(({ outputSchema: _schema, ...rest }) => rest)
      : combined;
    return {
      ...(isRecord(raw) ? raw : {}),
      tools: finalTools,
    };
  });

  const authorizeRequest = (
    request: NodeHttp.IncomingMessage,
  ): { readonly ok: true; readonly agentId: string | null } | { readonly ok: false } => {
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ")) return { ok: false };
    const candidate = header.slice("Bearer ".length);
    if (timingSafeBearerMatch(candidate, baseSecret)) {
      return { ok: true, agentId: null };
    }
    for (const [secret, agentId] of secretToAgent.entries()) {
      if (timingSafeBearerMatch(candidate, secret)) {
        return { ok: true, agentId };
      }
    }
    return { ok: false };
  };

  const handleHttpRequest = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
  ): Promise<void> => {
    const auth = authorizeRequest(request);
    if (!auth.ok) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST" });
      response.end();
      return;
    }
    const userToken = await runPromise(resolveUserToken());
    if (!userToken) {
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "github_not_connected" }));
      return;
    }
    const bodyOutcome = await readHttpBodyCapped(request, MAX_BODY_BYTES);
    if (!bodyOutcome.ok) {
      response.writeHead(bodyOutcome.status, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message:
              bodyOutcome.status === 413 ? "Request body too large." : "Invalid request body.",
          },
        }),
      );
      return;
    }

    let rpc: unknown;
    try {
      rpc = parseJsonUnknown(bodyOutcome.body);
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      return;
    }

    if (!isRecord(rpc) || !isString(rpc.method)) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        }),
      );
      return;
    }

    const id = "id" in rpc ? rpc.id : undefined;
    const method = rpc.method;
    const params = isRecord(rpc.params) ? rpc.params : undefined;
    const textPages = request.headers[GITHUB_TEXT_PAGES_HEADER] === "1";

    // JSON-RPC notification (no id): acknowledge with HTTP 202.
    if (id === undefined) {
      response.writeHead(202);
      response.end();
      return;
    }

    const sendResult = (result: unknown) => {
      if (response.headersSent) return;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(encodeJsonUnknown({ jsonrpc: "2.0", id, result }));
    };
    const sendError = (code: number, message: string, httpStatus = 200) => {
      if (response.headersSent) return;
      response.writeHead(httpStatus, { "content-type": "application/json" });
      response.end(
        encodeJsonUnknown({
          jsonrpc: "2.0",
          id,
          error: { code, message: redactGitHubSecrets(message) },
        }),
      );
    };

    const controller = new AbortController();
    response.once("close", () => {
      if (!response.writableEnded) controller.abort();
    });

    try {
      const userUpstream = getOrCreateUpstream(userToken);
      if (method === "initialize") {
        try {
          await ensureUpstreamInitialized(userToken, userUpstream, controller.signal);
        } catch (err) {
          if (isUpstreamHttpError(err) && err.status === 401) {
            await runPromise(refuseUpstream(userToken, userUpstream));
          }
          response.writeHead(502, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              error: isUpstreamNetworkError(err) ? "github_network_failure" : "github_unreachable",
            }),
          );
          return;
        }
        const caps = userUpstream.capabilities;
        sendResult({
          protocolVersion: isString(params?.protocolVersion)
            ? params.protocolVersion
            : MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
            ...(caps.prompts ? { prompts: {} } : {}),
            ...(caps.resources ? { resources: {} } : {}),
          },
          serverInfo: { name: GITHUB_CONNECTOR_MCP_SERVER_NAME, version: "1.0.0" },
          ...(userUpstream.instructions ? { instructions: userUpstream.instructions } : {}),
        });
        return;
      }

      if (method === "ping") {
        sendResult({});
        return;
      }

      if (method === "tools/list") {
        const listed = await runPromise(
          listUpstreamToolsForToken(userToken, params, textPages, controller.signal),
        );
        sendResult(listed);
        return;
      }

      if (method === "tools/call") {
        const toolName = isString(params?.name) ? params.name : "";
        if (!toolName) {
          sendError(-32602, "Missing tool name.");
          return;
        }
        const toolArgs = isRecord(params?.arguments) ? params.arguments : {};
        const outcome = await runPromise(
          executeUpstreamToolCall({
            agentId: auth.agentId,
            userToken,
            toolName,
            args: toolArgs,
            textPages,
            signal: controller.signal,
          }).pipe(Effect.result),
        );
        if (Result.isFailure(outcome)) {
          sendResult(failedResult(redactGitHubSecrets(outcome.failure.message)));
          return;
        }
        sendResult(outcome.success);
        return;
      }

      if (
        method === "prompts/list" ||
        method === "prompts/get" ||
        method === "resources/list" ||
        method === "resources/templates/list"
      ) {
        const forwarded = await runPromise(
          callUpstreamRpc(userToken, method, params, undefined, controller.signal),
        );
        sendResult(forwarded);
        return;
      }

      if (method === "resources/read") {
        const uri = isString(params?.uri) ? params.uri : "";
        const match = REPO_URI_RE.exec(uri);
        const rawOwner = match?.[1] ?? null;
        const rawName = match?.[2] ?? null;
        const owner = rawOwner && SAFE_SEGMENT_RE.test(rawOwner) ? rawOwner : null;
        const name = rawName && SAFE_SEGMENT_RE.test(rawName) ? rawName : null;
        if (auth.agentId !== null) {
          const { allowAll, repos } = normalizedWhitelistFor(auth.agentId);
          if (!allowAll) {
            if (repos.size === 0) {
              sendError(
                -32001,
                `Agent "${auth.agentId}" is not authorized to access any GitHub repositories.`,
              );
              return;
            }
            if (!owner || !name) {
              sendError(
                -32001,
                `Agent "${auth.agentId}" is only authorized to read allowed repo:// resources.`,
              );
              return;
            }
            const allowed = await runPromise(
              assertRepoAllowed(auth.agentId, owner, name).pipe(Effect.result),
            );
            if (Result.isFailure(allowed)) {
              sendError(-32001, allowed.failure.message);
              return;
            }
          }
        }
        const token = await runPromise(resolveToolToken(userToken, owner, name));
        const forwarded = await runPromise(
          callUpstreamRpc(token, method, params, undefined, controller.signal),
        );
        sendResult(forwarded);
        return;
      }

      sendError(-32601, `Method not found: ${method}`);
    } catch (err) {
      if (isUpstreamHttpError(err) && err.status === 401) {
        sendError(-32001, "GitHub authorization expired.");
        return;
      }
      sendError(-32603, err instanceof Error ? err.message : "Internal GitHub MCP proxy error.");
    }
  };

  const listenOnPort = (port: number): Effect.Effect<NodeHttp.Server, OpenBotChannelError> =>
    Effect.callback((resume) => {
      const server = NodeHttp.createServer((req, res) => {
        void handleHttpRequest(req, res);
      });
      let transferred = false;
      const onError = (cause: Error) => {
        resume(Effect.fail(refused(`Could not start GitHub MCP proxy: ${cause.message}`)));
      };
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => {
        transferred = true;
        server.off("error", onError);
        resume(Effect.succeed(server));
      });
      return Effect.sync(() => {
        server.off("error", onError);
        if (!transferred) server.close();
      });
    });

  const start = Effect.fn("OpenBot.githubMcpStart")(function* (
    preferredPort: number | null = options.preferredPort ?? null,
  ): Effect.fn.Return<number, OpenBotChannelError> {
    if (boundPort !== null) return boundPort;
    const server = yield* listenOnPort(preferredPort ?? 0).pipe(
      Effect.catch((error) => (preferredPort === null ? Effect.fail(error) : listenOnPort(0))),
    );
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      return yield* refused("The GitHub MCP proxy has no loopback port.");
    }
    httpServer = server;
    boundPort = address.port;
    return address.port;
  });

  const stop = Effect.fn("OpenBot.githubMcpStop")(function* () {
    clearPages();
    yield* retain(new Set());
    const server = httpServer;
    httpServer = null;
    boundPort = null;
    if (server) {
      yield* Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      });
    }
  });

  const url = (): string | null =>
    boundPort === null ? null : `http://127.0.0.1:${boundPort}/mcp`;

  const secretForAgent = (agentId: string): string => {
    const existing = agentSecrets.get(agentId);
    if (existing) return existing;
    const created = NodeCrypto.randomBytes(32).toString("base64url");
    registerSecret(created);
    agentSecrets.set(agentId, created);
    secretToAgent.set(created, agentId);
    return created;
  };

  const mcpConfigForAgent = (agentId: string): GitHubAgentMcpConfig | null => {
    const proxyUrl = url();
    if (!proxyUrl || !options.github.snapshot().connected) return null;
    const { allowAll, repos } = normalizedWhitelistFor(agentId);
    if (!allowAll && repos.size === 0) return null;
    return {
      id: GITHUB_CONNECTOR_MCP_SERVER_ID,
      name: GITHUB_CONNECTOR_MCP_SERVER_NAME,
      transport: "http",
      url: proxyUrl,
      headers: {
        Authorization: `Bearer ${secretForAgent(agentId)}`,
      },
    };
  };

  const mcpServerConfig = (): GitHubAgentMcpConfig | null => {
    const proxyUrl = url();
    if (!proxyUrl || !options.github.snapshot().connected) return null;
    return {
      id: GITHUB_CONNECTOR_MCP_SERVER_ID,
      name: GITHUB_CONNECTOR_MCP_SERVER_NAME,
      transport: "http",
      url: proxyUrl,
      headers: {
        Authorization: `Bearer ${baseSecret}`,
      },
    };
  };

  // Automatically invalidate cached pages and drop revoked upstream sessions when GitHub access changes.
  const unsubAccess = options.github.onAccessChange?.((event) => {
    switch (event.kind) {
      case "disconnected":
        clearPages();
        retainSync(new Set());
        break;
      case "agentRepos":
        clearPages(event.agentId);
        break;
      case "accountRemoved":
      case "accountExpired":
      case "tokenChanged":
        clearPages({ accountKey: event.accountKey });
        if (options.github.activeTokens) {
          retainSync(options.github.activeTokens());
        }
        break;
      case "botTokensChanged":
        if (options.github.activeTokens) {
          retainSync(options.github.activeTokens());
        }
        break;
    }
  });
  const unsubDisconnect =
    !unsubAccess && options.github.onDisconnect
      ? options.github.onDisconnect(() => {
          clearPages();
          retainSync(new Set());
        })
      : undefined;

  if (options.startServer !== false) {
    yield* start(options.preferredPort ?? null).pipe(Effect.ignore);
  }

  if (Option.isSome(scopeOpt)) {
    yield* Scope.addFinalizer(
      scopeOpt.value,
      Effect.gen(function* () {
        unsubAccess?.();
        unsubDisconnect?.();
        yield* stop().pipe(Effect.ignore);
      }),
    );
  }

  const paginateDirectPayload = Effect.fn("OpenBot.githubMcpPaginate")(function* (
    agentId: string,
    payload: unknown,
    meta?: {
      readonly owner?: string | null;
      readonly repo?: string | null;
      readonly accountKey?: string | null;
    },
  ) {
    const safePayload = redactDeep(payload);
    const serialized =
      typeof safePayload === "string" ? safePayload : encodeJsonUnknown(safePayload);
    const totalBytes = Buffer.byteLength(serialized, "utf8");
    if (totalBytes <= pageSizeBytes) {
      return {
        truncated: false as const,
        data: safePayload,
      };
    }
    if (totalBytes > maxPendingBytes) {
      return yield* refused(
        "GitHub reply is too large to cache (> 8 MiB). Use smaller pages or filter the query.",
      );
    }
    const currentMs = nowMs();
    pruneDirectPages(currentMs);
    const chunks = splitTextByUtf8JsonBytes(serialized, pageSizeBytes);
    const pageId = `ghp_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`;
    while (directPendingBytes + totalBytes > maxPendingBytes) {
      const oldest = directPageCache.keys().next().value;
      if (oldest === undefined) break;
      dropDirectPage(oldest);
    }
    const timer = scheduleUnrefTimeout(() => dropDirectPage(pageId), pageTtlMs);
    directPageCache.set(pageId, {
      pageId,
      agentId,
      accountKey:
        meta?.accountKey ??
        options.github.accountKeyForRepo?.(
          meta?.owner && meta?.repo ? `${meta.owner}/${meta.repo}` : null,
        ) ??
        null,
      owner: meta?.owner ?? null,
      repo: meta?.repo ?? null,
      chunks,
      totalChars: serialized.length,
      bytes: totalBytes,
      expiresAtMs: currentMs + pageTtlMs,
      timer,
    });
    directPendingBytes += totalBytes;
    pruneDirectPages(currentMs);
    return {
      truncated: true as const,
      pageId,
      cursor: 0,
      nextCursor: chunks.length > 1 ? 1 : null,
      totalPages: chunks.length,
      totalChars: serialized.length,
      content: chunks[0] ?? "",
    };
  });

  const callTool = Effect.fn("OpenBot.githubMcpCallTool")(function* (
    input: GitHubMcpProxyCallInput,
  ): Effect.fn.Return<unknown, OpenBotChannelError> {
    const args = isRecord(input.arguments) ? input.arguments : {};

    switch (input.name) {
      case "openbot_read_result_page": {
        const userToken = yield* resolveUserToken();
        if (!userToken) {
          return failedResult("GitHub is not connected.");
        }
        return results.read(args.cursor, (access) => pageAllowed(userToken, input.agentId, access));
      }

      case "github_page": {
        const pageId = readOptionalString(args, "pageId");
        if (!pageId) return yield* refused('Missing "pageId" parameter.');
        const currentMs = nowMs();
        pruneDirectPages(currentMs);
        const entry = directPageCache.get(pageId);
        if (!entry || entry.agentId !== input.agentId) {
          return yield* notFound("GitHub result page not found or expired.");
        }
        const rawCursor = args.cursor;
        const cursor =
          typeof rawCursor === "number" && Number.isInteger(rawCursor) && rawCursor >= 0
            ? rawCursor
            : 1;
        if (cursor >= entry.chunks.length) {
          return yield* refused(
            `Cursor ${cursor} is out of range (totalPages=${entry.chunks.length}).`,
          );
        }
        return {
          pageId: entry.pageId,
          cursor,
          nextCursor: cursor + 1 < entry.chunks.length ? cursor + 1 : null,
          totalPages: entry.chunks.length,
          totalChars: entry.totalChars,
          content: entry.chunks[cursor] ?? "",
        };
      }

      case "list_issues": {
        const owner = yield* readRequiredSegment(args, "owner");
        const repo = yield* readRequiredSegment(args, "repo");
        yield* assertRepoAllowed(input.agentId, owner, repo);
        const params = new URLSearchParams();
        const state = readOptionalString(args, "state");
        if (state) params.set("state", state);
        const labels = readOptionalString(args, "labels");
        if (labels) params.set("labels", labels);
        const perPage = readOptionalPositiveInt(args, "per_page", 100);
        if (perPage) params.set("per_page", String(perPage));
        const page = readOptionalPositiveInt(args, "page", 1_000);
        if (page) params.set("page", String(page));
        const query = params.toString();
        const data = yield* options.github.restRequest({
          method: "GET",
          apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues${query ? `?${query}` : ""}`,
        });
        return yield* paginateDirectPayload(input.agentId, data, { owner, repo });
      }

      case "get_issue": {
        const owner = yield* readRequiredSegment(args, "owner");
        const repo = yield* readRequiredSegment(args, "repo");
        const issueNumber = yield* readRequiredPositiveInt(args, "issue_number");
        yield* assertRepoAllowed(input.agentId, owner, repo);
        const data = yield* options.github.restRequest({
          method: "GET",
          apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`,
        });
        return yield* paginateDirectPayload(input.agentId, data, { owner, repo });
      }

      case "create_issue": {
        const owner = yield* readRequiredSegment(args, "owner");
        const repo = yield* readRequiredSegment(args, "repo");
        const title = readOptionalString(args, "title");
        if (!title) return yield* refused('Missing "title" parameter.');
        yield* assertRepoAllowed(input.agentId, owner, repo);
        const body = readOptionalString(args, "body");
        const labels = readOptionalStringArray(args, "labels");
        const assignees = readOptionalStringArray(args, "assignees");
        const data = yield* options.github.restRequest({
          method: "POST",
          apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
          body: {
            title,
            ...(body !== undefined ? { body } : {}),
            ...(labels !== undefined ? { labels } : {}),
            ...(assignees !== undefined ? { assignees } : {}),
          },
        });
        return yield* paginateDirectPayload(input.agentId, data, { owner, repo });
      }

      case "list_pulls": {
        const owner = yield* readRequiredSegment(args, "owner");
        const repo = yield* readRequiredSegment(args, "repo");
        yield* assertRepoAllowed(input.agentId, owner, repo);
        const params = new URLSearchParams();
        const state = readOptionalString(args, "state");
        if (state) params.set("state", state);
        const head = readOptionalString(args, "head");
        if (head) params.set("head", head);
        const base = readOptionalString(args, "base");
        if (base) params.set("base", base);
        const perPage = readOptionalPositiveInt(args, "per_page", 100);
        if (perPage) params.set("per_page", String(perPage));
        const page = readOptionalPositiveInt(args, "page", 1_000);
        if (page) params.set("page", String(page));
        const query = params.toString();
        const data = yield* options.github.restRequest({
          method: "GET",
          apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls${query ? `?${query}` : ""}`,
        });
        return yield* paginateDirectPayload(input.agentId, data, { owner, repo });
      }

      case "get_pull": {
        const owner = yield* readRequiredSegment(args, "owner");
        const repo = yield* readRequiredSegment(args, "repo");
        const pullNumber = yield* readRequiredPositiveInt(args, "pull_number");
        yield* assertRepoAllowed(input.agentId, owner, repo);
        const data = yield* options.github.restRequest({
          method: "GET",
          apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`,
        });
        return yield* paginateDirectPayload(input.agentId, data, { owner, repo });
      }

      case "get_file_contents": {
        const owner = yield* readRequiredSegment(args, "owner");
        const repo = yield* readRequiredSegment(args, "repo");
        const filePath = readOptionalString(args, "path");
        if (!filePath) return yield* refused('Missing "path" parameter.');
        yield* assertRepoAllowed(input.agentId, owner, repo);
        const ref = readOptionalString(args, "ref");
        const encodedPath = encodeFilePath(filePath);
        const data = yield* options.github.restRequest({
          method: "GET",
          apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
        });
        if (isRecord(data) && data.encoding === "base64" && typeof data.content === "string") {
          const decoded = Buffer.from(data.content.replace(/\s+/gu, ""), "base64").toString("utf8");
          return yield* paginateDirectPayload(
            input.agentId,
            {
              ...data,
              decodedContent: decoded,
            },
            { owner, repo },
          );
        }
        return yield* paginateDirectPayload(input.agentId, data, { owner, repo });
      }

      case "search_code": {
        const rawQuery = readOptionalString(args, "query") ?? readOptionalString(args, "q");
        if (!rawQuery) return yield* refused('Missing "query" parameter.');
        const { allowAll, repos, owners, repoNames } = normalizedWhitelistFor(input.agentId);
        if (!allowAll && repos.size === 0) {
          return yield* refused(
            `Agent "${input.agentId}" is not authorized to search any GitHub repositories.`,
          );
        }

        const explicitOwner = readOptionalString(args, "owner");
        const explicitRepo = readOptionalString(args, "repo");
        let scopedQuery = rawQuery;
        if (explicitOwner && explicitRepo) {
          yield* assertRepoAllowed(input.agentId, explicitOwner, explicitRepo);
          scopedQuery = `${scopedQuery} repo:${explicitOwner}/${explicitRepo}`;
        } else if (explicitOwner && !allowAll && !owners.has(explicitOwner.toLowerCase())) {
          return yield* refused(
            `Agent "${input.agentId}" is not authorized to search GitHub owner "${explicitOwner}".`,
          );
        } else if (explicitRepo) {
          const slash = SAFE_REPO_RE.exec(explicitRepo);
          if (slash?.[1] && slash[2]) {
            yield* assertRepoAllowed(input.agentId, slash[1], slash[2]);
            scopedQuery = `${scopedQuery} repo:${slash[1]}/${slash[2]}`;
          } else if (!allowAll && !repoNames.has(explicitRepo.toLowerCase())) {
            return yield* refused(
              `Agent "${input.agentId}" is not authorized to search GitHub repository "${explicitRepo}".`,
            );
          }
        }

        const mentionedRepos: string[] = [];
        for (const match of scopedQuery.matchAll(QUERY_REPO_RE)) {
          if (match[1]) mentionedRepos.push(match[1]);
        }
        for (const fullName of mentionedRepos) {
          const [owner, repo] = fullName.split("/");
          if (!owner || !repo) continue;
          yield* assertRepoAllowed(input.agentId, owner, repo);
        }
        if (!allowAll) {
          for (const match of scopedQuery.matchAll(QUERY_OWNER_RE)) {
            if (match[1] && !owners.has(match[1].toLowerCase())) {
              return yield* refused(
                `Agent "${input.agentId}" is not authorized to search GitHub owner "${match[1]}".`,
              );
            }
          }
        }
        const perPage = readOptionalPositiveInt(args, "per_page", 100);
        const page = readOptionalPositiveInt(args, "page", 100);

        // GitHub Code Search rejects queries with >5 repo: qualifiers with HTTP 422.
        if (mentionedRepos.length === 0 && !allowAll) {
          const allAllowed = [...repos].filter((fullName) => {
            if (explicitOwner && !fullName.startsWith(`${explicitOwner.toLowerCase()}/`)) {
              return false;
            }
            if (
              explicitRepo &&
              !explicitRepo.includes("/") &&
              !fullName.endsWith(`/${explicitRepo.toLowerCase()}`)
            ) {
              return false;
            }
            return true;
          });
          const batches: string[][] = [];
          for (let i = 0; i < allAllowed.length; i += MAX_SEARCH_REPOS_PER_QUERY) {
            batches.push(allAllowed.slice(i, i + MAX_SEARCH_REPOS_PER_QUERY));
          }
          const mergedItems: unknown[] = [];
          const seenKeys = new Set<string>();
          for (const batch of batches) {
            const qualifiers = batch.map((fullName) => `repo:${fullName}`).join(" ");
            const params = new URLSearchParams({ q: `${scopedQuery} ${qualifiers}` });
            if (perPage) params.set("per_page", String(perPage));
            if (page) params.set("page", String(page));
            const batchData = yield* options.github.restRequest({
              method: "GET",
              apiPath: `/search/code?${params.toString()}`,
            });
            if (isRecord(batchData) && Array.isArray(batchData.items)) {
              for (const item of batchData.items) {
                if (!isRecord(item) || !isRecord(item.repository)) continue;
                const fullName = item.repository.full_name;
                if (typeof fullName !== "string" || !repos.has(fullName.toLowerCase())) continue;
                const dedup =
                  typeof item.html_url === "string"
                    ? item.html_url
                    : `${fullName}:${String(item.path ?? "")}:${String(item.sha ?? "")}`;
                if (seenKeys.has(dedup)) continue;
                seenKeys.add(dedup);
                mergedItems.push(item);
              }
            }
          }
          return yield* paginateDirectPayload(input.agentId, {
            total_count: mergedItems.length,
            incomplete_results: false,
            items: mergedItems,
          });
        }

        const params = new URLSearchParams({ q: scopedQuery });
        if (perPage) params.set("per_page", String(perPage));
        if (page) params.set("page", String(page));

        const data = yield* options.github.restRequest({
          method: "GET",
          apiPath: `/search/code?${params.toString()}`,
        });

        if (!allowAll && isRecord(data) && Array.isArray(data.items)) {
          const filteredItems = data.items.filter((item) => {
            if (!isRecord(item) || !isRecord(item.repository)) return false;
            const fullName = item.repository.full_name;
            return typeof fullName === "string" && repos.has(fullName.toLowerCase());
          });
          return yield* paginateDirectPayload(input.agentId, {
            ...data,
            total_count: filteredItems.length,
            items: filteredItems,
          });
        }
        return yield* paginateDirectPayload(input.agentId, data);
      }

      default: {
        // Strict repo scoping before even checking token or contacting upstream.
        yield* assertArgsAllowedForAgent(input.agentId, args);
        const userToken = yield* resolveUserToken();
        if (!userToken) {
          return yield* refused(`Unknown GitHub MCP proxy tool "${input.name}".`);
        }
        return yield* executeUpstreamToolCall({
          agentId: input.agentId,
          userToken,
          toolName: input.name,
          args,
          textPages: false,
        });
      }
    }
  });

  const discoverUpstreamTools = Effect.fn("OpenBot.githubMcpDiscoverTools")(function* (
    textPages = false,
  ) {
    const userToken = yield* resolveUserToken();
    if (!userToken) {
      return yield* refused("GitHub is not connected.");
    }
    const listed = yield* listUpstreamToolsForToken(userToken, undefined, textPages);
    return listed.tools;
  });

  return {
    listTools: () => [...GITHUB_MCP_PROXY_TOOLS],
    discoverUpstreamTools,
    callTool,
    clearPages,
    retain,
    start,
    stop,
    url,
    mcpConfigForAgent,
    mcpServerConfig,
    pendingBytes: () => results.pendingBytes() + directPendingBytes,
  };
});

export type GitHubMcpProxy = Effect.Success<ReturnType<typeof makeGitHubMcpProxy>>;
