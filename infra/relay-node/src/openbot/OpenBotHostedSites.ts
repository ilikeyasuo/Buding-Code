import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { OpenBotAuth, type OpenBotPrincipal } from "./OpenBotAuth.ts";
import {
  errorResponse,
  isRecord,
  jsonResponse,
  readJsonBody,
  requestedOrgId,
} from "./OpenBotJson.ts";
import {
  type OpenBotHostedSiteRow,
  type OpenBotSiteVisibility,
  OpenBotStore,
} from "./OpenBotStore.ts";

const SITE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const MAX_SITE_BODY_BYTES = 16 * 1024 * 1024;
const MAX_SITE_FILES = 200;

const SITE_SANDBOX_CSP =
  "sandbox allow-scripts allow-forms; default-src 'self' data: blob: 'unsafe-inline'; frame-ancestors 'none'";

const SiteFileSchema = Schema.Struct({
  contentBase64: Schema.String,
  contentType: Schema.optional(Schema.String),
});

const PublishSiteBody = Schema.Struct({
  slug: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  description: Schema.optional(Schema.String),
  botId: Schema.optional(Schema.NullOr(Schema.String)),
  orgId: Schema.optional(Schema.NullOr(Schema.String)),
  visibility: Schema.optional(Schema.Literals(["public", "org", "private"])),
  files: Schema.Record(Schema.String, SiteFileSchema),
});
const decodePublishSiteBody = Schema.decodeUnknownEffect(PublishSiteBody);

interface StoredSiteFile {
  readonly contentBase64: string;
  readonly contentType: string;
}

function inferContentType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs"))
    return "application/javascript; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".txt") || lower.endsWith(".md")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".woff2")) return "font/woff2";
  return "application/octet-stream";
}

/**
 * Normalizes and validates a relative hosted-site file path.
 * Rejects absolute paths, backslashes, null bytes, and any `.` or `..` segment.
 */
export function normalizeSiteAssetPath(rawPath: string): string | null {
  if (rawPath.includes("\0") || rawPath.includes("\\")) return null;
  if (rawPath === "" || rawPath === "/") return "index.html";
  if (rawPath.startsWith("/")) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.startsWith("/")) {
    return null;
  }

  const trimmed = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const segments = trimmed.split("/");
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") return null;
  }
  return segments.join("/");
}

/**
 * Extracts the raw subpath after `/sites/:slug` from `originalUrl` before any
 * URL normalization can collapse `..` segments.
 */
function extractRawSubpath(originalUrl: string, slug: string): string | null {
  const withoutOrigin = originalUrl.replace(/^https?:\/\/[^/?#]+/iu, "");
  const pathOnly = withoutOrigin.split(/[?#]/u, 1)[0] ?? "";
  const prefix = `/sites/${slug}`;
  if (pathOnly === prefix || pathOnly === `${prefix}/`) {
    return "";
  }
  if (!pathOnly.startsWith(`${prefix}/`)) {
    return null;
  }
  return pathOnly.slice(prefix.length + 1);
}

function readStoredSiteFile(
  files: Readonly<Record<string, unknown>>,
  path: string,
): StoredSiteFile | null {
  const entry = files[path];
  if (!isRecord(entry) || typeof entry.contentBase64 !== "string") return null;
  const contentType =
    typeof entry.contentType === "string" && entry.contentType.trim().length > 0
      ? entry.contentType.trim()
      : inferContentType(path);
  return { contentBase64: entry.contentBase64, contentType };
}

function serializeSite(row: OpenBotHostedSiteRow, publicOrigin: string) {
  const origin = publicOrigin.replace(/\/+$/u, "");
  return {
    id: row.id,
    slug: row.slug,
    ownerSub: row.ownerSub,
    orgId: row.orgId,
    botId: row.botId,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    files: Object.keys(row.files).toSorted(),
    url: `${origin}/sites/${row.slug}/`,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class OpenBotHostedSites extends Context.Service<
  OpenBotHostedSites,
  {
    readonly list: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
      publicOrigin: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly publish: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
      publicOrigin: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly remove: (
      principal: OpenBotPrincipal,
      slug: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly serve: (
      request: HttpServerRequest.HttpServerRequest,
      slug: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/openbot/OpenBotHostedSites") {}

export const make = Effect.gen(function* () {
  const store = yield* OpenBotStore;
  const auth = yield* OpenBotAuth;
  const random = yield* SecureRandom.SecureRandom;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const list = Effect.fn("OpenBotHostedSites.list")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
    publicOrigin: string,
  ) {
    const orgId = requestedOrgId(request);
    if (orgId !== null) {
      const scope = yield* auth.resolveOrgScope(principal, orgId).pipe(Effect.result);
      if (scope._tag === "Failure") return scope.failure;
    }
    const all = yield* store.listHostedSites();
    const visible = all.filter((site) =>
      orgId !== null ? site.orgId === orgId : site.ownerSub === principal.userSub,
    );
    return jsonResponse({
      sites: visible.map((site) => serializeSite(site, publicOrigin)),
    });
  });

  const publish = Effect.fn("OpenBotHostedSites.publish")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
    publicOrigin: string,
  ) {
    const rawBody = yield* readJsonBody(request, MAX_SITE_BODY_BYTES).pipe(Effect.result);
    if (rawBody._tag === "Failure") {
      return errorResponse(rawBody.failure === "payload_too_large" ? 413 : 400, rawBody.failure);
    }
    const parsed = yield* decodePublishSiteBody(rawBody.success).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_site", "slug, title, and files are required.");
    }

    const slug = parsed.value.slug.trim().toLowerCase();
    if (!SITE_SLUG_PATTERN.test(slug)) {
      return errorResponse(
        400,
        "invalid_slug",
        "Site slug must be lowercase alphanumeric and hyphens.",
      );
    }

    const rawEntries = Object.entries(parsed.value.files);
    if (rawEntries.length === 0 || rawEntries.length > MAX_SITE_FILES) {
      return errorResponse(
        400,
        "invalid_files",
        `Site must include between 1 and ${MAX_SITE_FILES} files.`,
      );
    }

    const normalizedFiles: Record<string, StoredSiteFile> = {};
    for (const [filePath, file] of rawEntries) {
      const safePath = normalizeSiteAssetPath(filePath);
      if (safePath === null || filePath === "" || filePath.startsWith("/")) {
        return errorResponse(400, "invalid_file_path", `Unsafe site file path: ${filePath}`);
      }
      const decoded = Base64.decode(file.contentBase64);
      if (decoded._tag === "Failure") {
        return errorResponse(400, "invalid_file_content", `Invalid base64 for file: ${filePath}`);
      }
      normalizedFiles[safePath] = {
        contentBase64: file.contentBase64,
        contentType: file.contentType?.trim() || inferContentType(safePath),
      };
    }

    const orgId = parsed.value.orgId?.trim() || requestedOrgId(request);
    if (orgId !== null) {
      const scope = yield* auth.resolveOrgScope(principal, orgId).pipe(Effect.result);
      if (scope._tag === "Failure") return scope.failure;
      if (scope.success.role === "viewer") {
        return errorResponse(403, "forbidden", "Viewers cannot publish hosted sites.");
      }
    }

    const visibility: OpenBotSiteVisibility = parsed.value.visibility ?? "public";
    if (visibility === "org" && orgId === null) {
      return errorResponse(400, "org_required", "org visibility requires an orgId.");
    }

    const existing = yield* store.findHostedSiteBySlug(slug);
    if (existing !== null) {
      const canManage = yield* auth.canManageResource({
        principal,
        ownerSub: existing.ownerSub,
        resourceOrgId: existing.orgId,
      });
      if (!canManage) {
        return errorResponse(403, "forbidden", "Site slug is owned by another user.");
      }
    }

    const now = yield* nowIso;
    const row: OpenBotHostedSiteRow = {
      id: existing?.id ?? (yield* random.uuidV4()),
      slug,
      ownerSub: existing?.ownerSub ?? principal.userSub,
      orgId: orgId ?? existing?.orgId ?? null,
      botId: parsed.value.botId ?? existing?.botId ?? null,
      title: parsed.value.title.trim(),
      description: parsed.value.description?.trim() ?? "",
      visibility,
      files: normalizedFiles,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    yield* store.upsertHostedSite(row);
    return jsonResponse(serializeSite(row, publicOrigin), existing ? 200 : 201);
  });

  const remove = Effect.fn("OpenBotHostedSites.remove")(function* (
    principal: OpenBotPrincipal,
    slug: string,
  ) {
    const normalizedSlug = decodeURIComponent(slug).trim().toLowerCase();
    const existing = yield* store.findHostedSiteBySlug(normalizedSlug);
    if (existing === null) {
      return errorResponse(404, "not_found", "Hosted site not found.");
    }
    const canManage = yield* auth.canManageResource({
      principal,
      ownerSub: existing.ownerSub,
      resourceOrgId: existing.orgId,
    });
    if (!canManage) {
      return errorResponse(403, "forbidden", "Cannot delete another user's site.");
    }
    yield* store.deleteHostedSiteBySlug(existing.slug);
    return jsonResponse({ deleted: true });
  });

  const serve = Effect.fn("OpenBotHostedSites.serve")(function* (
    request: HttpServerRequest.HttpServerRequest,
    slug: string,
  ) {
    const rawSlug = slug.trim().toLowerCase();
    if (!SITE_SLUG_PATTERN.test(rawSlug)) {
      return errorResponse(404, "not_found", "Site not found.");
    }

    const rawSubpath = extractRawSubpath(request.originalUrl, slug);
    if (rawSubpath === null) {
      return errorResponse(400, "invalid_path", "Invalid site asset path.");
    }
    const assetPath = normalizeSiteAssetPath(rawSubpath);
    if (assetPath === null) {
      return errorResponse(400, "invalid_path", "Path traversal is not allowed.");
    }

    const site = yield* store.findHostedSiteBySlug(rawSlug);
    if (site === null) {
      return errorResponse(404, "not_found", "Site not found.");
    }

    if (site.visibility !== "public") {
      const principal = yield* auth.authenticate(request);
      if (principal === null) {
        return errorResponse(401, "unauthorized", "Authentication required to view this site.");
      }
      if (site.visibility === "private" && principal.userSub !== site.ownerSub) {
        return errorResponse(403, "forbidden", "This site is private.");
      }
      if (site.visibility === "org") {
        const allowed = yield* auth.canReadResource({
          principal,
          resourceOrgId: site.orgId,
          scopedOrgId: null,
        });
        if (!allowed) {
          return errorResponse(403, "forbidden", "Organization membership required.");
        }
      }
    }

    const file = readStoredSiteFile(site.files, assetPath);
    if (file === null) {
      return errorResponse(404, "not_found", "Asset not found.");
    }
    const decoded = Base64.decode(file.contentBase64);
    if (decoded._tag === "Failure") {
      return errorResponse(500, "corrupt_asset", "Hosted asset is corrupt.");
    }

    return HttpServerResponse.uint8Array(decoded.success, {
      status: 200,
      contentType: file.contentType,
      headers: {
        "content-security-policy": SITE_SANDBOX_CSP,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cache-control": site.visibility === "public" ? "public, max-age=60" : "private, no-store",
      },
    });
  });

  return OpenBotHostedSites.of({ list, publish, remove, serve });
});

export const layer = Layer.effect(OpenBotHostedSites, make);

export const layerRoutes = (publicOrigin: string) =>
  HttpRouter.use((router) =>
    Effect.gen(function* () {
      const auth = yield* OpenBotAuth;
      const sites = yield* OpenBotHostedSites;
      yield* router.add(
        "GET",
        "/v1/openbot/sites",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* auth.requireAuth(request).pipe(
            Effect.flatMap((principal) => sites.list(principal, request, publicOrigin)),
            Effect.catch(Effect.succeed),
          );
        }),
      );
      yield* router.add(
        "POST",
        "/v1/openbot/sites",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* auth.requireAuth(request).pipe(
            Effect.flatMap((principal) => sites.publish(principal, request, publicOrigin)),
            Effect.catch(Effect.succeed),
          );
        }),
      );
      yield* router.add(
        "DELETE",
        "/v1/openbot/sites/:slug",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* auth.requireAuth(request).pipe(
            Effect.flatMap((principal) => sites.remove(principal, params.slug ?? "")),
            Effect.catch(Effect.succeed),
          );
        }),
      );
      yield* router.add(
        "GET",
        "/sites/:slug",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* sites.serve(request, params.slug ?? "");
        }),
      );
      yield* router.add(
        "GET",
        "/sites/:slug/*",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* sites.serve(request, params.slug ?? "");
        }),
      );
    }),
  );
