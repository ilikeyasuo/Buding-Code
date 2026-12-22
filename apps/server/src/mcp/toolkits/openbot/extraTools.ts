import {
  isOpenBotSettingLinkId,
  isOpenBotWorkThreadId,
  OPENBOT_LOCAL_MEMBER_ID,
  OPENBOT_SETTING_LINK_ROUTES,
  OPENBOT_SETTING_LINK_SCOPES,
  openbotSettingLinkItemType,
  OpenBotAskUiValue,
  OpenBotSettingLinkChatCard,
  OpenBotSettingLinkIdSchema,
  OrchestratorMcpFailure,
  ProjectId,
  TrimmedNonEmptyString,
  type OpenBotSettingLinkId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Random from "effect/Random";
import * as PubSub from "effect/PubSub";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { mcpServerVariableRecord } from "@t3tools/contracts";
import { redactSecrets, type ChannelMessage } from "@t3tools/openbot-vendor";
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import * as ServerConfig from "../../../config.ts";
import { ChannelViewer } from "../../../openbot/AgentAccessStore.ts";
import type { BotAskUi } from "../../../openbot/BotAskUi.ts";
import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as McpClientOAuth from "../../McpClientOAuth.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { loadCaller } from "../../threadAccess.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const extraDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

const encodeUnknownJsonSync = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const MAX_OEMBED_BYTES = 128 * 1024;
const MAX_VIDEO_PAGE_BYTES = 512 * 1024;
const MAX_TRANSCRIPT_BYTES = 256 * 1024;
const MAX_TRANSCRIPT_CHARS = 24_000;
const MAX_DESCRIPTION_CHARS = 4_000;
const MAX_SEARCH_HTML_BYTES = 512 * 1024;
const MAX_SEARCH_JSON_BYTES = 128 * 1024;
const MAX_MCP_PROBE_BYTES = 64 * 1024;

export type VideoProvider = "youtube" | "vimeo" | "tiktok" | "x" | "instagram";

export interface ValidatedVideoTarget {
  readonly provider: VideoProvider;
  readonly url: URL;
  readonly videoId: string | null;
}

export type ExtraFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type CommandChecker = (
  command: string,
) => Promise<{ readonly found: boolean; readonly resolvedPath?: string; readonly error?: string }>;

export interface OpenBotExtraDeps {
  readonly fetch?: ExtraFetch;
  readonly checkCommand?: CommandChecker;
  readonly timeoutMs?: number;
  readonly askUi?: Pick<BotAskUi, "requestInput">;
}

interface HttpCallResult {
  readonly status: number;
  readonly ok: boolean;
  readonly body: string;
}

class ExtraHttpError extends Schema.TaggedError<ExtraHttpError>()("ExtraHttpError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

const MCP_INITIALIZE_PAYLOAD =
  '{"jsonrpc":"2.0","id":"probe-1","method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"buding-code-probe","version":"1.0.0"}}}';

function parseUrlSafe(raw: string): URL | null {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const parseJsonUnknown = (raw: string): unknown | undefined => {
  const decoded = decodeUnknownJson(raw);
  return Option.isSome(decoded) ? decoded.value : undefined;
};

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const stated = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const VIMEO_HOSTS = new Set(["vimeo.com", "www.vimeo.com", "player.vimeo.com"]);

const TIKTOK_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
]);

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,20}$/;

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  const a = nums[0]!;
  const b = nums[1]!;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrLocalHost(rawHostname: string): boolean {
  const host = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (host.length === 0) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "::1"
  ) {
    return true;
  }
  // Reject IPv6 literals, decimal/hex integer IPs, and private/raw IPv4 literals.
  if (host.includes(":")) return true;
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return true;
  return isPrivateIpv4(host);
}

function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0] ?? "";
    return YOUTUBE_VIDEO_ID_PATTERN.test(id) ? id : null;
  }
  const vParam = url.searchParams.get("v");
  if (vParam && YOUTUBE_VIDEO_ID_PATTERN.test(vParam)) return vParam;
  const segments = url.pathname.split("/").filter(Boolean);
  if (
    segments.length >= 2 &&
    (segments[0] === "shorts" || segments[0] === "embed" || segments[0] === "live")
  ) {
    const id = segments[1] ?? "";
    return YOUTUBE_VIDEO_ID_PATTERN.test(id) ? id : null;
  }
  return null;
}

export function validatePublicVideoUrl(rawUrl: string): ValidatedVideoTarget | { error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { error: "Invalid video URL." };
  }
  if (parsed.protocol !== "https:") {
    return { error: "Only public https:// video URLs are allowed." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { error: "Video URLs must not contain embedded credentials." };
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return { error: "Non-standard ports are not allowed for video URLs." };
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHost(host)) {
    return { error: "Private, loopback, or local network addresses are not allowed." };
  }

  let provider: VideoProvider | null = null;
  if (YOUTUBE_HOSTS.has(host)) provider = "youtube";
  else if (VIMEO_HOSTS.has(host)) provider = "vimeo";
  else if (TIKTOK_HOSTS.has(host)) provider = "tiktok";
  else if (X_HOSTS.has(host)) provider = "x";
  else if (INSTAGRAM_HOSTS.has(host)) provider = "instagram";

  if (provider === null) {
    return {
      error:
        "Unsupported video host. Supported providers: YouTube, Vimeo, TikTok, X (Twitter), and Instagram.",
    };
  }

  const videoId = provider === "youtube" ? extractYouTubeVideoId(parsed) : null;
  if (provider === "youtube" && videoId === null) {
    return { error: "Could not identify a YouTube video ID in the provided URL." };
  }

  return { provider, url: parsed, videoId };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_match, code: string) => {
      const value = Number(code);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const value = Number.parseInt(hex, 16);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : "";
    });
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function truncateText(input: string, maxChars: number): string {
  const trimmed = input.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function concatBytesWithLimit(chunks: ReadonlyArray<Uint8Array>, maxBytes: number): string {
  let total = 0;
  const bounded: Uint8Array[] = [];
  for (const chunk of chunks) {
    if (total >= maxBytes) break;
    const remaining = maxBytes - total;
    if (chunk.byteLength > remaining) {
      bounded.push(chunk.subarray(0, remaining));
      total += remaining;
      break;
    }
    bounded.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of bounded) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength <= maxBytes) return text;
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, maxBytes));
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      const remaining = maxBytes - total;
      if (chunk.byteLength > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        total += remaining;
        await reader.cancel();
        break;
      }
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return concatBytesWithLimit(chunks, maxBytes);
}

function performHttpCall(
  customFetch: ExtraFetch | undefined,
  options: {
    readonly url: string;
    readonly method: "GET" | "POST" | "OPTIONS";
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly timeoutMs: number;
    readonly maxBytes: number;
  },
): Effect.Effect<HttpCallResult, ExtraHttpError> {
  if (customFetch !== undefined) {
    return Effect.tryPromise({
      try: async () => {
        const response = await customFetch(options.url, {
          method: options.method,
          ...(options.headers ? { headers: options.headers } : {}),
          ...(options.body !== undefined ? { body: options.body } : {}),
          redirect: "error",
          signal: AbortSignal.timeout(options.timeoutMs),
        });
        const body = await readResponseTextWithLimit(response, options.maxBytes).catch(() => "");
        return { status: response.status, ok: response.ok, body };
      },
      catch: (cause) => new ExtraHttpError({ message: stated(cause) }),
    });
  }

  const executeWithClient = Effect.fn("OpenBotExtraTools.executeHttp")(function* (
    client: HttpClient.HttpClient,
  ) {
    let request =
      options.method === "POST"
        ? HttpClientRequest.post(options.url)
        : options.method === "OPTIONS"
          ? HttpClientRequest.options(options.url)
          : HttpClientRequest.get(options.url);
    if (options.headers) {
      request = HttpClientRequest.setHeaders(request, options.headers);
    }
    if (options.body !== undefined) {
      request = HttpClientRequest.bodyText(
        request,
        options.body,
        options.headers?.["content-type"] ?? "application/json",
      );
    }

    const response = yield* client.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.mapError((cause) => new ExtraHttpError({ message: stated(cause) })),
      Effect.timeoutOption(Duration.millis(options.timeoutMs)),
      Effect.flatMap((opt) =>
        Effect.fromOption(opt).pipe(
          Effect.mapError(
            (cause) =>
              new ExtraHttpError({
                message: `Request timed out after ${options.timeoutMs}ms.`,
                cause,
              }),
          ),
        ),
      ),
    );
    if (response.status >= 300 && response.status < 400) {
      return yield* new ExtraHttpError({
        message: `HTTP ${response.status} redirect was blocked for security reasons.`,
      });
    }

    let collected = 0;
    const chunks: Uint8Array[] = [];
    yield* response.stream.pipe(
      Stream.takeUntil((chunk) => {
        collected += chunk.byteLength;
        return collected >= options.maxBytes;
      }),
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          chunks.push(chunk);
        }),
      ),
      Effect.ignore,
    );

    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      body: concatBytesWithLimit(chunks, options.maxBytes),
    };
  });

  return Effect.gen(function* () {
    const existing = yield* Effect.serviceOption(HttpClient.HttpClient);
    if (Option.isSome(existing)) {
      return yield* executeWithClient(existing.value);
    }
    return yield* Effect.scoped(
      Effect.flatMap(HttpClient.HttpClient, executeWithClient).pipe(
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readStringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNumberField(record: Record<string, unknown> | null, key: string): number | undefined {
  const value = record?.[key];
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

export function parseYouTubeTranscriptJson3(raw: string): string | undefined {
  const parsed = parseJsonUnknown(raw);
  if (parsed === undefined) return undefined;
  const root = asRecord(parsed);
  const events = Array.isArray(root?.events) ? root.events : [];
  const parts: string[] = [];
  for (const event of events) {
    const rec = asRecord(event);
    const segs = Array.isArray(rec?.segs) ? rec.segs : [];
    for (const seg of segs) {
      const segRec = asRecord(seg);
      const utf8 = typeof segRec?.utf8 === "string" ? segRec.utf8 : "";
      if (utf8.trim().length > 0) parts.push(utf8);
    }
  }
  const joined = parts.join(" ").replace(/\s+/g, " ").trim();
  return joined.length > 0 ? truncateText(joined, MAX_TRANSCRIPT_CHARS) : undefined;
}

export function parseYouTubeTranscriptXml(raw: string): string | undefined {
  const parts: string[] = [];
  const regex = /<text\b[^>]*>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null = regex.exec(raw);
  while (match !== null) {
    const cleaned = decodeHtmlEntities(match[1] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length > 0) parts.push(cleaned);
    match = regex.exec(raw);
  }
  const joined = parts.join(" ").trim();
  return joined.length > 0 ? truncateText(joined, MAX_TRANSCRIPT_CHARS) : undefined;
}

function extractYouTubeWatchMetadata(html: string): {
  readonly duration?: number;
  readonly description?: string;
  readonly captionUrl?: string;
} {
  const marker = "ytInitialPlayerResponse";
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return {};
  const braceStart = html.indexOf("{", markerIndex);
  if (braceStart < 0) return {};

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIndex = -1;
  for (let i = braceStart; i < html.length; i += 1) {
    const ch = html[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        endIndex = i + 1;
        break;
      }
    }
  }
  if (endIndex < 0) return {};

  const parsed = parseJsonUnknown(html.slice(braceStart, endIndex));
  if (parsed === undefined) return {};
  const root = asRecord(parsed);
  const videoDetails = asRecord(root?.videoDetails);
  const duration = readNumberField(videoDetails, "lengthSeconds");
  const rawDescription = readStringField(videoDetails, "shortDescription");
  const description =
    rawDescription !== null ? truncateText(rawDescription, MAX_DESCRIPTION_CHARS) : undefined;

  const captions = asRecord(root?.captions);
  const tracklist = asRecord(captions?.playerCaptionsTracklistRenderer);
  const captionTracks = Array.isArray(tracklist?.captionTracks) ? tracklist.captionTracks : [];
  let chosenUrl: string | undefined;
  let fallbackUrl: string | undefined;
  for (const track of captionTracks) {
    const trackRec = asRecord(track);
    const baseUrl = readStringField(trackRec, "baseUrl");
    if (!baseUrl) continue;
    if (fallbackUrl === undefined) fallbackUrl = baseUrl;
    const lang = (readStringField(trackRec, "languageCode") ?? "").toLowerCase();
    const kind = (readStringField(trackRec, "kind") ?? "").toLowerCase();
    if (lang.startsWith("en") && kind !== "asr") {
      chosenUrl = baseUrl;
      break;
    }
    if (lang.startsWith("en") && chosenUrl === undefined) {
      chosenUrl = baseUrl;
    }
  }

  const resolvedCaptionUrl = chosenUrl ?? fallbackUrl;
  return {
    ...(duration !== undefined ? { duration } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(resolvedCaptionUrl !== undefined ? { captionUrl: resolvedCaptionUrl } : {}),
  };
}

function isSafeYouTubeCaptionUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.port !== "" && parsed.port !== "443") return null;
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHost(host) || !YOUTUBE_HOSTS.has(host)) return null;
  return parsed;
}

function oEmbedUrlForTarget(target: ValidatedVideoTarget): string {
  const encoded = encodeURIComponent(target.url.toString());
  switch (target.provider) {
    case "youtube": {
      const canonical = `https://www.youtube.com/watch?v=${target.videoId!}`;
      return `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`;
    }
    case "vimeo":
      return `https://vimeo.com/api/oembed.json?url=${encoded}`;
    case "tiktok":
      return `https://www.tiktok.com/oembed?url=${encoded}`;
    case "x":
      return `https://publish.twitter.com/oembed?url=${encoded}`;
    case "instagram":
      return `https://www.instagram.com/api/v1/oembed/?url=${encoded}`;
  }
}

function unwrapDuckDuckGoUrl(rawHref: string): string | null {
  const decodedHref = decodeHtmlEntities(rawHref).trim();
  if (decodedHref.length === 0) return null;
  const normalized = decodedHref.startsWith("//") ? `https:${decodedHref}` : decodedHref;
  let parsed: URL;
  try {
    parsed = new URL(normalized, "https://duckduckgo.com");
  } catch {
    return null;
  }
  if (
    (parsed.hostname === "duckduckgo.com" || parsed.hostname.endsWith(".duckduckgo.com")) &&
    parsed.pathname.startsWith("/l/")
  ) {
    const uddg = parsed.searchParams.get("uddg");
    if (!uddg) return null;
    try {
      const target = new URL(uddg);
      return target.protocol === "http:" || target.protocol === "https:" ? target.toString() : null;
    } catch {
      return null;
    }
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
}

export interface WebSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export function parseDuckDuckGoHtmlResults(
  html: string,
  maxResults: number,
): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const seen = new Set<string>();
  const linkRegex =
    /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<(?:a|div|span)\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;

  const links: Array<{
    readonly index: number;
    readonly endIndex: number;
    readonly href: string;
    readonly title: string;
  }> = [];
  let linkMatch: RegExpExecArray | null = linkRegex.exec(html);
  while (linkMatch !== null) {
    links.push({
      index: linkMatch.index,
      endIndex: linkMatch.index + linkMatch[0].length,
      href: linkMatch[1] ?? "",
      title: stripHtmlTags(linkMatch[2] ?? ""),
    });
    linkMatch = linkRegex.exec(html);
  }

  for (let i = 0; i < links.length && results.length < maxResults; i += 1) {
    const current = links[i]!;
    const url = unwrapDuckDuckGoUrl(current.href);
    if (!url || !current.title || seen.has(url)) continue;
    const nextStart = links[i + 1]?.index ?? html.length;
    const slice = html.slice(current.endIndex, nextStart);
    snippetRegex.lastIndex = 0;
    const snippetMatch = snippetRegex.exec(slice);
    const snippet = snippetMatch ? stripHtmlTags(snippetMatch[1] ?? "") : "";
    seen.add(url);
    results.push({ title: current.title, url, snippet });
  }

  return results;
}

function parseDuckDuckGoInstantResults(raw: string, maxResults: number): WebSearchResultItem[] {
  const parsed = parseJsonUnknown(raw);
  const root = asRecord(parsed);
  if (!root) return [];

  const results: WebSearchResultItem[] = [];
  const seen = new Set<string>();

  const pushEntry = (title: string | null, url: string | null, snippet: string | null) => {
    if (results.length >= maxResults || !url || seen.has(url)) return;
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return;
    } catch {
      return;
    }
    const cleanTitle = (title ?? snippet ?? url).trim();
    const cleanSnippet = (snippet ?? "").trim();
    if (!cleanTitle) return;
    seen.add(url);
    results.push({ title: cleanTitle, url, snippet: cleanSnippet });
  };

  pushEntry(
    readStringField(root, "Heading"),
    readStringField(root, "AbstractURL"),
    readStringField(root, "AbstractText"),
  );

  const visitTopics = (entries: ReadonlyArray<unknown>) => {
    for (const item of entries) {
      if (results.length >= maxResults) return;
      const rec = asRecord(item);
      if (!rec) continue;
      if (Array.isArray(rec.Topics)) {
        visitTopics(rec.Topics);
        continue;
      }
      const firstUrl = readStringField(rec, "FirstURL");
      const text = readStringField(rec, "Text");
      if (!firstUrl || !text) continue;
      const splitIdx = text.indexOf(" - ");
      const title = splitIdx > 0 ? text.slice(0, splitIdx) : text;
      const snippet = splitIdx > 0 ? text.slice(splitIdx + 3) : text;
      pushEntry(title, firstUrl, snippet);
    }
  };

  if (Array.isArray(root.Results)) visitTopics(root.Results);
  if (Array.isArray(root.RelatedTopics)) visitTopics(root.RelatedTopics);
  return results;
}

export interface SettingCatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly route: string;
  readonly description: string;
  readonly keywords: readonly string[];
}

const SETTINGS_CATALOG: readonly SettingCatalogEntry[] = [
  {
    id: "general",
    title: "General",
    route: "/settings/general",
    description:
      "Core application preferences, startup behavior, notifications, send shortcut, and external link handling.",
    keywords: ["general", "defaults", "notifications", "startup", "send", "shortcut", "links"],
  },
  {
    id: "appearance",
    title: "Appearance",
    route: "/settings/appearance",
    description:
      "Theme (light, dark, system), language and locale, interface scale, UI font, and code font.",
    keywords: [
      "appearance",
      "theme",
      "dark",
      "light",
      "mode",
      "font",
      "size",
      "language",
      "locale",
      "translation",
      "i18n",
    ],
  },
  {
    id: "chat",
    title: "Chat",
    route: "/settings/chat",
    description:
      "Composer behavior, Enter vs Cmd/Ctrl+Enter sending, agent step visibility, thinking blocks, and message layout.",
    keywords: ["chat", "composer", "messages", "enter", "markdown", "steps", "thinking", "bubbles"],
  },
  {
    id: "voice",
    title: "Voice",
    route: "/settings/voice",
    description:
      "Speech-to-text dictation, microphone input, push-to-talk key, text-to-speech reply reading, and voice selection.",
    keywords: [
      "voice",
      "dictation",
      "microphone",
      "speech",
      "tts",
      "stt",
      "whisper",
      "read aloud",
      "audio",
      "push to talk",
    ],
  },
  {
    id: "diffs",
    title: "Diffs",
    route: "/settings/diffs",
    description: "Diff viewer layout (unified or split), whitespace handling, and syntax display.",
    keywords: ["diffs", "diff", "split", "unified", "code review", "changes", "patch"],
  },
  {
    id: "projects",
    title: "Projects",
    route: "/settings/projects",
    description:
      "Manage workspace projects, default directories, setup scripts, and project-scoped overrides.",
    keywords: ["projects", "workspace", "folder", "directory", "repo", "repository", "scripts"],
  },
  {
    id: "keybindings",
    title: "Keybindings",
    route: "/settings/keybindings",
    description: "View and customize keyboard shortcuts and command palette hotkeys.",
    keywords: ["keybindings", "shortcuts", "hotkeys", "keyboard", "keys", "cmd", "ctrl"],
  },
  {
    id: "snap-shot",
    title: "Snap-Shot",
    route: "/settings/snap-shot",
    description: "Configure screen capture shortcuts and screenshot annotation options.",
    keywords: ["snap-shot", "snapshot", "screenshot", "capture", "screen"],
  },
  {
    id: "providers",
    title: "Providers",
    route: "/settings/providers",
    description:
      "Configure AI coding agents and models (Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, Muse Code) and credentials.",
    keywords: [
      "providers",
      "models",
      "claude",
      "codex",
      "openai",
      "anthropic",
      "cursor",
      "grok",
      "opencode",
      "antigravity",
      "kiro",
      "pi",
      "llm",
      "subscription",
    ],
  },
  {
    id: "skills",
    title: "Skills",
    route: "/settings/skills",
    description: "Browse, install, enable, and manage local and shared agent skills (SKILL.md).",
    keywords: ["skills", "skill", "plugins", "capabilities", "prompts", "instructions"],
  },
  {
    id: "tools",
    title: "Tools & MCP",
    route: "/settings/tools",
    description:
      "Configure Model Context Protocol (MCP) servers, stdio/HTTP transports, OAuth connections, and tool gateway settings.",
    keywords: ["tools", "mcp", "servers", "gateway", "integrations", "stdio", "http", "sse"],
  },
  {
    id: "threads",
    title: "Threads",
    route: "/settings/threads",
    description: "Thread lifecycle, auto-settlement, archiving defaults, and conversation history.",
    keywords: ["threads", "conversations", "history", "auto-settlement", "cleanup"],
  },
  {
    id: "browser",
    title: "Browser",
    route: "/settings/browser",
    description:
      "Built-in preview browser settings, persistent profiles, cookies, and automated browsing defaults.",
    keywords: ["browser", "preview", "profiles", "cdp", "chrome", "web", "automation"],
  },
  {
    id: "devices",
    title: "Devices",
    route: "/settings/devices",
    description:
      "Pair and manage connected mobile (iOS/Android) and desktop client devices for remote control.",
    keywords: ["devices", "mobile", "ios", "android", "phone", "pairing", "qr"],
  },
  {
    id: "scheduled-tasks",
    title: "Scheduled Tasks",
    route: "/settings/scheduled-tasks",
    description:
      "Create and manage recurring cron tasks, automated routines, webhooks, and scheduled prompts.",
    keywords: ["scheduled", "tasks", "cron", "routines", "schedule", "timer", "automation", "jobs"],
  },
  {
    id: "bots",
    title: "Bots",
    route: "/settings/bots",
    description:
      "Create and configure OpenBot agents, personas, bot workspaces, channels, memories, and permissions.",
    keywords: ["bots", "openbot", "agents", "personas", "memory", "teammates"],
  },
  {
    id: "external-channels",
    title: "External Channels",
    route: "/settings/channels",
    description:
      "Connect external messaging channels (Slack, Discord, Telegram, Email, WhatsApp, webhooks) to your bots.",
    keywords: [
      "external-channels",
      "external channels",
      "channels",
      "slack",
      "discord",
      "telegram",
      "email",
      "whatsapp",
      "messaging",
      "webhooks",
      "bridge",
    ],
  },
  {
    id: "source-control",
    title: "Source Control",
    route: "/settings/source-control",
    description:
      "Git settings, GitHub/GitLab forge integration, pull request preferences, and commit co-author options.",
    keywords: [
      "source-control",
      "git",
      "github",
      "gitlab",
      "forge",
      "pr",
      "pull request",
      "commit",
    ],
  },
  {
    id: "worktrees",
    title: "Worktrees",
    route: "/settings/worktrees",
    description: "Git worktree isolation, branch naming conventions, and automatic cleanup.",
    keywords: ["worktrees", "worktree", "branches", "git", "isolation"],
  },
  {
    id: "connections",
    title: "Connections",
    route: "/settings/connections",
    description:
      "Manage connected environments, remote servers, peer links, and T3 Connect relay tunnels.",
    keywords: ["connections", "environments", "servers", "peer", "relay", "tunnel", "t3 connect"],
  },
  {
    id: "access",
    title: "Access & Permissions",
    route: "/settings/access",
    description:
      "Runtime mode ceilings, approval policies, OAuth MCP client permissions, and guest links.",
    keywords: ["access", "permissions", "security", "oauth", "guest", "approval", "runtime mode"],
  },
  {
    id: "remote-control",
    title: "Remote Control",
    route: "/settings/remote-control",
    description:
      "Share this desktop host over LAN, Tailscale, or T3 Connect for remote web and mobile access.",
    keywords: [
      "remote-control",
      "remote",
      "host",
      "tailscale",
      "lan",
      "tunnel",
      "share",
      "pairing",
    ],
  },
  {
    id: "secrets",
    title: "Secrets & Vault",
    route: "/settings/secrets",
    description:
      "Manage secret providers, saved API keys, encrypted OpenBot Vault logins, payment cards, and contacts.",
    keywords: [
      "secrets",
      "vault",
      "api key",
      "api keys",
      "passwords",
      "credentials",
      "cards",
      "1password",
      "env",
    ],
  },
  {
    id: "platform",
    title: "Platform",
    route: "/settings/platform",
    description:
      "Organization policies, managed settings, team governance, and enterprise controls.",
    keywords: ["platform", "organization", "enterprise", "policy", "managed", "admin", "team"],
  },
  {
    id: "maintenance",
    title: "Maintenance",
    route: "/settings/maintenance",
    description:
      "Server updates, cache and storage cleanup, database health, and backup/recovery utilities.",
    keywords: [
      "maintenance",
      "update",
      "updates",
      "cache",
      "storage",
      "cleanup",
      "database",
      "reset",
    ],
  },
  {
    id: "diagnostics",
    title: "Diagnostics",
    route: "/settings/diagnostics",
    description:
      "Server logs, WebSocket connection diagnostics, performance metrics, and health checks.",
    keywords: ["diagnostics", "logs", "debug", "troubleshooting", "health", "metrics", "status"],
  },
  {
    id: "labs",
    title: "Labs",
    route: "/settings/labs",
    description: "Experimental features and beta toggles such as Workflows and Thread Groups.",
    keywords: ["labs", "experimental", "beta", "workflows", "thread groups", "flags", "preview"],
  },
  {
    id: "archived",
    title: "Archived",
    route: "/settings/archived",
    description: "Browse, restore, or permanently remove archived threads and chats.",
    keywords: ["archived", "archive", "deleted", "restore", "old threads"],
  },
  {
    id: "about",
    title: "About",
    route: "/settings/about",
    description: "App version information, release notes, and open-source software licenses.",
    keywords: ["about", "version", "license", "licenses", "changelog", "release"],
  },
];

interface CanonicalSettingLinkEntry {
  readonly id: OpenBotSettingLinkId;
  readonly title: string;
  readonly route: string;
  readonly description: string;
  readonly keywords: readonly string[];
}

const CANONICAL_SETTING_LINKS: Readonly<Record<OpenBotSettingLinkId, CanonicalSettingLinkEntry>> = {
  "general.send-shortcut": {
    id: "general.send-shortcut",
    title: "Send shortcut",
    route: OPENBOT_SETTING_LINK_ROUTES["general.send-shortcut"],
    description: "Choose whether Enter or Cmd/Ctrl+Enter sends messages.",
    keywords: ["send", "shortcut", "enter", "return", "composer"],
  },
  "general.sort-chats": {
    id: "general.sort-chats",
    title: "Sort chats",
    route: OPENBOT_SETTING_LINK_ROUTES["general.sort-chats"],
    description: "Control how conversations and threads are sorted in the sidebar.",
    keywords: ["sort", "chats", "order", "sidebar"],
  },
  "general.agent-steps": {
    id: "general.agent-steps",
    title: "Agent steps visibility",
    route: OPENBOT_SETTING_LINK_ROUTES["general.agent-steps"],
    description: "Show or hide intermediate tool steps and thinking details in chat.",
    keywords: ["agent", "steps", "tools", "thinking"],
  },
  "general.compact-message-actions": {
    id: "general.compact-message-actions",
    title: "Compact message actions",
    route: OPENBOT_SETTING_LINK_ROUTES["general.compact-message-actions"],
    description: "Toggle compact action controls on chat messages.",
    keywords: ["compact", "message", "actions"],
  },
  "general.external-links": {
    id: "general.external-links",
    title: "External links",
    route: OPENBOT_SETTING_LINK_ROUTES["general.external-links"],
    description: "Configure how external links open from chats.",
    keywords: ["external", "links", "browser", "open"],
  },
  "appearance.theme": {
    id: "appearance.theme",
    title: "Theme",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.theme"],
    description: "Switch between Light, Dark, and System theme.",
    keywords: ["theme", "dark", "light", "system"],
  },
  "appearance.language": {
    id: "appearance.language",
    title: "Language",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.language"],
    description: "Choose the display language and locale.",
    keywords: ["language", "locale", "translation", "i18n"],
  },
  "appearance.interface-size": {
    id: "appearance.interface-size",
    title: "Interface size",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.interface-size"],
    description: "Adjust interface density and text scale.",
    keywords: ["interface", "size", "scale", "zoom"],
  },
  "appearance.interface-font": {
    id: "appearance.interface-font",
    title: "Interface font",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.interface-font"],
    description: "Customize the primary UI typeface.",
    keywords: ["interface", "font", "typeface"],
  },
  "appearance.code-font": {
    id: "appearance.code-font",
    title: "Code font",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.code-font"],
    description: "Customize the monospace code font.",
    keywords: ["code", "font", "monospace"],
  },
  "appearance.chat-color": {
    id: "appearance.chat-color",
    title: "Chat accent color",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.chat-color"],
    description: "Customize chat accent color.",
    keywords: ["chat", "color", "accent"],
  },
  "appearance.bubble-style": {
    id: "appearance.bubble-style",
    title: "Bubble style",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.bubble-style"],
    description: "Adjust message bubble styling.",
    keywords: ["bubble", "style", "messages"],
  },
  "appearance.chat-background": {
    id: "appearance.chat-background",
    title: "Chat background",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.chat-background"],
    description: "Configure the chat background surface.",
    keywords: ["chat", "background", "wallpaper"],
  },
  "appearance.chat-backdrop": {
    id: "appearance.chat-backdrop",
    title: "Chat backdrop",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.chat-backdrop"],
    description: "Configure the ambient chat backdrop theme.",
    keywords: ["chat", "backdrop", "ambient", "background"],
  },
  "appearance.logo-color": {
    id: "appearance.logo-color",
    title: "Logo color",
    route: OPENBOT_SETTING_LINK_ROUTES["appearance.logo-color"],
    description: "Customize the app logo tint.",
    keywords: ["logo", "color", "icon"],
  },
  "proactivity.enabled": {
    id: "proactivity.enabled",
    title: "Proactive follow-ups & assistance",
    route: OPENBOT_SETTING_LINK_ROUTES["proactivity.enabled"],
    description: "Enable or disable proactive follow-ups and assistance checks.",
    keywords: ["proactivity", "proactive", "follow-ups", "assistance"],
  },
  "notifications.desktop": {
    id: "notifications.desktop",
    title: "Desktop notifications",
    route: OPENBOT_SETTING_LINK_ROUTES["notifications.desktop"],
    description: "Enable or disable OS desktop notifications.",
    keywords: ["notifications", "desktop", "alerts"],
  },
  "notifications.preview": {
    id: "notifications.preview",
    title: "Notification previews",
    route: OPENBOT_SETTING_LINK_ROUTES["notifications.preview"],
    description: "Show or hide message previews inside notifications.",
    keywords: ["notifications", "preview"],
  },
  "notifications.task-sound": {
    id: "notifications.task-sound",
    title: "Task completion sound",
    route: OPENBOT_SETTING_LINK_ROUTES["notifications.task-sound"],
    description: "Configure sound alerts when tasks complete.",
    keywords: ["notifications", "task", "sound"],
  },
  "notifications.action-sounds": {
    id: "notifications.action-sounds",
    title: "Action sounds",
    route: OPENBOT_SETTING_LINK_ROUTES["notifications.action-sounds"],
    description: "Configure interface sound effects for actions.",
    keywords: ["notifications", "action", "sounds"],
  },
  "voice.dictation": {
    id: "voice.dictation",
    title: "Voice dictation",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.dictation"],
    description: "Enable or configure speech-to-text dictation.",
    keywords: ["voice", "dictation", "stt", "microphone"],
  },
  "voice.dictation-language": {
    id: "voice.dictation-language",
    title: "Dictation language",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.dictation-language"],
    description: "Choose the transcription language for voice dictation.",
    keywords: ["voice", "dictation", "language"],
  },
  "voice.read-replies": {
    id: "voice.read-replies",
    title: "Read replies aloud",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.read-replies"],
    description: "Automatically read agent replies aloud with TTS.",
    keywords: ["voice", "read", "replies", "tts", "aloud"],
  },
  "voice.speech-voice": {
    id: "voice.speech-voice",
    title: "Speech voice",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.speech-voice"],
    description: "Select the text-to-speech voice.",
    keywords: ["voice", "speech", "tts"],
  },
  "voice.speech-speed": {
    id: "voice.speech-speed",
    title: "Speech speed",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.speech-speed"],
    description: "Adjust text-to-speech playback speed.",
    keywords: ["voice", "speech", "speed", "rate"],
  },
  "voice.talk-key": {
    id: "voice.talk-key",
    title: "Push-to-talk key",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.talk-key"],
    description: "Bind the push-to-talk shortcut key.",
    keywords: ["voice", "talk", "key", "push to talk"],
  },
  "voice.codex-live": {
    id: "voice.codex-live",
    title: "Live voice mode",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.codex-live"],
    description: "Configure realtime bidirectional voice sessions.",
    keywords: ["voice", "codex", "live", "realtime"],
  },
  "voice.server": {
    id: "voice.server",
    title: "Voice server",
    route: OPENBOT_SETTING_LINK_ROUTES["voice.server"],
    description: "Configure the speech transcription/TTS backend.",
    keywords: ["voice", "server", "whisper"],
  },
  "phones.devices": {
    id: "phones.devices",
    title: "Phones & paired devices",
    route: OPENBOT_SETTING_LINK_ROUTES["phones.devices"],
    description: "Pair and manage mobile phones and connected devices.",
    keywords: ["phones", "devices", "mobile", "ios", "android"],
  },
  "app.launch-at-login": {
    id: "app.launch-at-login",
    title: "Launch at login",
    route: OPENBOT_SETTING_LINK_ROUTES["app.launch-at-login"],
    description: "Automatically start the desktop app at login.",
    keywords: ["app", "launch", "login", "startup"],
  },
  "app.restore-workspace": {
    id: "app.restore-workspace",
    title: "Restore workspace",
    route: OPENBOT_SETTING_LINK_ROUTES["app.restore-workspace"],
    description: "Restore previously open tabs and workspace on startup.",
    keywords: ["app", "restore", "workspace"],
  },
  "app.fast-server-connection": {
    id: "app.fast-server-connection",
    title: "Fast server connection",
    route: OPENBOT_SETTING_LINK_ROUTES["app.fast-server-connection"],
    description: "Configure direct/fast server connection preferences.",
    keywords: ["app", "fast", "server", "connection"],
  },
  "app.keep-awake": {
    id: "app.keep-awake",
    title: "Keep awake",
    route: OPENBOT_SETTING_LINK_ROUTES["app.keep-awake"],
    description: "Prevent the host computer from sleeping while agents run.",
    keywords: ["app", "keep", "awake", "sleep"],
  },
  "app.keep-awake-on-battery": {
    id: "app.keep-awake-on-battery",
    title: "Keep awake on battery",
    route: OPENBOT_SETTING_LINK_ROUTES["app.keep-awake-on-battery"],
    description: "Allow keep-awake while running on battery power.",
    keywords: ["app", "keep", "awake", "battery"],
  },
  "island.show": {
    id: "island.show",
    title: "Floating island",
    route: OPENBOT_SETTING_LINK_ROUTES["island.show"],
    description: "Show or hide the floating status island.",
    keywords: ["island", "floating", "overlay"],
  },
  "dock.show": {
    id: "dock.show",
    title: "Agent dock",
    route: OPENBOT_SETTING_LINK_ROUTES["dock.show"],
    description: "Show or hide the desktop agent dock.",
    keywords: ["dock", "show"],
  },
  "dock.agents": {
    id: "dock.agents",
    title: "Docked agents",
    route: OPENBOT_SETTING_LINK_ROUTES["dock.agents"],
    description: "Choose which agents appear in the desktop dock.",
    keywords: ["dock", "agents"],
  },
  "computer-use.permissions": {
    id: "computer-use.permissions",
    title: "Computer Use permissions",
    route: OPENBOT_SETTING_LINK_ROUTES["computer-use.permissions"],
    description: "Configure OS screen capture, accessibility, and Computer Use permissions.",
    keywords: ["computer-use", "permissions", "accessibility", "screen"],
  },
  "updates.track": {
    id: "updates.track",
    title: "Update release channel",
    route: OPENBOT_SETTING_LINK_ROUTES["updates.track"],
    description: "Choose stable or nightly update track.",
    keywords: ["updates", "track", "channel", "nightly"],
  },
  "updates.auto-install": {
    id: "updates.auto-install",
    title: "Auto-install updates",
    route: OPENBOT_SETTING_LINK_ROUTES["updates.auto-install"],
    description: "Automatically download and install application updates.",
    keywords: ["updates", "auto", "install"],
  },
  "credits.explainer": {
    id: "credits.explainer",
    title: "Credits & usage",
    route: OPENBOT_SETTING_LINK_ROUTES["credits.explainer"],
    description: "Review provider usage limits and credit details.",
    keywords: ["credits", "usage", "billing", "quota"],
  },
  "agent.model": {
    id: "agent.model",
    title: "Agent model",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.model"],
    description: "Configure the primary AI model for an agent.",
    keywords: ["agent", "model", "provider"],
  },
  "agent.backup-models": {
    id: "agent.backup-models",
    title: "Agent backup models",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.backup-models"],
    description: "Configure fallback models when the primary model is rate-limited.",
    keywords: ["agent", "backup", "models", "fallback"],
  },
  "agent.chat-color": {
    id: "agent.chat-color",
    title: "Agent chat color",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.chat-color"],
    description: "Set an agent's avatar and chat color.",
    keywords: ["agent", "chat", "color"],
  },
  "agent.instructions": {
    id: "agent.instructions",
    title: "Agent instructions",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.instructions"],
    description: "Edit the agent's custom persona and instructions.",
    keywords: ["agent", "instructions", "prompt", "persona"],
  },
  "agent.memories": {
    id: "agent.memories",
    title: "Agent memories",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.memories"],
    description: "Inspect and manage saved agent memories.",
    keywords: ["agent", "memories", "memory"],
  },
  "agent.skills": {
    id: "agent.skills",
    title: "Agent skills",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.skills"],
    description: "Manage skills installed for an agent.",
    keywords: ["agent", "skills"],
  },
  "agent.routines": {
    id: "agent.routines",
    title: "Agent routines",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.routines"],
    description: "Manage scheduled routines and triggers for an agent.",
    keywords: ["agent", "routines", "schedule", "cron"],
  },
  "agent.notification-level": {
    id: "agent.notification-level",
    title: "Agent notification level",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.notification-level"],
    description: "Configure notification verbosity for an agent.",
    keywords: ["agent", "notification", "level"],
  },
  "agent.access": {
    id: "agent.access",
    title: "Agent access & RBAC",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.access"],
    description: "Configure member and role access to an agent.",
    keywords: ["agent", "access", "rbac", "permissions"],
  },
  "agent.computer-use": {
    id: "agent.computer-use",
    title: "Agent Computer Use",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.computer-use"],
    description: "Allow or block Computer Use for a specific agent.",
    keywords: ["agent", "computer-use", "desktop"],
  },
  "agent.local-scripts": {
    id: "agent.local-scripts",
    title: "Agent local scripts",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.local-scripts"],
    description: "Configure local script execution permissions for an agent.",
    keywords: ["agent", "local", "scripts", "shell"],
  },
  "agent.folders": {
    id: "agent.folders",
    title: "Agent workspace folders",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.folders"],
    description: "Manage workspace folders accessible to an agent.",
    keywords: ["agent", "folders", "workspace"],
  },
  "agent.busy-message": {
    id: "agent.busy-message",
    title: "Agent busy message",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.busy-message"],
    description: "Customize the status message shown when the agent is busy.",
    keywords: ["agent", "busy", "message", "status"],
  },
  "agent.browser-profile": {
    id: "agent.browser-profile",
    title: "Agent browser profile",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.browser-profile"],
    description: "Assign a persistent browser profile to an agent.",
    keywords: ["agent", "browser", "profile"],
  },
  "agent.new-chat": {
    id: "agent.new-chat",
    title: "Agent new chat",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.new-chat"],
    description: "Configure new-chat behavior for an agent.",
    keywords: ["agent", "new", "chat"],
  },
  "agent.starts-new-chats": {
    id: "agent.starts-new-chats",
    title: "Agent starts new chats",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.starts-new-chats"],
    description: "Control whether an agent can initiate new chats automatically.",
    keywords: ["agent", "starts", "new", "chats"],
  },
  "agent.plan-card": {
    id: "agent.plan-card",
    title: "Agent plan card",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.plan-card"],
    description: "Show or hide interactive plan cards for an agent.",
    keywords: ["agent", "plan", "card"],
  },
  "agent.builtin-memory": {
    id: "agent.builtin-memory",
    title: "Agent built-in memory",
    route: OPENBOT_SETTING_LINK_ROUTES["agent.builtin-memory"],
    description: "Toggle built-in memory vs Hindsight/Mem0 or off for an agent.",
    keywords: ["agent", "builtin", "memory", "hindsight", "mem0"],
  },
};

export function resolveSettingLinkCard(
  settingId: OpenBotSettingLinkId,
): OpenBotSettingLinkChatCard {
  const entry = CANONICAL_SETTING_LINKS[settingId];
  return {
    itemType: openbotSettingLinkItemType(settingId),
    settingId,
    scope: OPENBOT_SETTING_LINK_SCOPES[settingId],
    title: entry.title,
    route: entry.route,
    description: entry.description,
  };
}

function findBestCanonicalSettingLink(query: string): OpenBotSettingLinkId | null {
  const trimmed = query.trim();
  if (isOpenBotSettingLinkId(trimmed)) return trimmed;
  const normalized = trimmed.toLowerCase();
  if (isOpenBotSettingLinkId(normalized)) return normalized;
  const tokens = normalized
    .split(/[\s._/-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  let bestId: OpenBotSettingLinkId | null = null;
  let bestScore = 0;
  for (const entry of Object.values(CANONICAL_SETTING_LINKS)) {
    let score = 0;
    const idLower = entry.id.toLowerCase();
    const titleLower = entry.title.toLowerCase();
    if (titleLower === normalized) score += 100;
    else if (titleLower.includes(normalized) || idLower.includes(normalized)) score += 45;
    let matched = 0;
    for (const token of tokens) {
      if (
        idLower.includes(token) ||
        titleLower.includes(token) ||
        entry.keywords.some((kw) => kw.includes(token))
      ) {
        matched += 1;
        score += 20;
      }
    }
    if (matched === tokens.length && tokens.length >= 2) score += 30;
    if (score > bestScore) {
      bestScore = score;
      bestId = entry.id;
    }
  }
  return bestScore >= 40 ? bestId : null;
}

export function searchSettingsCatalog(
  query: string,
  limit = 8,
): ReadonlyArray<{
  readonly id: string;
  readonly title: string;
  readonly route: string;
  readonly description: string;
}> {
  const normalized = query.trim().toLowerCase();
  const tokens = normalized
    .split(/[\s/_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (tokens.length === 0 || normalized === "all" || normalized === "settings") {
    return SETTINGS_CATALOG.slice(0, limit).map(({ id, title, route, description }) => ({
      id,
      title,
      route,
      description,
    }));
  }

  const scored: Array<{ readonly entry: SettingCatalogEntry; readonly score: number }> = [];
  for (const entry of SETTINGS_CATALOG) {
    const idLower = entry.id.toLowerCase();
    const titleLower = entry.title.toLowerCase();
    const routeLower = entry.route.toLowerCase();
    const descLower = entry.description.toLowerCase();
    const keywordsLower = entry.keywords.map((k) => k.toLowerCase());

    let score = 0;
    if (
      idLower === normalized ||
      titleLower === normalized ||
      routeLower === normalized ||
      routeLower === `/settings/${normalized}`
    ) {
      score += 100;
    } else if (
      idLower.includes(normalized) ||
      titleLower.includes(normalized) ||
      routeLower.includes(normalized)
    ) {
      score += 50;
    }

    for (const kw of keywordsLower) {
      if (kw === normalized) score += 60;
      else if (kw.includes(normalized)) score += 20;
    }

    let matchedTokens = 0;
    for (const token of tokens) {
      let tokenScore = 0;
      if (idLower === token || titleLower === token) tokenScore = Math.max(tokenScore, 40);
      else if (idLower.includes(token) || titleLower.includes(token))
        tokenScore = Math.max(tokenScore, 24);
      if (routeLower.includes(token)) tokenScore = Math.max(tokenScore, 20);
      for (const kw of keywordsLower) {
        if (kw === token) tokenScore = Math.max(tokenScore, 30);
        else if (kw.startsWith(token)) tokenScore = Math.max(tokenScore, 18);
        else if (kw.includes(token)) tokenScore = Math.max(tokenScore, 12);
      }
      if (descLower.includes(token)) tokenScore = Math.max(tokenScore, 8);
      if (tokenScore > 0) {
        matchedTokens += 1;
        score += tokenScore;
      }
    }

    if (matchedTokens === tokens.length && tokens.length > 1) {
      score += 20;
    }

    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
  return scored.slice(0, limit).map(({ entry: { id, title, route, description } }) => ({
    id,
    title,
    route,
    description,
  }));
}

const checkCommandWithEffect = Effect.fn("OpenBotExtraTools.checkCommand")(function* (
  command: string,
) {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { found: false as const, error: "Command is empty." };
  }
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
    return {
      found: false as const,
      error: "FileSystem service is unavailable to check command executability.",
    };
  }
  const fs = fsOpt.value;
  const pathApi = pathOpt.value;

  const isExecutableFile = (filePath: string) =>
    fs.stat(filePath).pipe(
      Effect.flatMap((info) =>
        info.type === "File"
          ? fs.access(filePath, { readable: true }).pipe(Effect.as(true))
          : Effect.succeed(false),
      ),
      Effect.orElseSucceed(() => false),
    );

  if (trimmed.includes("/") || trimmed.includes("\\")) {
    const resolved = pathApi.resolve(trimmed);
    const ok = yield* isExecutableFile(resolved);
    return ok ? { found: true as const, resolvedPath: resolved } : { found: false as const };
  }

  const provider = Option.getOrElse(
    yield* Effect.serviceOption(ConfigProvider.ConfigProvider),
    () => ConfigProvider.fromEnv(),
  );
  const pathEnv = yield* Config.withDefault(Config.String("PATH"), "")
    .parse(provider)
    .pipe(Effect.orElseSucceed(() => ""));
  const delimiter = pathApi.sep === "\\" ? ";" : ":";
  const dirs = pathEnv.split(delimiter).filter((dir) => dir.length > 0);
  for (const dir of dirs) {
    const candidate = pathApi.join(dir, trimmed);
    if (yield* isExecutableFile(candidate)) {
      return { found: true as const, resolvedPath: candidate };
    }
  }
  return { found: false as const };
});

const ReadVideoTool = Tool.make("openbot_read_video", {
  description:
    "Read public video metadata (title, author, duration, description, thumbnail) and YouTube captions/transcript when available. Accepts public https:// YouTube, Vimeo, TikTok, X, or Instagram URLs.",
  parameters: Schema.Struct({
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)).annotate({
      description: "Public https:// video URL (YouTube, Vimeo, TikTok, X, or Instagram).",
    }),
  }),
  success: Schema.Struct({
    url: Schema.String,
    provider: Schema.Literals(["youtube", "vimeo", "tiktok", "x", "instagram"]),
    title: Schema.NullOr(Schema.String),
    author: Schema.NullOr(Schema.String),
    duration: Schema.optional(Schema.Number),
    transcript: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    thumbnailUrl: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Read video metadata and transcript")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WebSearchTool = Tool.make("openbot_web_search", {
  description:
    "Lightweight provider-independent web search using DuckDuckGo. Returns structured `{ title, url, snippet }` results.",
  parameters: Schema.Struct({
    query: TrimmedNonEmptyString.check(Schema.isMaxLength(500)).annotate({
      description: "Search query text.",
    }),
    maxResults: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })).annotate({
        description: "Maximum number of results to return (1–10). Default 5.",
      }),
    ),
  }),
  success: Schema.Struct({
    query: Schema.String,
    source: Schema.Literals(["duckduckgo-html", "duckduckgo-instant"]),
    results: Schema.Array(
      Schema.Struct({
        title: Schema.String,
        url: Schema.String,
        snippet: Schema.String,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Search the web")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ShowSettingTool = Tool.make("openbot_show_setting", {
  description:
    "Show a canonical OpenBot setting card (`settingId`, one of the 60 SettingLinkIds emitting a `setting-link:<id>` card) or search Buding-Code / Bud Code settings routes by `query` and return matching deep links (`id`, `title`, `route`, `description`).",
  parameters: Schema.Struct({
    settingId: Schema.optional(OpenBotSettingLinkIdSchema).annotate({
      description:
        "Canonical OpenBot SettingLinkId (e.g. 'appearance.chat-backdrop', 'proactivity.enabled', 'agent.builtin-memory').",
    }),
    query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).annotate({
      description: "Setting name, topic, or keyword (e.g. 'theme', 'voice', 'mcp', 'slack').",
    }),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })).annotate({
        description: "Maximum number of matching routes to return (1–20). Default 8.",
      }),
    ),
  }),
  success: Schema.Struct({
    query: Schema.String,
    settingId: Schema.optional(OpenBotSettingLinkIdSchema),
    card: Schema.optional(OpenBotSettingLinkChatCard),
    cardPosted: Schema.optional(Schema.Boolean),
    matches: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        route: Schema.String,
        description: Schema.String,
        settingId: Schema.optional(OpenBotSettingLinkIdSchema),
        itemType: Schema.optional(Schema.String),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Find settings page")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const TestMcpServerTool = Tool.make("openbot_test_mcp_server", {
  description:
    "Probe an MCP server's health and reachability by configured `serverId`, HTTP/SSE `url` (JSON-RPC initialize / OPTIONS check), or stdio `command` (executable lookup). Returns `{ ok, status, message, needsAuth? }`.",
  parameters: Schema.Struct({
    serverId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    url: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
    command: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 15_000 })),
    ),
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    status: Schema.Literals([
      "reachable",
      "needs_auth",
      "http_error",
      "unreachable",
      "executable_found",
      "executable_not_found",
      "not_found",
      "unavailable",
    ]),
    message: Schema.String,
    needsAuth: Schema.optional(Schema.Boolean),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Test MCP server connectivity")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AcknowledgeRequestTool = Tool.make("openbot_acknowledge_request", {
  description:
    "Before a long task, show the user a short acknowledgement and your plan in an interactive card and wait for confirmation (start, alternative, cancel, or text reply).",
  parameters: Schema.Struct({
    summary: TrimmedNonEmptyString.check(Schema.isMaxLength(1000)),
    steps: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(500))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
    ),
    estimatedMinutes: Schema.optional(
      Schema.Number.check(
        Schema.isFinite(),
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(10_080),
      ),
    ),
    startLabel: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    cancelLabel: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    alternativeLabel: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["answered", "skipped", "expired"]),
    requestId: Schema.String,
    actionId: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String),
    summary: Schema.String,
    steps: Schema.Array(Schema.String),
    estimatedMinutes: Schema.optional(Schema.Number),
    formatted: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Acknowledge plan")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AskUiFieldKindInput = Schema.Literals([
  "text",
  "select",
  "password",
  "textarea",
  "date",
  "segmented",
  "choice",
  "quick_replies",
]);

const AskUiFieldInput = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  kind: Schema.optional(AskUiFieldKindInput),
  options: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
    ),
  ),
  required: Schema.optional(Schema.Boolean),
  secret: Schema.optional(Schema.Boolean),
  multiple: Schema.optional(Schema.Boolean),
  placeholder: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});

const AskUiActionInput = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  style: Schema.optional(Schema.Literals(["primary", "secondary", "ghost", "danger"])),
  confirm: Schema.optional(Schema.Boolean),
});

const AskUiTool = Tool.make("openbot_ask_ui", {
  description:
    "Show an interactive confirmation or choice card and wait until the user responds (approve, cancel, fill fields, or reply in text).",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
    fields: Schema.optional(Schema.Array(AskUiFieldInput).check(Schema.isMaxLength(12))),
    actions: Schema.optional(
      Schema.Array(AskUiActionInput).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
    ),
    danger: Schema.optional(Schema.Boolean),
    preview: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
    confirmHold: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 400, maximum: 3_000 })),
    ),
    allowText: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    kind: Schema.Literal("ask_ui"),
    status: Schema.Literals(["answered", "skipped", "expired"]),
    requestId: Schema.String,
    actionId: Schema.optional(Schema.String),
    values: Schema.optional(Schema.Record(Schema.String, OpenBotAskUiValue)),
    text: Schema.optional(Schema.String),
    title: Schema.String,
    message: Schema.String,
    danger: Schema.Boolean,
    fields: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        kind: AskUiFieldKindInput,
        options: Schema.optional(Schema.Array(Schema.String)),
        required: Schema.Boolean,
        secret: Schema.optional(Schema.Boolean),
        multiple: Schema.optional(Schema.Boolean),
        placeholder: Schema.optional(Schema.String),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Ask user with structured prompt")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const StartTaskTool = Tool.make("openbot_start_task", {
  description:
    "Start an independent background task thread for this bot with a title and initial brief.",
  parameters: Schema.Struct({
    title: Schema.NonEmptyString.check(Schema.isMaxLength(240)),
    brief: Schema.NonEmptyString.check(Schema.isMaxLength(50_000)),
  }),
  success: Schema.Struct({
    taskId: Schema.String,
    threadId: Schema.String,
    state: Schema.String,
    title: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Start agent task thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessageTaskTool = Tool.make("openbot_message_task", {
  description: "Send a follow-up message to an existing agent task thread.",
  parameters: Schema.Struct({
    taskId: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
    text: Schema.NonEmptyString.check(Schema.isMaxLength(50_000)),
  }),
  success: Schema.Struct({
    taskId: Schema.String,
    threadId: Schema.String,
    state: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Message agent task thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CloseTaskTool = Tool.make("openbot_close_task", {
  description: "Close an agent task thread when the work is finished.",
  parameters: Schema.Struct({
    taskId: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  }),
  success: Schema.Struct({
    taskId: Schema.String,
    state: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Close agent task thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GitHubProxyTool = Tool.make("openbot_github_proxy", {
  description:
    "Call the repo-scoped GitHub MCP proxy (supports list_issues, get_issue, create_issue, list_pulls, get_pull, get_file_contents, search_code, openbot_read_result_page, github_page, and upstream GitHub Copilot MCP tools).",
  parameters: Schema.Struct({
    tool: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  success: Schema.Struct({
    tool: Schema.String,
    result: Schema.Unknown,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Call scoped GitHub proxy")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadAgentTool = Tool.make("openbot_read_agent", {
  description:
    "Read a bot's full profile, workspace path, model configuration, and live queue status.",
  parameters: Schema.Struct({
    agentId: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  }),
  success: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    title: Schema.String,
    workspacePath: Schema.String,
    runtimeMode: Schema.String,
    status: Schema.Literals(["idle", "busy"]),
    queuedMessages: Schema.Int,
    waitingFor: Schema.Int,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Read bot profile")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListModelsTool = Tool.make("openbot_list_models", {
  description:
    "List available text providers, model IDs, names, and supported reasoning efforts on this host.",
  parameters: Schema.Struct({
    provider: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  }),
  success: Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        provider: Schema.String,
        id: Schema.String,
        name: Schema.String,
        efforts: Schema.Array(Schema.String),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "List available host models")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const StartNewChatTool = Tool.make("openbot_start_new_chat", {
  description: "Reset your own main direct chat context so the next turn starts fresh.",
  parameters: Schema.Struct({
    agentId: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(200))),
    title: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(240))),
    message: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(50_000))),
  }),
  success: Schema.Struct({
    status: Schema.Literal("requested"),
    agentId: Schema.String,
    threadId: Schema.String,
    note: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Reset bot main chat")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const AskUserTool = Tool.make("ask_user", {
  description:
    "Ask the user 1-3 structured questions (with optional choices or secret input) and wait for their reply.",
  parameters: Schema.Struct({
    questions: Schema.Array(
      Schema.Struct({
        id: Schema.optional(TrimmedNonEmptyString),
        header: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
        question: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
        detail: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
        isSecret: Schema.optional(Schema.Boolean),
        multiSelect: Schema.optional(Schema.Boolean),
        options: Schema.optional(
          Schema.Array(
            Schema.Struct({
              label: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
              description: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
            }),
          ),
        ),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Ask user structured questions")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AttachFilesToResponseTool = Tool.make("attach_files_to_response", {
  description:
    "Attach workspace files to your reply and optionally file them into a virtual Library folder.",
  parameters: Schema.Struct({
    paths: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
    ),
    folder: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Attach files to reply")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UpdateAgentsTool = Tool.make("update_agents", {
  description:
    "Batch-update settings (model, workspace restriction, computerUse off, notifications) across multiple bots.",
  parameters: Schema.Struct({
    agentIds: Schema.Array(TrimmedNonEmptyString).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
    model: Schema.optional(TrimmedNonEmptyString),
    access: Schema.optional(Schema.Literals(["workspace", "full"])),
    computerUse: Schema.optional(Schema.Boolean),
    notifications: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Batch update bots")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const ListMediaModelsTool = Tool.make("list_media_models", {
  description: "List available image and video generation models configured on this host.",
  parameters: Schema.Struct({
    kind: Schema.optional(Schema.Literals(["image", "video"])),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "List media models")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GenerateImageTool = Tool.make("generate_image", {
  description: "Generate an image with a configured media model and return its saved attachment.",
  parameters: Schema.Struct({
    prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
    model: Schema.optional(TrimmedNonEmptyString),
    aspect: Schema.optional(TrimmedNonEmptyString),
    resolution: Schema.optional(TrimmedNonEmptyString),
    images: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Generate image")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GenerateVideoTool = Tool.make("generate_video", {
  description: "Generate a video with a configured media model and return its saved attachment.",
  parameters: Schema.Struct({
    prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
    model: Schema.optional(TrimmedNonEmptyString),
    aspect: Schema.optional(TrimmedNonEmptyString),
    resolution: Schema.optional(TrimmedNonEmptyString),
    duration: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
    audio: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Generate video")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListCaptureSourcesTool = Tool.make("list_capture_sources", {
  description: "Enumerate available displays and visible desktop windows for screen capture.",
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "List screen capture sources")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SetBackdropTool = Tool.make("set_backdrop", {
  description:
    "Set a custom HTML chat backdrop in your own main direct chat (refused in channels and tasks).",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
    html: TrimmedNonEmptyString.check(Schema.isMaxLength(200_000)),
    bubbles: Schema.optional(
      Schema.Struct({
        yours: Schema.optional(TrimmedNonEmptyString),
        agents: Schema.optional(TrimmedNonEmptyString),
      }),
    ),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Set chat backdrop")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const SuggestMarketplaceAppTool = Tool.make("suggest_marketplace_app", {
  description:
    "Check whether an integration/app (GitHub, Vault manager, messaging, MCP plugin) is connected and suggest setup if missing.",
  parameters: Schema.Struct({
    app: TrimmedNonEmptyString.check(Schema.isMaxLength(63)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Suggest marketplace app")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RequestLinkPaymentTool = Tool.make("request_link_payment", {
  description:
    "Pay with the user's Link account (link.com). The user approves this one payment in Link; the call waits up to 5 minutes. On approval it returns a cardId of a one-time card for fill_card. Call it once per purchase, with the final total.",
  parameters: Schema.Struct({
    amount: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000_000 })).annotate({
      description: "The total in the smallest currency unit, such as cents.",
    }),
    currency: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Za-z]{3}$/u)).annotate({
        description: "ISO 4217 code. Default: the currency of the Link card (USD).",
      }),
    ),
    merchantName: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    merchantUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    context: TrimmedNonEmptyString.check(
      Schema.isMinLength(100),
      Schema.isMaxLength(2000),
    ).annotate({
      description: "What you buy, the quantity, and why. The user reads it in Link.",
    }),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Request Link payment")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RequestNearPaymentTool = Tool.make("request_near_payment", {
  description:
    "Request a NEAR wallet payment (auto-approves within domain rules or prompts the owner for approval).",
  parameters: Schema.Struct({
    requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    assetId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    amount: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    recipient: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    memo: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
    merchantDomain: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Request NEAR payment")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendGmailDraftTool = Tool.make("openbot_send_gmail_draft", {
  description: "Send a saved email draft through the configured email account.",
  parameters: Schema.Struct({
    accountId: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
    folderPath: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
    uid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    to: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
    cc: Schema.optional(Schema.Array(Schema.NonEmptyString)),
    bcc: Schema.optional(Schema.Array(Schema.NonEmptyString)),
    subject: Schema.String.check(Schema.isMaxLength(1000)),
    text: Schema.String.check(Schema.isMaxLength(200_000)),
  }),
  success: Schema.Struct({
    sent: Schema.Boolean,
    cancelled: Schema.optional(Schema.Boolean),
    accountId: Schema.String,
    uid: Schema.Int,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Send saved email draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OPENBOT_EXTRA_TOOLS = [
  ReadVideoTool,
  WebSearchTool,
  ShowSettingTool,
  TestMcpServerTool,
  AcknowledgeRequestTool,
  AskUiTool,
  StartTaskTool,
  MessageTaskTool,
  CloseTaskTool,
  GitHubProxyTool,
  ReadAgentTool,
  ListModelsTool,
  StartNewChatTool,
  SendGmailDraftTool,
  AskUserTool,
  AttachFilesToResponseTool,
  UpdateAgentsTool,
  ListMediaModelsTool,
  GenerateImageTool,
  GenerateVideoTool,
  ListCaptureSourcesTool,
  SetBackdropTool,
  SuggestMarketplaceAppTool,
  RequestLinkPaymentTool,
  RequestNearPaymentTool,
] as const;

export const OpenBotExtraToolkit = Toolkit.make(...OPENBOT_EXTRA_TOOLS);

const probeHttpMcpServer = Effect.fn("OpenBotExtraTools.probeHttpMcpServer")(function* (
  customFetch: ExtraFetch | undefined,
  rawUrl: string,
  timeoutMs: number,
  extraHeaders?: Readonly<Record<string, string>>,
) {
  const parsed = parseUrlSafe(rawUrl);
  if (parsed === null) {
    return { ok: false, status: "unreachable" as const, message: "Invalid MCP server URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      status: "unreachable" as const,
      message: "MCP server URL must use http:// or https://.",
    };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return {
      ok: false,
      status: "unreachable" as const,
      message: "MCP server URL must not contain embedded credentials.",
    };
  }

  const secretHeaderValues: string[] = [];
  const authHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(extraHeaders ?? {})) {
    if (!value) continue;
    authHeaders[key] = value;
    if (/authorization|token|secret|key|cookie/iu.test(key) && value.length >= 8) {
      registerSecretValue(value);
      secretHeaderValues.push(value);
    }
  }
  const sanitizeProbeMessage = (message: string): string => {
    let out = redactSecrets(message);
    for (const secret of secretHeaderValues) {
      if (out.includes(secret)) out = out.split(secret).join("[redacted]");
    }
    return out;
  };

  const postOutcome = yield* performHttpCall(customFetch, {
    url: parsed.toString(),
    method: "POST",
    headers: {
      ...authHeaders,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: MCP_INITIALIZE_PAYLOAD,
    timeoutMs,
    maxBytes: MAX_MCP_PROBE_BYTES,
  }).pipe(Effect.result);

  if (postOutcome._tag === "Failure") {
    return {
      ok: false,
      status: "unreachable" as const,
      message: sanitizeProbeMessage(`Could not reach MCP server: ${postOutcome.failure.message}`),
    };
  }

  const response = postOutcome.success;
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: "needs_auth" as const,
      needsAuth: true,
      message: `MCP server responded with HTTP ${response.status} (authentication required).`,
    };
  }

  if (response.ok) {
    const json = asRecord(parseJsonUnknown(response.body));
    const result = asRecord(json?.result);
    const serverInfo = asRecord(result?.serverInfo);
    const serverName = readStringField(serverInfo, "name");
    return {
      ok: true,
      status: "reachable" as const,
      message: sanitizeProbeMessage(
        serverName
          ? `MCP server "${serverName}" responded to initialize (HTTP ${response.status}).`
          : `MCP server responded to initialize (HTTP ${response.status}).`,
      ),
    };
  }

  if (response.status === 400 || response.status === 405 || response.status === 415) {
    const optOutcome = yield* performHttpCall(customFetch, {
      url: parsed.toString(),
      method: "OPTIONS",
      headers: authHeaders,
      timeoutMs,
      maxBytes: MAX_MCP_PROBE_BYTES,
    }).pipe(Effect.result);

    if (optOutcome._tag === "Failure") {
      return {
        ok: false,
        status: "unreachable" as const,
        message: sanitizeProbeMessage(`Could not reach MCP server: ${optOutcome.failure.message}`),
      };
    }
    const optionsResponse = optOutcome.success;
    if (optionsResponse.status === 401 || optionsResponse.status === 403) {
      return {
        ok: false,
        status: "needs_auth" as const,
        needsAuth: true,
        message: `MCP server responded with HTTP ${optionsResponse.status} (authentication required).`,
      };
    }
    if (optionsResponse.ok || optionsResponse.status === 204) {
      return {
        ok: true,
        status: "reachable" as const,
        message: `MCP server is reachable via OPTIONS (HTTP ${optionsResponse.status}).`,
      };
    }
    return {
      ok: false,
      status: "http_error" as const,
      message: `MCP server rejected probe with HTTP ${optionsResponse.status}.`,
    };
  }

  return {
    ok: false,
    status: "http_error" as const,
    message: `MCP server responded with HTTP ${response.status}.`,
  };
});

function createOpenBotExtraHandlers(deps?: OpenBotExtraDeps) {
  const customFetch = deps?.fetch;
  const customCheckCommand = deps?.checkCommand;
  const defaultTimeoutMs = deps?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  return {
    openbot_read_video: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const validated = validatePublicVideoUrl(input.url);
        if ("error" in validated) {
          return yield* invalid(validated.error);
        }

        const oembedUrl = oEmbedUrlForTarget(validated);
        let title: string | null = null;
        let author: string | null = null;
        let duration: number | undefined;
        let description: string | undefined;
        let thumbnailUrl: string | undefined;
        let transcript: string | undefined;
        let oembedOk = false;

        const oembedOutcome = yield* performHttpCall(customFetch, {
          url: oembedUrl,
          method: "GET",
          headers: { accept: "application/json" },
          timeoutMs: defaultTimeoutMs,
          maxBytes: MAX_OEMBED_BYTES,
        }).pipe(Effect.result);

        if (oembedOutcome._tag === "Success" && oembedOutcome.success.ok) {
          const parsed = asRecord(parseJsonUnknown(oembedOutcome.success.body));
          if (parsed) {
            oembedOk = true;
            title = readStringField(parsed, "title");
            author = readStringField(parsed, "author_name");
            duration = readNumberField(parsed, "duration");
            const rawDesc = readStringField(parsed, "description");
            if (rawDesc !== null) {
              description = truncateText(rawDesc, MAX_DESCRIPTION_CHARS);
            }
            const thumb = readStringField(parsed, "thumbnail_url");
            if (thumb !== null) thumbnailUrl = thumb;
          }
        }

        if (validated.provider === "youtube" && validated.videoId !== null) {
          let captionUrl: string | undefined;
          const watchUrl = `https://www.youtube.com/watch?v=${validated.videoId}&hl=en`;
          const pageOutcome = yield* performHttpCall(customFetch, {
            url: watchUrl,
            method: "GET",
            headers: {
              "accept-language": "en-US,en;q=0.9",
              "user-agent":
                "Mozilla/5.0 (compatible; BudingCodeVideoReader/1.0; +https://t3.codes)",
            },
            timeoutMs: defaultTimeoutMs,
            maxBytes: MAX_VIDEO_PAGE_BYTES,
          }).pipe(Effect.result);

          if (pageOutcome._tag === "Success" && pageOutcome.success.ok) {
            const meta = extractYouTubeWatchMetadata(pageOutcome.success.body);
            if (meta.duration !== undefined) duration = meta.duration;
            if (meta.description !== undefined) description = meta.description;
            captionUrl = meta.captionUrl;
          }

          const captionTargets: string[] = [];
          if (captionUrl !== undefined) {
            const safeCaption = isSafeYouTubeCaptionUrl(captionUrl);
            if (safeCaption !== null) {
              if (!safeCaption.searchParams.has("fmt")) {
                safeCaption.searchParams.set("fmt", "json3");
              }
              captionTargets.push(safeCaption.toString());
            }
          }
          captionTargets.push(
            `https://www.youtube.com/api/timedtext?v=${validated.videoId}&lang=en&fmt=json3`,
          );

          for (const candidateUrl of captionTargets) {
            const capOutcome = yield* performHttpCall(customFetch, {
              url: candidateUrl,
              method: "GET",
              timeoutMs: defaultTimeoutMs,
              maxBytes: MAX_TRANSCRIPT_BYTES,
            }).pipe(Effect.result);
            if (capOutcome._tag !== "Success" || !capOutcome.success.ok) continue;
            const parsedTranscript =
              parseYouTubeTranscriptJson3(capOutcome.success.body) ??
              parseYouTubeTranscriptXml(capOutcome.success.body);
            if (parsedTranscript !== undefined) {
              transcript = parsedTranscript;
              break;
            }
          }
        }

        if (!oembedOk && title === null && description === undefined && transcript === undefined) {
          return yield* failed(
            `Could not fetch metadata for this ${validated.provider} video URL.`,
          );
        }

        return {
          url: validated.url.toString(),
          provider: validated.provider,
          title,
          author,
          ...(duration !== undefined ? { duration } : {}),
          ...(transcript !== undefined ? { transcript } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(thumbnailUrl !== undefined ? { thumbnailUrl } : {}),
        };
      }),
    ),

    openbot_web_search: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const maxResults = input.maxResults ?? 5;
        const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(input.query)}`;

        const htmlOutcome = yield* performHttpCall(customFetch, {
          url: htmlUrl,
          method: "GET",
          headers: {
            accept: "text/html,application/xhtml+xml",
            "user-agent": "Mozilla/5.0 (compatible; BudingCodeSearch/1.0; +https://t3.codes)",
          },
          timeoutMs: defaultTimeoutMs,
          maxBytes: MAX_SEARCH_HTML_BYTES,
        }).pipe(Effect.result);

        if (htmlOutcome._tag === "Success" && htmlOutcome.success.ok) {
          const parsed = parseDuckDuckGoHtmlResults(htmlOutcome.success.body, maxResults);
          if (parsed.length > 0) {
            return {
              query: input.query,
              source: "duckduckgo-html" as const,
              results: parsed,
            };
          }
        }

        const instantUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(input.query)}&format=json&no_html=1&skip_disambig=1`;
        const instantResponse = yield* performHttpCall(customFetch, {
          url: instantUrl,
          method: "GET",
          headers: { accept: "application/json" },
          timeoutMs: defaultTimeoutMs,
          maxBytes: MAX_SEARCH_JSON_BYTES,
        }).pipe(Effect.mapError((cause) => failed(`Web search failed: ${stated(cause)}`)));

        if (!instantResponse.ok) {
          return yield* failed(
            `Web search endpoint responded with HTTP ${instantResponse.status}.`,
          );
        }

        return {
          query: input.query,
          source: "duckduckgo-instant" as const,
          results: parseDuckDuckGoInstantResults(instantResponse.body, maxResults),
        };
      }),
    ),

    openbot_show_setting: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const emitSettingCard = Effect.fn("OpenBotExtraTools.emitSettingCard")(function* (
          card: OpenBotSettingLinkChatCard,
        ) {
          const scopeOpt = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
          const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
          if (Option.isNone(scopeOpt) || Option.isNone(channelsOpt)) return false;
          const scope = scopeOpt.value;
          const channels = channelsOpt.value;
          const threadId = scope.thread?.threadId;
          if (!threadId) return false;
          const agentId = scope.openbotBotId ?? "code";
          const agentName = scope.openbotBotId
            ? (channels.bots?.get?.(scope.openbotBotId)?.name ?? agentId)
            : undefined;
          const cardJson = encodeUnknownJsonSync({
            kind: "setting-link",
            settingId: card.settingId,
            route: card.route,
            title: card.title,
            note: card.description,
            ...(scope.openbotBotId ? { agentId: scope.openbotBotId } : {}),
            ...(agentName ? { agentName } : {}),
          });
          const text = `${card.title}\n\n\`\`\`openbot-card\n${cardJson}\n\`\`\``;
          const linked = channels.links?.byT3Thread?.(threadId);
          const channelId = linked
            ? (channels.service?.store?.channelForThread?.(linked.openbotThreadId) ?? null)
            : null;
          if (channelId && channels.service?.store && channels.events) {
            const existingMessages = channels.service.store.messages(channelId);
            const turnId = scope.openbotRunId;
            const activeAssignment = channels.service.store
              .assignmentsInStates(channelId, ["starting", "running"])
              .find((assignment) => assignment.agentId === agentId);
            const taskId = activeAssignment?.taskId ?? linked?.openbotThreadId ?? threadId;
            const alreadyPosted = existingMessages.some(
              (msg) =>
                msg.message.itemType === card.itemType &&
                (turnId ? msg.message.turnId === turnId : msg.taskId === taskId),
            );
            if (alreadyPosted) return true;
            const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
            const idSuffix = Option.isSome(randomOpt)
              ? yield* randomOpt.value.uuidV4()
              : `${yield* Random.nextIntBetween(0x1000_0000, 0x7fff_ffff)}`;
            const id = `setting-link-${idSuffix}`;
            const createdAt = DateTime.formatIso(yield* DateTime.now);
            const actor = channels.service.agentActor?.(agentId) ?? {
              id: agentId,
              name: agentName ?? agentId,
            };
            const sysMessage: ChannelMessage = {
              id,
              channelId,
              taskId,
              author: { kind: "agent", id: actor.id, name: actor.name },
              sequence: 0,
              superseded: false,
              message: {
                id,
                text,
                author: "system",
                source: "system",
                createdAt,
                status: "completed",
                itemType: card.itemType,
                ...(turnId ? { turnId } : {}),
              },
            };
            const updated = channels.service.store.update(channels.service.store.get(channelId), {
              messages: [sysMessage],
            });
            yield* PubSub.publish(channels.events, {
              type: "changed",
              channelId,
              revision: updated.revision,
              messagesOnly: true,
            });
            return true;
          }
          const task = channels.agentTasks?.getByThreadId?.(threadId) ?? null;
          if (task && channels.agentTasks?.recordAssistantMessage) {
            channels.agentTasks.recordAssistantMessage(task.id, text);
            return true;
          }
          return false;
        });

        if (input.settingId !== undefined) {
          const card = resolveSettingLinkCard(input.settingId);
          const cardPosted = yield* emitSettingCard(card).pipe(Effect.orElseSucceed(() => false));
          const pageMatches = searchSettingsCatalog(input.query ?? card.title, input.limit ?? 8);
          return {
            query: input.query ?? input.settingId,
            settingId: input.settingId,
            card,
            cardPosted,
            matches: [
              {
                id: card.settingId,
                title: card.title,
                route: card.route,
                description: card.description,
                settingId: card.settingId,
                itemType: card.itemType,
              },
              ...pageMatches.filter((m) => m.route !== card.route),
            ].slice(0, input.limit ?? 8),
          };
        }
        const query = input.query ?? "settings";
        const canonicalId = findBestCanonicalSettingLink(query);
        const card = canonicalId ? resolveSettingLinkCard(canonicalId) : undefined;
        const matches = searchSettingsCatalog(query, input.limit ?? 8);
        if (canonicalId && isOpenBotSettingLinkId(query.trim()) && card) {
          const cardPosted = yield* emitSettingCard(card).pipe(Effect.orElseSucceed(() => false));
          return {
            query,
            settingId: canonicalId,
            card,
            cardPosted,
            matches: [
              {
                id: card.settingId,
                title: card.title,
                route: card.route,
                description: card.description,
                settingId: card.settingId,
                itemType: card.itemType,
              },
              ...matches,
            ].slice(0, input.limit ?? 8),
          };
        }
        return {
          query,
          ...(canonicalId ? { settingId: canonicalId } : {}),
          ...(card ? { card } : {}),
          matches,
        };
      }),
    ),

    openbot_test_mcp_server: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        if (
          input.serverId === undefined &&
          input.url === undefined &&
          input.command === undefined
        ) {
          return yield* invalid("Provide at least one of `serverId`, `url`, or `command`.");
        }

        const timeoutMs = input.timeoutMs ?? Math.min(defaultTimeoutMs, 5_000);
        let probeUrl = input.url;
        let probeCommand = input.command;
        let probeHeaders: Record<string, string> | undefined;

        if (probeUrl === undefined && probeCommand === undefined && input.serverId !== undefined) {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
          const callerId = scope.openbotBotId ?? "code";
          if (
            Option.isSome(channelsOpt) &&
            channelsOpt.value.mcpAccess?.canAgentUseServer &&
            !channelsOpt.value.mcpAccess.canAgentUseServer(input.serverId, callerId)
          ) {
            return yield* invalid(
              `Agent "${callerId}" is not authorized to access MCP server "${input.serverId}".`,
            );
          }
          const settingsOption = yield* Effect.serviceOption(ServerSettingsService);
          if (Option.isNone(settingsOption)) {
            return {
              ok: false,
              status: "unavailable" as const,
              message:
                "Server settings are unavailable to look up `serverId`; pass `url` or `command` directly.",
            };
          }
          const settings = yield* settingsOption.value.getSettings.pipe(
            Effect.mapError((cause) => failed(`Could not read server settings: ${stated(cause)}`)),
          );
          const server = settings.mcpServers[input.serverId];
          if (!server) {
            return {
              ok: false,
              status: "not_found" as const,
              message: `No configured MCP server with id "${input.serverId}".`,
            };
          }
          if (server.transport.type === "stdio") {
            probeCommand = server.transport.command;
          } else {
            probeUrl = server.transport.url;
            probeHeaders = { ...mcpServerVariableRecord(server.transport.headers) };
            const oauthOpt = yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth);
            if (Option.isSome(oauthOpt)) {
              const token = yield* oauthOpt.value
                .accessToken({
                  name: input.serverId,
                  transport: server.transport,
                })
                .pipe(Effect.orElseSucceed(() => undefined));
              if (token) {
                probeHeaders.Authorization = `Bearer ${token}`;
              }
            }
          }
        }

        if (probeUrl !== undefined) {
          return yield* probeHttpMcpServer(customFetch, probeUrl, timeoutMs, probeHeaders);
        }

        const command = probeCommand!;
        const check =
          customCheckCommand !== undefined
            ? yield* Effect.promise(() => customCheckCommand(command))
            : yield* checkCommandWithEffect(command);

        if (check.found) {
          return {
            ok: true,
            status: "executable_found" as const,
            message: check.resolvedPath
              ? `Found executable "${command}" at ${check.resolvedPath}.`
              : `Found executable "${command}".`,
          };
        }
        return {
          ok: false,
          status: "executable_not_found" as const,
          message:
            check.error ?? `Executable "${command}" was not found or is not executable in PATH.`,
        };
      }),
    ),

    openbot_acknowledge_request: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        const askUi = deps?.askUi ?? (Option.isSome(channelsOpt) ? channelsOpt.value.askUi : null);
        if (!askUi) {
          return yield* invalid(
            "Interactive confirmation cards are unavailable on this server; confirm directly with the user in chat.",
          );
        }
        const numbered = input.steps.map((step, idx) => `${idx + 1}. ${step}`).join("\n");
        const etaLine =
          input.estimatedMinutes !== undefined
            ? `\n\n_Estimated time: ~${input.estimatedMinutes} min_`
            : "";
        const formatted = `**Plan:** ${input.summary}\n\n${numbered}${etaLine}`;
        const agentId = scope.openbotBotId ?? "code";
        const agentName =
          (Option.isSome(channelsOpt) && scope.openbotBotId
            ? channelsOpt.value.bots.get(scope.openbotBotId)?.name
            : undefined) ??
          scope.openbotBotId ??
          "Code";
        const actions = [
          { id: "start", label: input.startLabel ?? "Start", style: "primary" as const },
          ...(input.alternativeLabel
            ? [{ id: "alternative", label: input.alternativeLabel, style: "secondary" as const }]
            : []),
          { id: "cancel", label: input.cancelLabel ?? "Cancel", style: "secondary" as const },
        ];
        const decision = yield* askUi
          .requestInput({
            kind: "acknowledge_request",
            agentId,
            agentName,
            threadId: scope.thread?.threadId ?? null,
            title: input.summary,
            message: formatted,
            steps: [...input.steps],
            estimatedMinutes: input.estimatedMinutes ?? null,
            actions,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return {
          status: decision.status,
          requestId: decision.requestId,
          ...(decision.status === "answered"
            ? {
                actionId: decision.actionId,
                ...(decision.text !== undefined ? { text: decision.text } : {}),
              }
            : {}),
          summary: input.summary,
          steps: [...input.steps],
          ...(input.estimatedMinutes !== undefined
            ? { estimatedMinutes: input.estimatedMinutes }
            : {}),
          formatted,
        };
      }),
    ),

    openbot_ask_ui: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const seenIds = new Set<string>();
        const fields: Array<{
          readonly id: string;
          readonly label: string;
          readonly kind: typeof AskUiFieldKindInput.Type;
          readonly options?: ReadonlyArray<string>;
          readonly required: boolean;
          readonly secret?: boolean;
          readonly multiple?: boolean;
          readonly placeholder?: string;
        }> = [];

        for (const field of input.fields ?? []) {
          if (seenIds.has(field.id)) {
            return yield* invalid(`Duplicate field id "${field.id}".`);
          }
          seenIds.add(field.id);
          fields.push({
            id: field.id,
            label: field.label,
            kind: field.kind ?? (field.options !== undefined ? "select" : "text"),
            ...(field.options !== undefined ? { options: [...field.options] } : {}),
            required: field.required ?? false,
            ...(field.secret !== undefined ? { secret: field.secret } : {}),
            ...(field.multiple !== undefined ? { multiple: field.multiple } : {}),
            ...(field.placeholder !== undefined ? { placeholder: field.placeholder } : {}),
          });
        }

        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        const askUi = deps?.askUi ?? (Option.isSome(channelsOpt) ? channelsOpt.value.askUi : null);
        if (!askUi) {
          return yield* invalid(
            "Interactive confirmation cards are unavailable on this server; ask the user directly in chat before proceeding.",
          );
        }
        const agentId = scope.openbotBotId ?? "code";
        const agentName =
          (Option.isSome(channelsOpt) && scope.openbotBotId
            ? channelsOpt.value.bots.get(scope.openbotBotId)?.name
            : undefined) ??
          scope.openbotBotId ??
          "Code";
        const decision = yield* askUi
          .requestInput({
            kind: "ask_ui",
            agentId,
            agentName,
            threadId: scope.thread?.threadId ?? null,
            title: input.title,
            message: input.message,
            danger: input.danger ?? false,
            fields,
            ...(input.preview !== undefined ? { preview: input.preview } : {}),
            ...(input.confirmHold !== undefined ? { confirmHold: input.confirmHold } : {}),
            ...(input.allowText !== undefined ? { allowText: input.allowText } : {}),
            ...(input.actions !== undefined
              ? {
                  actions: input.actions.map((action) => ({
                    id: action.id,
                    label: action.label,
                    ...(action.style !== undefined ? { style: action.style } : {}),
                    ...(action.confirm !== undefined ? { confirm: action.confirm } : {}),
                  })),
                }
              : {}),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));

        return {
          kind: "ask_ui" as const,
          status: decision.status,
          requestId: decision.requestId,
          ...(decision.status === "answered"
            ? {
                actionId: decision.actionId,
                values: decision.values,
                ...(decision.text !== undefined ? { text: decision.text } : {}),
              }
            : {}),
          title: input.title,
          message: input.message,
          danger: input.danger ?? false,
          fields,
        };
      }),
    ),

    openbot_start_task: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot agent tasks are not available on this host.");
        }
        const channels = channelsOpt.value;
        const agentId = scope.openbotBotId ?? "code";
        const threadId = scope.thread?.threadId;
        const linked = threadId ? channels.links.byT3Thread(threadId) : undefined;
        const inExecutionThread =
          scope.openbotChannel === true ||
          (threadId !== undefined &&
            (isOpenBotWorkThreadId(threadId) ||
              channels.agentTasks.getByThreadId(threadId) !== null ||
              linked?.openbotThreadId.startsWith("openbot:task:") === true));
        const runningDeliveries = channels.mailbox
          .unfinished()
          .filter(
            (ctx) => ctx.delivery.recipientAgentId === agentId && ctx.delivery.status === "running",
          );
        const heldRequests = runningDeliveries.flatMap((ctx) =>
          ctx.delivery.sender.kind === "agent" && ctx.delivery.expectsReply === true
            ? [{ requestId: ctx.delivery.id, requesterAgentId: ctx.delivery.sender.agentId }]
            : [],
        );
        const activeTurnId =
          runningDeliveries.find((ctx) => ctx.delivery.turnId)?.delivery.turnId ?? undefined;
        const task = yield* channels.agentTasks
          .startFromAgentTool({
            agentId,
            title: input.title,
            brief: input.brief,
            inExecutionThread,
            heldRequests,
            briefTurnId: activeTurnId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return {
          taskId: task.id,
          threadId: task.threadId,
          state: task.state,
          title: task.title,
        };
      }),
    ),

    openbot_message_task: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot agent tasks are not available on this host.");
        }
        const channels = channelsOpt.value;
        const agentId = scope.openbotBotId ?? "code";
        const threadId = scope.thread?.threadId;
        const linked = threadId ? channels.links.byT3Thread(threadId) : undefined;
        const inExecutionThread =
          scope.openbotChannel === true ||
          (threadId !== undefined &&
            (isOpenBotWorkThreadId(threadId) ||
              channels.agentTasks.getByThreadId(threadId) !== null ||
              linked?.openbotThreadId.startsWith("openbot:task:") === true));
        const task = yield* channels.agentTasks
          .messageFromAgentTool({
            agentId,
            taskId: input.taskId,
            text: input.text,
            inExecutionThread,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return {
          taskId: task.id,
          threadId: task.threadId,
          state: task.state,
        };
      }),
    ),

    openbot_close_task: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot agent tasks are not available on this host.");
        }
        const channels = channelsOpt.value;
        const agentId = scope.openbotBotId ?? "code";
        const threadId = scope.thread?.threadId;
        const linked = threadId ? channels.links.byT3Thread(threadId) : undefined;
        const inExecutionThread =
          scope.openbotChannel === true ||
          (threadId !== undefined &&
            (isOpenBotWorkThreadId(threadId) ||
              channels.agentTasks.getByThreadId(threadId) !== null ||
              linked?.openbotThreadId.startsWith("openbot:task:") === true));
        const task = yield* channels.agentTasks
          .closeFromAgentTool({
            agentId,
            taskId: input.taskId,
            inExecutionThread,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return {
          taskId: task.id,
          state: task.state,
        };
      }),
    ),

    openbot_github_proxy: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("GitHub proxy is not available on this host.");
        }
        const agentId = scope.openbotBotId ?? "code";
        const result = yield* channelsOpt.value.githubMcpProxy
          .callTool({
            agentId,
            name: input.tool,
            ...(input.arguments !== undefined ? { arguments: input.arguments } : {}),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return {
          tool: input.tool,
          result,
        };
      }),
    ),

    openbot_read_agent: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const channels = channelsOpt.value;
        const bot = channels.bots.get(input.agentId);
        if (!bot) {
          return yield* invalid(`Unknown agent "${input.agentId}".`);
        }
        const busyCount = channels.mailbox
          .unfinished()
          .filter((e) => e.delivery.recipientAgentId === bot.id).length;
        const queuedMessages = channels.mailbox
          .queued()
          .filter((e) => e.delivery.recipientAgentId === bot.id).length;
        const waitingFor = channels.askUi
          .snapshot()
          .pendingRequests.filter((req) => req.agentId === bot.id).length;
        const summary = channels.bots.list().find((item) => item.id === bot.id);
        return {
          id: bot.id,
          name: bot.name,
          title: bot.title,
          workspacePath: bot.workspacePath,
          runtimeMode: summary?.access ?? "full",
          status: busyCount > 0 ? ("busy" as const) : ("idle" as const),
          queuedMessages,
          waitingFor,
        };
      }),
    ),

    openbot_list_models: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return { models: [] };
        }
        const filterProvider = input.provider?.trim().toLowerCase();
        return {
          models: channelsOpt.value.bots
            .workflowModels()
            .filter((model) => !filterProvider || model.provider.toLowerCase() === filterProvider)
            .map((model) => ({
              provider: model.provider,
              id: model.id,
              name: model.name,
              efforts: [...model.efforts],
            })),
        };
      }),
    ),

    openbot_start_new_chat: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const threadId = scope.thread?.threadId;
        if (!threadId) {
          return yield* invalid("openbot_start_new_chat requires an active thread.");
        }
        const channels = channelsOpt.value;
        if (scope.openbotChannel === true || isOpenBotWorkThreadId(threadId)) {
          return yield* invalid(
            "openbot_start_new_chat can only reset a bot's own main direct chat (not a channel or task thread).",
          );
        }
        const targetAgentId = input.agentId ?? scope.openbotBotId;
        if (!targetAgentId) {
          return yield* invalid("openbot_start_new_chat must be called from a bot's main chat.");
        }
        if (scope.openbotBotId && targetAgentId !== scope.openbotBotId) {
          return yield* invalid("A bot can only reset its own main chat.");
        }
        const bot = channels.bots.get(targetAgentId);
        if (!bot) {
          return yield* invalid(`Unknown bot: ${targetAgentId}.`);
        }
        if (channels.adminPolicies.agentOverrides(targetAgentId).allowNewChat === false) {
          return yield* invalid("Starting a new chat is disabled for this bot by admin policy.");
        }
        const existingTask = channels.agentTasks
          .snapshot()
          .tasks.find((task) => task.threadId === threadId);
        if (existingTask) {
          return yield* invalid(
            "openbot_start_new_chat cannot be called from an independent task thread.",
          );
        }
        yield* channels.chatCleared(targetAgentId, threadId);
        return {
          status: "requested" as const,
          agentId: targetAgentId,
          threadId,
          note: "Main chat context reset requested. The next message will start with fresh context.",
        };
      }),
    ),

    ask_user: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        const askUi = deps?.askUi ?? (Option.isSome(channelsOpt) ? channelsOpt.value.askUi : null);
        if (!askUi) {
          return yield* invalid("Ask UI is not available on this host.");
        }
        if (scope.client?.linked === true) {
          return yield* invalid(
            "ask_user is not available in external messaging or linked sessions.",
          );
        }
        const agentId = scope.openbotBotId ?? "code";
        const agentName =
          Option.isSome(channelsOpt) && scope.openbotBotId
            ? (channelsOpt.value.bots.get(scope.openbotBotId)?.name ?? agentId)
            : agentId;
        const threadId = scope.thread?.threadId ?? null;
        const answers: Record<string, unknown> = {};
        for (const [index, q] of input.questions.entries()) {
          const fieldId = q.id ?? `q${index + 1}`;
          const res = yield* askUi
            .requestInput({
              kind: "ask_ui",
              agentId,
              agentName,
              threadId,
              title: q.header ?? q.question.slice(0, 80),
              message: q.detail ? `${q.question}\n\n${q.detail}` : q.question,
              fields:
                q.options && q.options.length > 0
                  ? [
                      {
                        id: fieldId,
                        label: q.question,
                        kind: "select" as const,
                        options: q.options.map((opt) =>
                          opt.description ? `${opt.label}: ${opt.description}` : opt.label,
                        ),
                        required: true,
                      },
                    ]
                  : [
                      {
                        id: fieldId,
                        label: q.question,
                        kind: "text" as const,
                        required: true,
                      },
                    ],
              actions: [
                { id: "submit", label: "Submit", style: "primary" },
                { id: "cancel", label: "Skip", style: "secondary" },
              ],
            })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          if (res.status !== "answered" || res.actionId === "cancel") {
            return { status: "declined" as const, answers };
          }
          answers[fieldId] = res.values[fieldId] ?? res.text ?? res.values;
        }
        return { status: "answered" as const, answers };
      }),
    ),

    attach_files_to_response: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
        const pathOpt = yield* Effect.serviceOption(Path.Path);
        if (Option.isNone(channelsOpt) || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
          return yield* invalid("File attachment services are not available on this host.");
        }
        const channels = channelsOpt.value;
        const fsApi = fsOpt.value;
        const pathApi = pathOpt.value;
        const callerId = scope.openbotBotId ?? "code";
        const bot = scope.openbotBotId ? channels.bots.get(scope.openbotBotId) : null;
        let workspaceRoot = bot?.workspacePath?.trim() ?? "";
        if (!workspaceRoot && !scope.openbotBotId) {
          const callerOpt = yield* loadCaller().pipe(Effect.option);
          const threadShell = Option.isSome(callerOpt) ? callerOpt.value.caller : undefined;
          if (threadShell?.worktreePath) {
            workspaceRoot = threadShell.worktreePath;
          } else if (threadShell?.projectId !== undefined) {
            const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
            if (Option.isSome(projectStoreOpt)) {
              const project = yield* projectStoreOpt.value
                .get(threadShell.projectId)
                .pipe(Effect.orElseSucceed(() => Option.none()));
              if (Option.isSome(project) && project.value.workspaceRoot) {
                workspaceRoot = project.value.workspaceRoot;
              }
            }
          }
          if (!workspaceRoot) {
            const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
            if (Option.isSome(configOpt) && configOpt.value.cwd) {
              workspaceRoot = configOpt.value.cwd;
            }
          }
        }
        const allowedRoots = [
          ...(workspaceRoot ? [workspaceRoot] : []),
          ...(bot?.additionalFolders ?? []),
          ...(channels.folders?.sharedRoot ? [channels.folders.sharedRoot] : []),
        ];
        if (allowedRoots.length === 0) {
          return yield* invalid("Cannot attach files without an authorized workspace root.");
        }
        const isWithin = (root: string, target: string): boolean => {
          const rel = pathApi.relative(root, target);
          return (
            rel === "" ||
            (rel !== ".." &&
              !rel.startsWith(`..${pathApi.sep}`) &&
              !rel.startsWith("../") &&
              !rel.startsWith("..\\") &&
              !pathApi.isAbsolute(rel))
          );
        };
        const resolvedRoots: string[] = [];
        for (const root of allowedRoots) {
          const resolvedRoot = yield* fsApi
            .realPath(pathApi.resolve(root))
            .pipe(Effect.orElseSucceed(() => pathApi.resolve(root)));
          resolvedRoots.push(resolvedRoot);
        }
        const excludedRealPaths: string[] = [];
        for (const excluded of bot?.excludedFolders ?? []) {
          const trimmed = excluded.trim();
          if (!trimmed) continue;
          const candidateExcluded =
            pathApi.isAbsolute(trimmed) || !workspaceRoot
              ? pathApi.resolve(trimmed)
              : pathApi.resolve(workspaceRoot, trimmed);
          const resolvedExcluded = yield* fsApi
            .realPath(candidateExcluded)
            .pipe(Effect.orElseSucceed(() => candidateExcluded));
          excludedRealPaths.push(resolvedExcluded);
        }
        const resolvedPaths: string[] = [];
        for (const raw of input.paths) {
          const candidate =
            pathApi.isAbsolute(raw) || !workspaceRoot
              ? pathApi.resolve(raw)
              : pathApi.resolve(workspaceRoot, raw);
          const realTarget = yield* fsApi
            .realPath(candidate)
            .pipe(Effect.mapError(() => invalid(`File not found: ${raw}`)));
          if (!resolvedRoots.some((root) => isWithin(root, realTarget))) {
            return yield* invalid(`File path escapes authorized workspace folders: ${raw}`);
          }
          if (excludedRealPaths.some((excluded) => isWithin(excluded, realTarget))) {
            return yield* invalid(`File path is inside an excluded folder: ${raw}`);
          }
          const stat = yield* fsApi
            .stat(realTarget)
            .pipe(Effect.mapError(() => invalid(`Could not stat file: ${raw}`)));
          if (stat.type !== "File") {
            return yield* invalid(`Only regular files can be attached: ${raw}`);
          }
          resolvedPaths.push(realTarget);
        }
        const attached = yield* channels.mailbox
          .prepareImportedAttachments(resolvedPaths, [])
          .pipe(Effect.mapError((error) => invalid(String(error.cause ?? error))));
        const registeredIds: string[] = [];
        for (const item of attached) {
          const resolved = yield* channels.mailbox
            .resolveAttachment(item.id)
            .pipe(Effect.orElseSucceed(() => null));
          if (resolved?.path) {
            const registered = yield* channels.library
              .registerEntry({
                id: item.id,
                ownerId: callerId,
                name: item.name,
                absolutePath: resolved.path,
                source: "attachment",
                mimeType: item.mimeType,
              })
              .pipe(Effect.orElseSucceed(() => item.id));
            registeredIds.push(registered);
          } else {
            registeredIds.push(item.id);
          }
        }
        let placedFolderId: string | null = null;
        let folderPlacement:
          | { readonly placed: true; readonly path: string; readonly created: readonly string[] }
          | { readonly placed: false; readonly reason: string }
          | undefined;
        if (input.folder && registeredIds.length > 0) {
          const placed = yield* channels.library
            .placeInPath(callerId, input.folder, registeredIds)
            .pipe(Effect.result);
          if (placed._tag === "Success") {
            placedFolderId = placed.success.folderId;
            folderPlacement = {
              placed: true,
              path: placed.success.path,
              created: placed.success.created,
            };
          } else {
            folderPlacement = {
              placed: false,
              reason: placed.failure.message,
            };
          }
        }
        return {
          status: "attached" as const,
          attachments: attached,
          ...(placedFolderId ? { folderId: placedFolderId } : {}),
          ...(folderPlacement ? { folder: folderPlacement } : {}),
        };
      }),
    ),

    update_agents: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const channels = channelsOpt.value;
        if (
          input.model === undefined &&
          input.access === undefined &&
          input.computerUse === undefined &&
          input.notifications === undefined
        ) {
          return yield* invalid("Provide at least one setting to update.");
        }
        if (input.access === "full" || input.computerUse === true) {
          return yield* invalid(
            "Bots cannot widen access to full-access or enable Computer Use via update_agents.",
          );
        }
        const uniqueIds = [...new Set(input.agentIds)];
        let updated = 0;
        let failed = 0;
        const results: Array<{ agentId: string; status: "updated" | "failed"; error?: string }> =
          [];
        for (const agentId of uniqueIds) {
          const existing = channels.bots.get(agentId);
          if (!existing) {
            failed += 1;
            results.push({ agentId, status: "failed", error: `No bot ${agentId}.` });
            continue;
          }
          const profile = channels.bots.profile(agentId);
          const nextModelSelection =
            input.model !== undefined && profile?.modelSelection
              ? { ...profile.modelSelection, model: input.model }
              : undefined;
          const nextRuntimeMode =
            input.access === "workspace" ? ("approval-required" as const) : undefined;
          if (nextModelSelection !== undefined || nextRuntimeMode !== undefined) {
            yield* channels
              .placeProject(ProjectId.make(existing.projectId), {
                ...(nextModelSelection !== undefined ? { modelSelection: nextModelSelection } : {}),
                ...(nextRuntimeMode !== undefined ? { runtimeMode: nextRuntimeMode } : {}),
              })
              .pipe(Effect.mapError((error) => invalid(error.message)));
          }
          updated += 1;
          results.push({ agentId, status: "updated" });
        }
        if (updated > 0) {
          yield* PubSub.publish(channels.events, { type: "bots" });
        }
        return { updated, failed, results };
      }),
    ),

    list_media_models: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const result = yield* channelsOpt.value.workflows
          .action(channelsOpt.value.webhooks)({ _tag: "models", media: true })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (result._tag !== "models") {
          return { models: [], accounts: [] };
        }
        const media = input.kind
          ? result.media.filter((entry) => entry.kinds.includes(input.kind!))
          : result.media;
        return { models: media, accounts: result.accounts };
      }),
    ),

    generate_image: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const modelsRes = yield* channelsOpt.value.workflows
          .action(channelsOpt.value.webhooks)({ _tag: "models", media: true })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        const imageModels =
          modelsRes._tag === "models"
            ? modelsRes.media.filter((entry) => entry.kinds.includes("image"))
            : [];
        if (imageModels.length === 0) {
          return yield* invalid(
            "No image generation provider is configured on this host. Connect an image media provider in Settings first.",
          );
        }
        const chosen = input.model
          ? imageModels.find((entry) => entry.id === input.model || entry.name === input.model)
          : imageModels[0];
        if (!chosen) {
          return yield* invalid(`Unknown image model "${input.model}".`);
        }
        return yield* invalid(
          `Image generation for ${chosen.name} (${chosen.provider}) requires a workflow media runner step or active provider subscription token.`,
        );
      }),
    ),

    generate_video: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const modelsRes = yield* channelsOpt.value.workflows
          .action(channelsOpt.value.webhooks)({ _tag: "models", media: true })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        const videoModels =
          modelsRes._tag === "models"
            ? modelsRes.media.filter((entry) => entry.kinds.includes("video"))
            : [];
        if (videoModels.length === 0) {
          return yield* invalid(
            "No video generation provider is configured on this host. Connect a video media provider in Settings first.",
          );
        }
        const chosen = input.model
          ? videoModels.find((entry) => entry.id === input.model || entry.name === input.model)
          : videoModels[0];
        if (!chosen) {
          return yield* invalid(`Unknown video model "${input.model}".`);
        }
        return yield* invalid(
          `Video generation for ${chosen.name} (${chosen.provider}) requires a workflow media runner step or active provider subscription token.`,
        );
      }),
    ),

    list_capture_sources: McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const channels = channelsOpt.value;
        const windowsRes = yield* channels.computerUse.listWindows().pipe(
          Effect.orElseSucceed(() => ({
            apps: [] as string[],
            frontmost: null as string | null,
          })),
        );
        const threadId = scope.thread?.threadId;
        const turnMeta = threadId ? (channels.activeTurnMeta?.(threadId) ?? null) : null;
        const channelViewer = yield* ChannelViewer;
        const devices =
          scope.openbotChannel === true || (turnMeta && turnMeta.requesterIds.length > 1)
            ? []
            : channels.clientComputer.snapshot(
                turnMeta?.requesterId ?? (channelViewer.id || OPENBOT_LOCAL_MEMBER_ID),
              ).devices;
        const displays = devices.flatMap((device) =>
          (device.displays ?? []).map((display) => ({
            id: `${device.id}:${display.id}`,
            name: `Display ${display.id}`,
            bounds: { x: 0, y: 0, width: display.width, height: display.height },
            scaleFactor: display.scaleFactor ?? 1,
            primary: Boolean(display.primary),
          })),
        );
        return {
          displays:
            displays.length > 0
              ? displays
              : [
                  {
                    id: "primary",
                    name: "Primary Display",
                    bounds: { x: 0, y: 0, width: 0, height: 0 },
                    scaleFactor: 1,
                    primary: true,
                  },
                ],
          windows: windowsRes.apps.map((app, index) => ({
            id: `window:${index + 1}`,
            name: app,
            frontmost: app === windowsRes.frontmost,
          })),
        };
      }),
    ),

    set_backdrop: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const threadId = scope.thread?.threadId;
        if (
          !threadId ||
          scope.openbotChannel === true ||
          isOpenBotWorkThreadId(threadId) ||
          scope.client?.linked === true
        ) {
          return yield* invalid(
            "set_backdrop is only allowed inside the bot's own main direct chat.",
          );
        }
        const styledHtml = input.bubbles
          ? `${input.html}\n<!-- openbot-backdrop-bubbles:${encodeUnknownJsonSync(input.bubbles)} -->`
          : input.html;
        const prepared = yield* channelsOpt.value.mailbox
          .prepareImportedAttachments(
            [],
            [
              {
                name: `${input.title.replace(/[^a-zA-Z0-9_-]+/gu, "-").slice(0, 48) || "backdrop"}.html`,
                mimeType: "text/html",
                bytes: Buffer.from(styledHtml, "utf8"),
              },
            ],
          )
          .pipe(Effect.mapError((error) => invalid(String(error.cause ?? error))));
        return {
          status: "set" as const,
          attachmentId: prepared[0]?.id ?? null,
          title: input.title,
        };
      }),
    ),

    suggest_marketplace_app: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot is not available on this host.");
        }
        const channels = channelsOpt.value;
        const slug = input.app.trim().toLowerCase();
        if (slug === "github") {
          const gh = channels.github.snapshot();
          return {
            app: "github",
            status: gh.connected ? "connected" : "suggested",
            login: gh.login,
            settingsPath: "/settings?tab=integrations",
          };
        }
        if (slug === "bitwarden" || slug === "1password" || slug === "proton-pass") {
          const vault = channels.vault.snapshot();
          const connected =
            slug === "bitwarden"
              ? vault.bitwarden.connected
              : slug === "1password"
                ? Boolean(vault.onePassword?.connected)
                : Boolean(vault.protonPass?.connected);
          return {
            app: slug,
            status: connected ? "connected" : "suggested",
            settingsPath: "/settings?tab=vault",
          };
        }
        if (slug === "slack" || slug === "telegram" || slug === "discord" || slug === "whatsapp") {
          const conns = channels.messaging
            .snapshot()
            .connections.filter(
              (entry) =>
                entry.platform === slug ||
                (slug === "whatsapp" && entry.platform === "whatsapp-agent"),
            );
          return {
            app: slug,
            status: conns.some((c) => c.state === "connected") ? "connected" : "suggested",
            connections: conns.length,
            settingsPath: "/settings?tab=integrations",
          };
        }
        const catalog = yield* channels.extensions
          .listCatalog({ query: slug })
          .pipe(Effect.orElseSucceed(() => ({ plugins: [], relayConnected: false })));
        const match = catalog.plugins.find(
          (p) => p.slug.toLowerCase() === slug || p.name.toLowerCase() === slug,
        );
        if (!match) {
          return {
            app: slug,
            status: "not_found" as const,
            apps: catalog.plugins.slice(0, 10).map((p) => p.slug),
          };
        }
        return {
          app: match.slug,
          name: match.name,
          status: match.installed ? ("connected" as const) : ("suggested" as const),
          description: match.description,
          settingsPath: "/settings?tab=integrations",
        };
      }),
    ),

    request_link_payment: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const parsedUrl = parseUrlSafe(input.merchantUrl);
        if (!parsedUrl || parsedUrl.protocol !== "https:") {
          return yield* invalid("Use the https address of the merchant's site.");
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot Vault / Link is not available on this host.");
        }
        const channels = channelsOpt.value;
        const linkStatus = channels.vault.snapshot().linkAccount;
        if (linkStatus?.state !== "connected") {
          return yield* invalid(
            "Link account is not connected. Ask the user to connect Link in Settings → Secrets & Vault.",
          );
        }
        const agentId = scope.openbotBotId ?? "code";
        const agentName = scope.openbotBotId
          ? (channels.bots.get(scope.openbotBotId)?.name ?? agentId)
          : agentId;
        const currency = (input.currency ?? "USD").toUpperCase();
        const formattedAmount = `${(input.amount / 100).toFixed(2)} ${currency}`;
        const askUi = deps?.askUi ?? channels.askUi;
        const decision = yield* askUi
          .requestInput({
            kind: "ask_ui",
            agentId,
            agentName,
            threadId: scope.thread?.threadId ?? null,
            title: `Approve Link payment (${formattedAmount} at ${input.merchantName})`,
            message: `${input.merchantName} (${parsedUrl.origin})\nAmount: ${formattedAmount}\nAccount: ${linkStatus.email ?? "Connected Link account"}\n\n${input.context}`,
            danger: true,
            confirmHold: 1_000,
            timeoutMs: 300_000,
            actions: [
              { id: "approve", label: "Approve payment", style: "danger", confirm: true },
              { id: "deny", label: "Decline", style: "secondary" },
            ],
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (decision.status !== "answered" || decision.actionId !== "approve") {
          return {
            approved: false as const,
            status: decision.status === "answered" ? "declined" : decision.status,
          };
        }
        const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
        const suffix = Option.isSome(randomOpt)
          ? (yield* randomOpt.value.uuidV4()).replaceAll("-", "").slice(0, 16)
          : `${(yield* Random.nextIntBetween(0x1000_0000, 0x7fff_ffff)).toString(16)}${(yield* Random.nextIntBetween(0x1000_0000, 0x7fff_ffff)).toString(16)}`;
        const cardId = `link_card_${suffix}`;
        channels.vault.registerLinkPaymentCard?.({
          cardId,
          agentId,
          merchantName: input.merchantName,
          merchantUrl: parsedUrl.href,
          amount: input.amount,
          currency,
        });
        return {
          approved: true as const,
          cardId,
          amount: input.amount,
          currency,
          merchantName: input.merchantName,
          merchantUrl: parsedUrl.href,
        };
      }),
    ),

    request_near_payment: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("OpenBot NEAR wallet is not available on this host.");
        }
        const channels = channelsOpt.value;
        const agentId = scope.openbotBotId ?? "code";
        const agentName = scope.openbotBotId
          ? (channels.bots.get(scope.openbotBotId)?.name ?? agentId)
          : agentId;
        const threadId = scope.thread?.threadId ?? "direct";
        const plan = yield* channels.extensions
          .nearPaymentPrepare({
            requestId: input.requestId,
            agentId,
            threadId,
            domain: input.merchantDomain ?? "",
            recipient: input.recipient,
            asset: input.assetId,
            amount: input.amount,
            reason: input.reason,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (plan.kind === "ask") {
          const askUi = deps?.askUi ?? channels.askUi;
          const decision = yield* askUi
            .requestInput({
              kind: "ask_ui",
              agentId,
              agentName,
              threadId: scope.thread?.threadId ?? null,
              title: `Approve NEAR payment (${plan.amount} ${plan.symbol})`,
              message: `Send ${plan.amount} ${plan.symbol} to ${input.recipient}\nReason: ${input.reason}`,
              danger: true,
              actions: [
                { id: "approve", label: "Approve payment", style: "danger" },
                { id: "deny", label: "Decline", style: "secondary" },
              ],
            })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          if (decision.status !== "answered" || decision.actionId !== "approve") {
            channels.extensions.nearPaymentDrop(input.requestId);
            return { status: "declined" as const, requestId: input.requestId };
          }
        }
        return yield* channels.extensions
          .nearPaymentPay(input.requestId)
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }),
    ),

    openbot_send_gmail_draft: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const channelsOpt = yield* Effect.serviceOption(OpenBotChannels);
        if (Option.isNone(channelsOpt)) {
          return yield* invalid("Email center is not available on this host.");
        }
        const channels = channelsOpt.value;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const callerId = scope.openbotBotId ?? "code";
        const threadId = scope.thread?.threadId;
        const turnId = scope.openbotRunId ?? null;
        const hasExternalDelivery =
          turnId !== null &&
          channels.mailbox
            ?.findDeliveriesByTurn?.(callerId, turnId)
            .some(
              ({ delivery }) =>
                channels.externalImBridge?.statusMessageIdFor?.(`delivery:${delivery.id}`) !=
                  null || delivery.id.startsWith("messaging:"),
            );
        if (
          hasExternalDelivery ||
          (threadId !== undefined &&
            channels.externalImBridge?.findActiveRun?.(callerId, threadId) != null)
        ) {
          return yield* invalid(
            "Email tools are not available in an external chat. Ask the user in OpenBot.",
          );
        }
        const snap = yield* channels.email
          .snapshot()
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (!snap.enabled) {
          return yield* invalid("Email center is disabled.");
        }
        const account = snap.overview.accounts.find((item) => item.id === input.accountId);
        if (!account) {
          return yield* invalid(`Email account "${input.accountId}" was not found.`);
        }
        const autoSend = yield* channels.email.emailTools
          .sendsWithoutAsking(callerId)
          .pipe(Effect.orElseSucceed(() => false));
        const confirmation = yield* channels.email
          .requestSendConfirmation({
            agentId: callerId,
            accountId: input.accountId,
            to: [...input.to],
            cc: [...(input.cc ?? [])],
            bcc: [...(input.bcc ?? [])],
            subject: input.subject,
            body: input.text,
            html: null,
            replyTo: null,
            mode: autoSend ? "auto" : "ask",
            ...(threadId !== undefined ? { threadId } : {}),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (confirmation.decision === "cancel") {
          return { sent: false, cancelled: true, accountId: input.accountId, uid: input.uid };
        }
        if (confirmation.automatic === true) {
          const stillAuto = yield* channels.email.emailTools
            .sendsWithoutAsking(callerId)
            .pipe(Effect.orElseSucceed(() => false));
          if (!stillAuto) {
            return yield* invalid(
              "Automatic sending was turned off before the countdown ended. The email waits for a person.",
            );
          }
        }
        const result = yield* channels.email
          .action({
            _tag: "send",
            accountId: input.accountId,
            from: account.address,
            to: [...input.to],
            cc: [...(input.cc ?? [])],
            ...(input.bcc !== undefined ? { bcc: [...input.bcc] } : {}),
            subject: confirmation.subject,
            text: confirmation.body,
            replyTo: null,
            draft: { folderPath: input.folderPath, uid: input.uid },
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (result._tag !== "sent") {
          return yield* invalid("Email draft could not be sent.");
        }
        return { sent: true, accountId: input.accountId, uid: input.uid };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof OpenBotExtraToolkit.tools>;
}

export const openBotExtraHandlers = createOpenBotExtraHandlers();

export const makeOpenBotExtraLayer = (deps?: OpenBotExtraDeps) =>
  McpToolAccess.toLayer(OpenBotExtraToolkit, createOpenBotExtraHandlers(deps));
