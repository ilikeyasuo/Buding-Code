import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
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

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

const extraDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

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
    "Search Buding-Code / Bud Code settings routes and return matching deep links (`id`, `title`, `route`, `description`) so you can point the user directly to the right settings page.",
  parameters: Schema.Struct({
    query: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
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
    matches: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        route: Schema.String,
        description: Schema.String,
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
    "Emit a structured plan-acknowledgement card with a concise summary, ordered steps, and optional estimated duration before starting a multi-step task.",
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
  }),
  success: Schema.Struct({
    status: Schema.Literal("acknowledged"),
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
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AskUiFieldInput = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  options: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(20),
    ),
  ),
  required: Schema.optional(Schema.Boolean),
});

const AskUiTool = Tool.make("openbot_ask_ui", {
  description:
    "Build a structured confirmation or choice prompt payload with optional text/select fields and a danger flag for destructive confirmations.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
    fields: Schema.optional(Schema.Array(AskUiFieldInput).check(Schema.isMaxLength(12))),
    danger: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    kind: Schema.Literal("ask_ui"),
    status: Schema.Literal("awaiting_response"),
    title: Schema.String,
    message: Schema.String,
    danger: Schema.Boolean,
    fields: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        kind: Schema.Literals(["select", "text"]),
        options: Schema.optional(Schema.Array(Schema.String)),
        required: Schema.Boolean,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: extraDependencies,
})
  .annotate(Tool.Title, "Ask user with structured prompt")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OPENBOT_EXTRA_TOOLS = [
  ReadVideoTool,
  WebSearchTool,
  ShowSettingTool,
  TestMcpServerTool,
  AcknowledgeRequestTool,
  AskUiTool,
] as const;

export const OpenBotExtraToolkit = Toolkit.make(...OPENBOT_EXTRA_TOOLS);

const probeHttpMcpServer = Effect.fn("OpenBotExtraTools.probeHttpMcpServer")(function* (
  customFetch: ExtraFetch | undefined,
  rawUrl: string,
  timeoutMs: number,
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

  const postOutcome = yield* performHttpCall(customFetch, {
    url: parsed.toString(),
    method: "POST",
    headers: {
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
      message: `Could not reach MCP server: ${postOutcome.failure.message}`,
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
      message: serverName
        ? `MCP server "${serverName}" responded to initialize (HTTP ${response.status}).`
        : `MCP server responded to initialize (HTTP ${response.status}).`,
    };
  }

  if (response.status === 400 || response.status === 405 || response.status === 415) {
    const optOutcome = yield* performHttpCall(customFetch, {
      url: parsed.toString(),
      method: "OPTIONS",
      timeoutMs,
      maxBytes: MAX_MCP_PROBE_BYTES,
    }).pipe(Effect.result);

    if (optOutcome._tag === "Failure") {
      return {
        ok: false,
        status: "unreachable" as const,
        message: `Could not reach MCP server: ${optOutcome.failure.message}`,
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
      Effect.succeed({
        query: input.query,
        matches: searchSettingsCatalog(input.query, input.limit ?? 8),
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

        if (probeUrl === undefined && probeCommand === undefined && input.serverId !== undefined) {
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
          }
        }

        if (probeUrl !== undefined) {
          return yield* probeHttpMcpServer(customFetch, probeUrl, timeoutMs);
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

    openbot_acknowledge_request: McpToolAccess.readsAsCaller((input) =>
      Effect.sync(() => {
        const numbered = input.steps.map((step, idx) => `${idx + 1}. ${step}`).join("\n");
        const etaLine =
          input.estimatedMinutes !== undefined
            ? `\n\n_Estimated time: ~${input.estimatedMinutes} min_`
            : "";
        return {
          status: "acknowledged" as const,
          summary: input.summary,
          steps: [...input.steps],
          ...(input.estimatedMinutes !== undefined
            ? { estimatedMinutes: input.estimatedMinutes }
            : {}),
          formatted: `**Plan:** ${input.summary}\n\n${numbered}${etaLine}`,
        };
      }),
    ),

    openbot_ask_ui: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const seenIds = new Set<string>();
        const fields: Array<{
          readonly id: string;
          readonly label: string;
          readonly kind: "select" | "text";
          readonly options?: ReadonlyArray<string>;
          readonly required: boolean;
        }> = [];

        for (const field of input.fields ?? []) {
          if (seenIds.has(field.id)) {
            return yield* invalid(`Duplicate field id "${field.id}".`);
          }
          seenIds.add(field.id);
          fields.push({
            id: field.id,
            label: field.label,
            kind: field.options !== undefined ? "select" : "text",
            ...(field.options !== undefined ? { options: [...field.options] } : {}),
            required: field.required ?? false,
          });
        }

        return {
          kind: "ask_ui" as const,
          status: "awaiting_response" as const,
          title: input.title,
          message: input.message,
          danger: input.danger ?? false,
          fields,
        };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof OpenBotExtraToolkit.tools>;
}

export const openBotExtraHandlers = createOpenBotExtraHandlers();

export const makeOpenBotExtraLayer = (deps?: OpenBotExtraDeps) =>
  McpToolAccess.toLayer(OpenBotExtraToolkit, createOpenBotExtraHandlers(deps));
