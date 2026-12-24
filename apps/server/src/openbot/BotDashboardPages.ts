import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import {
  DASHBOARD_PAGE_PROTECTED_TITLE,
  DASHBOARD_PAGE_TOOL_DESCRIPTION,
  DASHBOARD_PAGES_FILE,
  DashboardPageChangeRefused,
  DashboardPagePublishUnavailable,
  DashboardPagesService,
  DashboardPagesStore,
  createDashboardPageProtection,
  dashboardPageToolSchema,
  protectedContentHash,
  protectedDashboardPageHtml,
  publishedDashboardPage,
  runDashboardPageTool,
  sourceTranslateFor,
  type DashboardPage,
  type DashboardPageLanguage,
  type DashboardPageListOptions,
  type DashboardPagePublishing,
  type DashboardPageRoutines,
  type DashboardPageSaved,
  type DashboardPageToolAccess,
} from "@t3tools/openbot-vendor/dashboard-pages";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";

import type {
  OpenBotDashboardPage,
  OpenBotDashboardPageAction,
  OpenBotDashboardPageList,
  OpenBotDashboardPageResult,
} from "@t3tools/contracts/openbotDashboardPages";

export type DashboardPageToolResponse = Effect.Success<ReturnType<typeof runDashboardPageTool>>;

export const DASHBOARD_PAGE_TOOL_NAME = "dashboard_page" as const;
export const OPENBOT_DASHBOARD_PAGE_PATH_PREFIX = "/api/openbot/pages" as const;

const LOCAL_ARTIFACT_URL_PREFIX = "http://127.0.0.1/artifacts/";
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const PBKDF2_ITERATIONS = 600_000;
const MAX_FORM_BODY_BYTES = 16_384;
const RELAY_TIMEOUT_MS = 10_000;

const PublishedPageMetaSchema = Schema.Struct({
  slug: Schema.String,
  pageId: Schema.String,
  relayUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const PublishedPageMetaJson = Schema.fromJsonString(PublishedPageMetaSchema);
const decodePublishedPageMeta = Schema.decodeUnknownOption(PublishedPageMetaJson);
const encodePublishedPageMeta = Schema.encodeSync(PublishedPageMetaJson);

const RelayPublishPayloadJson = Schema.fromJsonString(
  Schema.Struct({
    slug: Schema.String,
    title: Schema.String,
    html: Schema.String,
    protected: Schema.Boolean,
  }),
);
const encodeRelayPublishPayload = Schema.encodeSync(RelayPublishPayloadJson);

const RelayPublishResponseSchema = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
});
const decodeRelayPublishResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayPublishResponseSchema),
);

class LocalDashboardPagePublishFailure extends Schema.TaggedError<LocalDashboardPagePublishFailure>()(
  "DashboardPagePublishFailure",
  {
    cause: Schema.Defect(),
  },
) {}

export interface PublishedPageHttpRequest {
  readonly method?: string | undefined;
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>> | undefined;
  readonly body?: string | Uint8Array | undefined;
  readonly [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>;
}

export interface PublishedPageHttpResponse {
  statusCode?: number;
  setHeader(name: string, value: string): void;
  end(body?: string | Uint8Array): void;
}

export interface PublishedPageResponseData {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface BotDashboardPagesOptions {
  readonly stateDir: string;
  readonly knownAgentIds?: () => ReadonlySet<string>;
  readonly routines?: DashboardPageRoutines;
  readonly publishing?: DashboardPagePublishing;
  readonly relayUrl?: string | null;
  readonly relayAuthToken?: () => string | null;
  readonly changed?: () => void;
  readonly onSaved?: (saved: DashboardPageSaved) => boolean;
  readonly mayPublish?: () => boolean;
  readonly visible?: (agentId: string) => boolean;
  readonly redact?: (text: string) => string;
}

const PUBLISHED_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox";
const PASSWORD_GATE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const englishTranslate = sourceTranslateFor("en");
const DEFAULT_PAGE_LANGUAGE: DashboardPageLanguage = {
  locale: "en",
  translate: ((key: string, values?: Record<string, string | number>) =>
    (englishTranslate as (k: string, v?: Record<string, string | number>) => string)(
      key,
      values,
    )) as DashboardPageLanguage["translate"],
};

const renderPublishedPage = (page: DashboardPage, redact?: (text: string) => string) => {
  const clean = (text: string) => (redact ? redact(text) : text);
  const sanitizedPage: DashboardPage = {
    ...page,
    title: clean(page.title),
    ...(page.markdown !== undefined ? { markdown: clean(page.markdown) } : {}),
    ...(page.html !== undefined ? { html: clean(page.html) } : {}),
    ...(page.sources !== undefined ? { sources: page.sources.map(clean) } : {}),
  };
  return publishedDashboardPage(sanitizedPage, DEFAULT_PAGE_LANGUAGE);
};

const renderPasswordGateHtml = (slug: string, errorMessage?: string): string => {
  const action = `${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/${encodeURIComponent(slug)}`;
  return [
    "<!doctype html>",
    '<html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    "<title>Protected Dashboard Page</title>",
    `<style>
:root { color-scheme: light dark; --bg: #f5f5f6; --card: #ffffff; --fg: #141414; --muted: #6e6e73; --border: rgba(20,20,20,0.12); --accent: #0064c8; --bad: #c0141d; }
@media (prefers-color-scheme: dark) { :root { --bg: #141414; --card: #1f1f1f; --fg: #f5f5f5; --muted: #a1a1a6; --border: rgba(255,255,255,0.12); --accent: #42a0ff; --bad: #ff7a80; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
form { width: min(380px, 100%); display: grid; gap: 14px; padding: 28px; border-radius: 16px; background: var(--card); border: 1px solid var(--border); }
h1 { margin: 0; font-size: 20px; }
p { margin: 0; font-size: 14px; color: var(--muted); }
.error { color: var(--bad); font-size: 13px; font-weight: 500; }
input { width: 100%; height: 42px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--border); background: transparent; color: inherit; font: inherit; }
button { height: 42px; border: 0; border-radius: 10px; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
</style>`,
    "</head><body>",
    `<form method="POST" action="${escapeHtml(action)}">`,
    "<h1>Password required</h1>",
    "<p>Enter the password to view this published dashboard page.</p>",
    ...(errorMessage ? [`<p class="error" role="alert">${escapeHtml(errorMessage)}</p>`] : []),
    '<input type="password" name="password" autocomplete="current-password" placeholder="Password" required autofocus>',
    '<button type="submit">Unlock page</button>',
    "</form></body></html>",
  ].join("\n");
};

const fromBase64 = (value: string): Uint8Array<ArrayBuffer> => {
  const buf = Buffer.from(value, "base64");
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
};

const constantTimeEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.byteLength !== right.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < left.byteLength; i += 1) {
    diff |= left[i]! ^ right[i]!;
  }
  return diff === 0;
};

const derivePasswordKey = async (
  password: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> => {
  const material = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    material,
    256,
  );
  return new Uint8Array(bits);
};

const authCookieNameForSlug = (slug: string): string =>
  `openbot_page_auth_${slug.replace(/[^a-z0-9]/gu, "_")}`;

const computeAuthCookieToken = async (
  slug: string,
  access: { readonly salt: string; readonly key: string },
): Promise<string> => {
  const hmacKey = await globalThis.crypto.subtle.importKey(
    "raw",
    fromBase64(access.key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(`${slug}:${access.salt}`),
  );
  return Buffer.from(signature).toString("base64url");
};

const parseCookieValue = (cookieHeader: string | undefined, name: string): string | undefined => {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
};

const headerValue = (
  headers: Readonly<Record<string, string | readonly string[] | undefined>> | undefined,
  name: string,
): string | undefined => {
  if (!headers) return undefined;
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct)) return direct.join("; ");
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      return typeof value === "string"
        ? value
        : Array.isArray(value)
          ? value.join("; ")
          : undefined;
    }
  }
  return undefined;
};

const readRequestBody = async (req: PublishedPageHttpRequest): Promise<string> => {
  if (typeof req.body === "string") return req.body.slice(0, MAX_FORM_BODY_BYTES);
  if (req.body instanceof Uint8Array) {
    return Buffer.from(req.body.slice(0, MAX_FORM_BODY_BYTES)).toString("utf8");
  }
  if (typeof req[Symbol.asyncIterator] !== "function") return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Uint8Array | string>) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    total += bytes.byteLength;
    if (total > MAX_FORM_BODY_BYTES) break;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const extractPasswordFromBody = (body: string, contentType: string | undefined): string => {
  const lowerType = (contentType ?? "").toLowerCase();
  if (lowerType.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "password" in parsed &&
        typeof (parsed as { password: unknown }).password === "string"
      ) {
        return (parsed as { password: string }).password;
      }
    } catch {
      return "";
    }
    return "";
  }
  const params = new URLSearchParams(body);
  return params.get("password") ?? "";
};

const makeSlugFromTitle = (title: string, suffix: string): string => {
  const cleanSuffix =
    suffix
      .toLowerCase()
      .replace(/[^a-z0-9]/gu, "")
      .slice(0, 8) || "page";
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  const candidate = base ? `${base}-${cleanSuffix}` : `page-${cleanSuffix}`;
  return candidate.replace(/-+$/gu, "");
};

const unwrapCause = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "cause" in error
    ? (error as { readonly cause: unknown }).cause
    : error;

const dashboardPageFailure = (error: unknown): OpenBotChannelError => {
  const cause = unwrapCause(error);
  if (cause instanceof DashboardPageChangeRefused) {
    return new OpenBotChannelError({
      reason: cause.reason === "unknown-page" ? "not-found" : "refused",
      message: cause.message,
    });
  }
  if (cause instanceof DashboardPagePublishUnavailable) {
    return new OpenBotChannelError({ reason: "refused", message: cause.message });
  }
  return new OpenBotChannelError({
    reason: "failed",
    message:
      cause instanceof Error && cause.message.length > 0
        ? cause.message
        : "Dashboard page operation failed.",
  });
};

const invalidToolArgsResponse = (message: string): DashboardPageToolResponse => ({
  success: false,
  contentItems: [{ type: "inputText", text: message }],
});

export const makeBotDashboardPages = Effect.fn("OpenBot.dashboardPages")(function* (
  options: BotDashboardPagesOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const store = new DashboardPagesStore(path.join(options.stateDir, DASHBOARD_PAGES_FILE));
  yield* store.initialize().pipe(Effect.mapError(dashboardPageFailure));

  if (options.knownAgentIds) {
    yield* store
      .reconcileAgents(options.knownAgentIds())
      .pipe(Effect.mapError(dashboardPageFailure));
  }

  const publishedDir = path.join(options.stateDir, "openbot-dashboard-pages-published");
  const relayUrlBySlug = new Map<string, string>();

  // Hydrate any relay URL overrides from previously published sidecar metadata.
  const hydrateRelayUrls = Effect.fn("OpenBot.dashboardPagesHydratePublished")(function* () {
    const entries = yield* fs
      .readDirectory(publishedDir)
      .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
    for (const slug of entries) {
      if (!SLUG_PATTERN.test(slug)) continue;
      const metaRaw = yield* fs
        .readFileString(path.join(publishedDir, slug, "meta.json"))
        .pipe(Effect.orElseSucceed(() => ""));
      if (!metaRaw) continue;
      const decoded = decodePublishedPageMeta(metaRaw);
      if (decoded._tag === "Some" && decoded.value.relayUrl) {
        relayUrlBySlug.set(slug, decoded.value.relayUrl);
      }
    }
  });
  yield* hydrateRelayUrls();

  const normalizedRelayUrl = options.relayUrl?.trim().replace(/\/+$/u, "") || null;

  const syncRelayPublish = Effect.fn("OpenBot.dashboardPagesRelayPublish")(function* (
    slug: string,
    title: string,
    html: string,
    isProtected: boolean,
  ): Effect.fn.Return<string | null> {
    if (!normalizedRelayUrl) return null;
    const token = options.relayAuthToken?.()?.trim() || null;
    if (!token) return null;
    const request = HttpClientRequest.post(`${normalizedRelayUrl}/v1/openbot/pages`).pipe(
      HttpClientRequest.setHeader("content-type", "application/json"),
      HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
      HttpClientRequest.bodyText(
        encodeRelayPublishPayload({ slug, title, html, protected: isProtected }),
        "application/json",
      ),
    );
    return yield* Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.execute(request);
      if (response.status < 200 || response.status >= 300) return null;
      const text = yield* response.text;
      const parsed = decodeRelayPublishResponse(text);
      if (Option.isSome(parsed) && parsed.value.url?.trim()) {
        return parsed.value.url.trim();
      }
      return `${normalizedRelayUrl}/pages/${encodeURIComponent(slug)}`;
    }).pipe(
      Effect.timeoutOption(Duration.millis(RELAY_TIMEOUT_MS)),
      Effect.map((opt) => Option.getOrElse(opt, () => null)),
      Effect.provide(FetchHttpClient.layer),
      Effect.orElseSucceed(() => null as string | null),
    );
  });

  const syncRelayDelete = Effect.fn("OpenBot.dashboardPagesRelayDelete")(function* (slug: string) {
    if (!normalizedRelayUrl) return;
    const token = options.relayAuthToken?.()?.trim() || null;
    if (!token) return;
    const request = HttpClientRequest.delete(
      `${normalizedRelayUrl}/v1/openbot/pages/${encodeURIComponent(slug)}`,
    ).pipe(HttpClientRequest.setHeader("authorization", `Bearer ${token}`));
    yield* Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      yield* client.execute(request);
    }).pipe(
      Effect.timeoutOption(Duration.millis(RELAY_TIMEOUT_MS)),
      Effect.provide(FetchHttpClient.layer),
      Effect.ignore,
    );
  });

  const removePublishedSlug = Effect.fn("OpenBot.dashboardPagesRemovePublishedSlug")(function* (
    slug: string,
  ) {
    relayUrlBySlug.delete(slug);
    if (SLUG_PATTERN.test(slug)) {
      yield* fs
        .remove(path.join(publishedDir, slug), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
    yield* syncRelayDelete(slug);
  });

  const toPublishError = (cause: unknown) =>
    new LocalDashboardPagePublishFailure({ cause }) as unknown as Effect.Error<
      ReturnType<DashboardPagePublishing["publish"]>
    >;

  const publishLock = Semaphore.makeUnsafe(1);

  const isDashboardPagePasswordValid = (password: string): boolean => {
    const normalized = password.normalize("NFC");
    if (normalized.trim().length === 0) return false;
    if (/[\r\n]/u.test(normalized)) return false;
    const length = [...normalized].length;
    return length >= 8 && length <= 128;
  };

  const localPublish = Effect.fn("OpenBot.dashboardPagesLocalPublish")(function* (
    pageId: string,
    password?: string | null,
    expectedUpdatedAt?: string,
    expectedPublishedAt?: string | null,
  ) {
    const page = store.getSnapshot().pages.find((candidate) => candidate.id === pageId);
    if (!page) {
      return yield* toPublishError(new DashboardPageChangeRefused("unknown-page"));
    }
    const previous = page.published;
    if (
      (expectedUpdatedAt !== undefined && expectedUpdatedAt !== page.updatedAt) ||
      (expectedPublishedAt !== undefined && expectedPublishedAt !== (previous?.publishedAt ?? null))
    ) {
      return yield* toPublishError(new DashboardPageChangeRefused("changed"));
    }

    let access = previous?.access;
    if (password === null) {
      access = undefined;
    } else if (password !== undefined) {
      if (!isDashboardPagePasswordValid(password)) {
        return yield* toPublishError(new DashboardPageChangeRefused("content"));
      }
      const normalizedPassword = password.normalize("NFC");
      access = yield* Effect.tryPromise({
        try: () => createDashboardPageProtection(normalizedPassword),
        catch: toPublishError,
      });
    }

    const existingSlug =
      previous?.siteId && SLUG_PATTERN.test(previous.siteId) ? previous.siteId : null;
    const suffix = yield* random.uuidV4();
    const slug = existingSlug ?? makeSlugFromTitle(page.title, suffix);
    const rendered = renderPublishedPage(page, options.redact);
    const html = rendered.html;
    const contentHash = protectedContentHash(rendered.contentHash, access);
    if (
      existingSlug &&
      previous &&
      previous.contentHash === contentHash &&
      password === undefined &&
      (yield* fs
        .exists(path.join(publishedDir, slug, "index.html"))
        .pipe(Effect.orElseSucceed(() => false)))
    ) {
      if (previous.pageUpdatedAt !== page.updatedAt) {
        yield* store
          .mutate({
            type: "set-publication",
            pageId: page.id,
            publication: {
              ...previous,
              pageUpdatedAt: page.updatedAt,
            },
          })
          .pipe(Effect.asVoid, Effect.mapError(toPublishError));
      }
      return;
    }
    const relayHtml = access ? protectedDashboardPageHtml(html, access) : html;
    const relayTitle = access ? DASHBOARD_PAGE_PROTECTED_TITLE : rendered.title;

    const slugDir = path.join(publishedDir, slug);
    yield* fs.makeDirectory(slugDir, { recursive: true }).pipe(Effect.mapError(toPublishError));
    yield* fs
      .writeFileString(path.join(slugDir, "index.html"), html)
      .pipe(Effect.mapError(toPublishError));

    const relayPublicUrl = yield* syncRelayPublish(
      slug,
      relayTitle,
      relayHtml,
      access !== undefined,
    );
    if (relayPublicUrl) {
      relayUrlBySlug.set(slug, relayPublicUrl);
    } else {
      relayUrlBySlug.delete(slug);
    }

    yield* fs
      .writeFileString(
        path.join(slugDir, "meta.json"),
        encodePublishedPageMeta({ slug, pageId: page.id, relayUrl: relayPublicUrl }),
      )
      .pipe(Effect.mapError(toPublishError));

    const now = yield* DateTime.now;
    yield* store
      .mutate({
        type: "set-publication",
        pageId: page.id,
        publication: {
          siteId: slug,
          hostname: `${slug}.local`,
          publicUrl: `${LOCAL_ARTIFACT_URL_PREFIX}${slug}`,
          contentHash,
          publishedAt: DateTime.formatIso(now),
          expiresAt: null,
          pageUpdatedAt: page.updatedAt,
          ...(access === undefined ? {} : { access }),
        },
      })
      .pipe(Effect.asVoid, Effect.mapError(toPublishError));
  }, publishLock.withPermit);

  const localUnpublish = Effect.fn("OpenBot.dashboardPagesLocalUnpublish")(function* (
    pageId: string,
  ) {
    const page = store.getSnapshot().pages.find((candidate) => candidate.id === pageId);
    if (!page) {
      return yield* toPublishError(new DashboardPageChangeRefused("unknown-page"));
    }
    if (!page.published) return;
    const slug = page.published.siteId;
    yield* removePublishedSlug(slug);
    yield* store
      .mutate({ type: "set-publication", pageId, publication: null })
      .pipe(Effect.asVoid, Effect.mapError(toPublishError));
  }, publishLock.withPermit);

  const localRemove = Effect.fn("OpenBot.dashboardPagesLocalRemove")(function* (pageId: string) {
    const page = store.getSnapshot().pages.find((candidate) => candidate.id === pageId);
    if (page?.published) {
      yield* removePublishedSlug(page.published.siteId);
    }
    return yield* store.mutate({ type: "remove", pageId }).pipe(Effect.mapError(toPublishError));
  }, publishLock.withPermit);

  const localPublisher: DashboardPagePublishing = {
    canPublish: () => true,
    publish: localPublish,
    unpublish: localUnpublish,
    remove: localRemove,
  };

  let routinesProvider: DashboardPageRoutines = options.routines ?? (() => []);
  const service = new DashboardPagesService(store);
  service.bindRoutines((agentId) => routinesProvider(agentId));
  service.bindPublishing(options.publishing ?? localPublisher);

  if (options.changed) {
    store.onChanged(options.changed);
  }

  const formatPublicUrl = (rawUrl: string | undefined): string | undefined => {
    if (!rawUrl || !rawUrl.startsWith(LOCAL_ARTIFACT_URL_PREFIX)) return rawUrl;
    const slug = rawUrl.slice(LOCAL_ARTIFACT_URL_PREFIX.length);
    if (!SLUG_PATTERN.test(slug)) return rawUrl;
    return relayUrlBySlug.get(slug) ?? `${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/${slug}`;
  };

  const formatList = (raw: OpenBotDashboardPageList): OpenBotDashboardPageList => ({
    ...raw,
    pages: raw.pages.map((entry) => {
      const publicUrl = formatPublicUrl(entry.publicUrl);
      return publicUrl === entry.publicUrl
        ? entry
        : { ...entry, ...(publicUrl === undefined ? {} : { publicUrl }) };
    }),
  });

  const formatPage = (raw: OpenBotDashboardPage | null): OpenBotDashboardPage | null => {
    if (!raw) return null;
    const publicUrl = formatPublicUrl(raw.publicUrl);
    return publicUrl === raw.publicUrl
      ? raw
      : { ...raw, ...(publicUrl === undefined ? {} : { publicUrl }) };
  };

  const list = (listOptions?: DashboardPageListOptions): OpenBotDashboardPageList =>
    formatList(service.list(listOptions));

  const read = (pageId: string, keep?: (agentId: string) => boolean): OpenBotDashboardPage | null =>
    formatPage(service.read(pageId, keep));

  const handlePublishedPageRequest = Effect.fn("OpenBot.dashboardPagesHandleHttp")(function* (
    rawSlug: string,
    input: {
      readonly method?: string | undefined;
      readonly cookieHeader?: string | undefined;
      readonly contentType?: string | undefined;
      readonly body?: string | undefined;
      readonly secure?: boolean | undefined;
    },
  ): Effect.fn.Return<PublishedPageResponseData> {
    const slug = rawSlug.trim().toLowerCase();
    if (!SLUG_PATTERN.test(slug)) {
      return {
        status: 404,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
        body: "Not found",
      };
    }

    const page = store
      .getSnapshot()
      .pages.find((candidate) => candidate.published?.siteId === slug);
    const publication = page?.published;
    if (!page || !publication) {
      return {
        status: 404,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
        body: "Published page not found",
      };
    }

    const method = (input.method ?? "GET").toUpperCase();
    const access = publication.access;

    if (access) {
      const cookieName = authCookieNameForSlug(slug);
      const expectedToken = yield* Effect.tryPromise({
        try: () => computeAuthCookieToken(slug, access),
        catch: () => "",
      }).pipe(Effect.orElseSucceed(() => ""));

      if (method === "POST") {
        const submitted = extractPasswordFromBody(input.body ?? "", input.contentType);
        const saltBytes = fromBase64(access.salt);
        const expectedKeyBytes = fromBase64(access.key);
        const derivedBytes = yield* Effect.tryPromise({
          try: () => derivePasswordKey(submitted, saltBytes),
          catch: () => new Uint8Array(0),
        }).pipe(Effect.orElseSucceed(() => new Uint8Array(0)));

        if (submitted.length > 0 && constantTimeEqual(derivedBytes, expectedKeyBytes)) {
          const location = `${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/${encodeURIComponent(slug)}`;
          return {
            status: 303,
            headers: {
              location,
              "set-cookie": `${cookieName}=${expectedToken}; Path=${location}; HttpOnly; SameSite=Lax; Max-Age=86400${input.secure ? "; Secure" : ""}`,
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
            body: "",
          };
        }

        return {
          status: 401,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "content-security-policy": PASSWORD_GATE_CSP,
          },
          body: renderPasswordGateHtml(slug, "Incorrect password. Please try again."),
        };
      }

      const providedToken = parseCookieValue(input.cookieHeader, cookieName);
      const authorized =
        providedToken !== undefined &&
        expectedToken.length > 0 &&
        constantTimeEqual(
          new TextEncoder().encode(providedToken),
          new TextEncoder().encode(expectedToken),
        );
      if (!authorized) {
        return {
          status: 401,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "content-security-policy": PASSWORD_GATE_CSP,
          },
          body: renderPasswordGateHtml(slug),
        };
      }
    }

    const htmlPath = path.join(publishedDir, slug, "index.html");
    const html = yield* fs
      .readFileString(htmlPath)
      .pipe(Effect.orElseSucceed(() => renderPublishedPage(page, options.redact).html));

    return {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": access ? "private, no-store" : "public, max-age=60",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": PUBLISHED_PAGE_CSP,
      },
      body: html,
    };
  });

  const servePublishedPage = Effect.fn("OpenBot.dashboardPagesServeHttp")(function* (
    slug: string,
    req: PublishedPageHttpRequest,
    res: PublishedPageHttpResponse,
  ): Effect.fn.Return<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const body =
      method === "POST"
        ? yield* Effect.tryPromise({
            try: () => readRequestBody(req),
            catch: () => "",
          }).pipe(Effect.orElseSucceed(() => ""))
        : undefined;
    const forwardedProto = headerValue(req.headers, "x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    const response = yield* handlePublishedPageRequest(slug, {
      method,
      cookieHeader: headerValue(req.headers, "cookie"),
      contentType: headerValue(req.headers, "content-type"),
      body,
      secure: forwardedProto === "https",
    });
    res.statusCode = response.status;
    for (const [name, value] of Object.entries(response.headers)) {
      res.setHeader(name, value);
    }
    res.end(response.body);
  });

  const action = Effect.fn("OpenBot.dashboardPagesAction")(function* (
    input: OpenBotDashboardPageAction,
    listOptions?: DashboardPageListOptions,
  ): Effect.fn.Return<OpenBotDashboardPageResult, OpenBotChannelError> {
    switch (input._tag) {
      case "read": {
        return { _tag: "page", page: read(input.pageId, listOptions?.keep) };
      }
      case "create": {
        if (input.markdown !== undefined && input.html !== undefined) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Give markdown or html, not both.",
          });
        }
        if (input.markdown === undefined && input.html === undefined) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "A new dashboard page needs markdown or html content.",
          });
        }
        const pageId = input.pageId ?? (yield* random.uuidV4());
        yield* store
          .mutate({
            type: "write",
            page: {
              id: pageId,
              agentId: input.agentId,
              title: input.title,
              ...(input.markdown === undefined ? {} : { markdown: input.markdown }),
              ...(input.html === undefined ? {} : { html: input.html }),
              ...(input.icon === undefined ? {} : { icon: input.icon }),
              ...(input.sources === undefined ? {} : { sources: [...input.sources] }),
              ...(input.routineId === undefined ? {} : { routineId: input.routineId }),
            },
          })
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "saved", pageId, list: list(listOptions) };
      }
      case "update": {
        if (input.markdown !== undefined && input.html !== undefined) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Give markdown or html, not both.",
          });
        }
        const existing = store.getSnapshot().pages.find((page) => page.id === input.pageId);
        if (!existing) {
          return yield* new OpenBotChannelError({
            reason: "not-found",
            message: `Unknown dashboard page: ${input.pageId}.`,
          });
        }
        const agentId = input.agentId ?? existing.agentId;
        const hasContentUpdate = input.markdown !== undefined || input.html !== undefined;
        const content =
          input.html !== undefined
            ? { html: input.html }
            : input.markdown !== undefined
              ? { markdown: input.markdown }
              : existing.html !== undefined
                ? { html: existing.html }
                : { markdown: existing.markdown ?? "" };
        yield* store
          .mutate({
            type: "write",
            edit: {
              title: input.title !== undefined,
              content: hasContentUpdate,
            },
            page: {
              id: input.pageId,
              agentId,
              title: input.title ?? existing.title,
              ...content,
              ...(input.icon === undefined ? {} : { icon: input.icon }),
              ...(input.sources === undefined ? {} : { sources: [...input.sources] }),
              ...(input.routineId === undefined ? {} : { routineId: input.routineId }),
            },
          })
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "saved", pageId: input.pageId, list: list(listOptions) };
      }
      case "delete": {
        const next = yield* service
          .change({ type: "remove", pageId: input.pageId }, undefined, listOptions)
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: formatList(next) };
      }
      case "setMain": {
        const next = yield* service
          .change({ type: "set-main", pageId: input.pageId }, undefined, listOptions)
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: formatList(next) };
      }
      case "setIcon": {
        const next = yield* service
          .change(
            { type: "set-icon", pageId: input.pageId, icon: input.icon },
            undefined,
            listOptions,
          )
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: formatList(next) };
      }
      case "publish": {
        const next = yield* service
          .change(
            {
              type: "publish",
              pageId: input.pageId,
              ...(input.password === undefined ? {} : { password: input.password }),
              ...(input.expectedUpdatedAt === undefined
                ? {}
                : { expectedUpdatedAt: input.expectedUpdatedAt }),
              ...(input.expectedPublishedAt === undefined
                ? {}
                : { expectedPublishedAt: input.expectedPublishedAt }),
            },
            undefined,
            listOptions,
          )
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: formatList(next) };
      }
      case "unpublish": {
        const next = yield* service
          .change({ type: "unpublish", pageId: input.pageId }, undefined, listOptions)
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: formatList(next) };
      }
      case "setProtection": {
        const next = yield* service
          .change(
            {
              type: "publish",
              pageId: input.pageId,
              password: input.password,
              ...(input.expectedUpdatedAt === undefined
                ? {}
                : { expectedUpdatedAt: input.expectedUpdatedAt }),
              ...(input.expectedPublishedAt === undefined
                ? {}
                : { expectedPublishedAt: input.expectedPublishedAt }),
            },
            undefined,
            listOptions,
          )
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: formatList(next) };
      }
    }
  });

  const removeAgent = Effect.fn("OpenBot.dashboardPagesRemoveAgent")(function* (
    agentId: string,
  ): Effect.fn.Return<OpenBotDashboardPageList, OpenBotChannelError> {
    const slugsToRemove = store
      .getSnapshot()
      .pages.filter((page) => page.agentId === agentId && page.published?.siteId)
      .map((page) => page.published!.siteId);
    for (const slug of slugsToRemove) {
      yield* removePublishedSlug(slug);
    }
    const next = yield* service.removeAgent(agentId).pipe(Effect.mapError(dashboardPageFailure));
    return formatList(next);
  });

  const reconcileAgents = Effect.fn("OpenBot.dashboardPagesReconcileAgents")(function* (
    agentIds: Pick<ReadonlySet<string>, "has">,
  ): Effect.fn.Return<OpenBotDashboardPageList, OpenBotChannelError> {
    const orphanedSlugs = store
      .getSnapshot()
      .pages.filter((page) => !agentIds.has(page.agentId) && page.published?.siteId)
      .map((page) => page.published!.siteId);
    for (const slug of orphanedSlugs) {
      yield* removePublishedSlug(slug);
    }
    yield* store.reconcileAgents(agentIds).pipe(Effect.mapError(dashboardPageFailure));
    return list();
  });

  const formatRawArtifactUrls = (text: string): string =>
    text.replaceAll(
      new RegExp(
        `${LOCAL_ARTIFACT_URL_PREFIX.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}([a-z0-9-]+)`,
        "gu",
      ),
      (match, slug: string) =>
        SLUG_PATTERN.test(slug)
          ? (relayUrlBySlug.get(slug) ?? `${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/${slug}`)
          : match,
    );

  const runTool = Effect.fn("OpenBot.dashboardPagesRunTool")(function* (
    agentId: string,
    rawArgs: unknown,
    access?: DashboardPageToolAccess,
  ): Effect.fn.Return<DashboardPageToolResponse, OpenBotChannelError> {
    const parsed = dashboardPageToolSchema.safeParse(rawArgs);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((issue) => issue.message).join("; ");
      return invalidToolArgsResponse(detail || "Invalid dashboard_page arguments.");
    }
    const freshId = yield* random.uuidV4();
    const mergedAccess: DashboardPageToolAccess = {
      ...(options.onSaved === undefined ? {} : { onSaved: options.onSaved }),
      ...(options.mayPublish === undefined ? {} : { mayPublish: options.mayPublish }),
      ...(options.visible === undefined ? {} : { visible: options.visible }),
      ...(options.redact === undefined ? {} : { redact: options.redact }),
      ...access,
    };
    const response = yield* runDashboardPageTool(
      service.forAgents(),
      agentId,
      parsed.data,
      routinesProvider(agentId),
      () => freshId,
      mergedAccess,
    ).pipe(Effect.mapError(dashboardPageFailure));
    return {
      ...response,
      contentItems: response.contentItems.map((item) =>
        item.type === "inputText" ? { ...item, text: formatRawArtifactUrls(item.text) } : item,
      ),
    };
  });

  return {
    store,
    service,
    toolName: DASHBOARD_PAGE_TOOL_NAME,
    toolSchema: dashboardPageToolSchema,
    toolDescription: DASHBOARD_PAGE_TOOL_DESCRIPTION,
    bindRoutines: (routines: DashboardPageRoutines) => {
      routinesProvider = routines;
    },
    bindPublishing: (publishing: DashboardPagePublishing) => {
      service.bindPublishing(publishing);
    },
    list,
    read,
    action,
    removeAgent,
    reconcileAgents,
    runTool,
    handlePublishedPageRequest,
    servePublishedPage,
  };
});

export type BotDashboardPages = Effect.Success<ReturnType<typeof makeBotDashboardPages>>;
