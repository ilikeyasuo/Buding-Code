import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Zip from "effect/encoding/Zip";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { OpenBotAuth, type OpenBotPrincipal } from "./OpenBotAuth.ts";
import {
  decodeJson,
  errorResponse,
  isRecord,
  type JsonRecord,
  jsonResponse,
  readJsonBody,
  readMultipartBody,
  requestedOrgId,
  requestSearchParams,
  sha256HexWith,
  slugifyValue,
} from "./OpenBotJson.ts";
import {
  type OpenBotAgentTemplateRow,
  type OpenBotMarketplaceAgentRow,
  type OpenBotMarketplaceSkillRow,
  type OpenBotPluginRow,
  type OpenBotSkillVersionRow,
  OpenBotStore,
} from "./OpenBotStore.ts";

const SKILL_CATEGORIES = new Set([
  "productivity",
  "documents",
  "design",
  "research",
  "data-analytics",
  "automation",
  "coding",
  "other",
]);

const AVATAR_HUES = new Set([0, 30, 55, 100, 150, 185, 215, 245, 280, 320]);
const AVATAR_SEED_PATTERN = /^[a-z0-9:-]{1,128}$/u;
const SKILL_FRONTMATTER_PATTERN = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

function normalizeCategory(value: unknown): string | undefined {
  return typeof value === "string" && SKILL_CATEGORIES.has(value) ? value : undefined;
}

function normalizeSkillCategory(value: unknown): string {
  return normalizeCategory(value) ?? "other";
}

function normalizeAvatarSeed(value: unknown, fallbackId: string): string {
  if (typeof value === "string" && AVATAR_SEED_PATTERN.test(value)) return value;
  const cleaned = fallbackId
    .toLowerCase()
    .replace(/[^a-z0-9:-]+/gu, "-")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : "openbot-agent";
}

function normalizeAvatarHue(value: unknown): number | null {
  return typeof value === "number" && AVATAR_HUES.has(value) ? value : null;
}

function creatorNameFor(principal: OpenBotPrincipal, override?: unknown): string {
  if (typeof override === "string" && override.trim().length > 0) return override.trim();
  if (principal.email) return principal.email.split("@")[0] || principal.email;
  return principal.userSub;
}

function readStringField(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readBooleanField(record: JsonRecord, key: string): boolean | undefined {
  const value = record[key];
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function readArrayField(record: JsonRecord, key: string): ReadonlyArray<unknown> {
  const value = record[key];
  return Array.isArray(value) ? value : [];
}

function parseFrontmatterField(frontmatter: string, key: string): string | undefined {
  const linePattern = new RegExp(`^${key}:\\s*(.+)$`, "mu");
  const match = linePattern.exec(frontmatter);
  if (!match?.[1]) return undefined;
  const raw = match[1].trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

function parseSkillMarkdown(markdown: string): {
  readonly name?: string;
  readonly description?: string;
  readonly examplePrompt?: string;
  readonly instructions: string;
} {
  const match = SKILL_FRONTMATTER_PATTERN.exec(markdown);
  if (!match) {
    return { instructions: markdown.trim() };
  }
  const frontmatter = match[1] ?? "";
  const body = markdown.slice(match[0].length).trim();
  const name = parseFrontmatterField(frontmatter, "name");
  const description = parseFrontmatterField(frontmatter, "description");
  const examplePrompt = parseFrontmatterField(frontmatter, "examplePrompt");
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(examplePrompt ? { examplePrompt } : {}),
    instructions: body || markdown.trim(),
  };
}

interface InspectedZipSkill {
  readonly files: ReadonlyArray<string>;
  readonly name?: string;
  readonly description?: string;
  readonly examplePrompt?: string;
  readonly instructions: string;
}

const inspectSkillZip = Effect.fn("OpenBotMarketplace.inspectSkillZip")(function* (
  bytes: Uint8Array,
): Effect.fn.Return<InspectedZipSkill> {
  const entries = yield* Stream.make(bytes).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.mapEffect((entry) =>
      entry.header.type === "Directory"
        ? Effect.succeed<{ readonly path: string; readonly bytes: Uint8Array } | null>(null)
        : Stream.runCollect(entry.body).pipe(
            Effect.map((chunks) => {
              let total = 0;
              for (const chunk of chunks) total += chunk.byteLength;
              const combined = new Uint8Array(total);
              let offset = 0;
              for (const chunk of chunks) {
                combined.set(chunk, offset);
                offset += chunk.byteLength;
              }
              return { path: entry.header.path.replaceAll("\\", "/"), bytes: combined };
            }),
          ),
    ),
    Stream.runCollect,
    Effect.orElseSucceed(
      () => [] as ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array } | null>,
    ),
  );

  const fileEntries: Array<{ readonly path: string; readonly bytes: Uint8Array }> = [];
  for (const entry of entries) {
    if (entry !== null) fileEntries.push(entry);
  }
  if (fileEntries.length === 0) {
    return { files: [], instructions: "" };
  }
  const roots = new Set(fileEntries.map((entry) => entry.path.split("/")[0]));
  const wrapper =
    roots.size === 1 && fileEntries.every((entry) => entry.path.includes("/"))
      ? [...roots][0]
      : undefined;
  const normalized = fileEntries.map((entry) => ({
    path: wrapper ? entry.path.slice(wrapper.length + 1) : entry.path,
    bytes: entry.bytes,
  }));
  const files = normalized.map((entry) => entry.path).toSorted();
  const skillFile = normalized.find((entry) => entry.path === "SKILL.md");
  if (!skillFile) {
    return { files, instructions: "" };
  }
  const markdown = new TextDecoder().decode(skillFile.bytes);
  const parsed = parseSkillMarkdown(markdown);
  return { files, ...parsed };
});

const buildSkillZip = Effect.fn("OpenBotMarketplace.buildSkillZip")(function* (input: {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly extraFiles?: Readonly<Record<string, string>>;
}) {
  const escapedName = input.name.replaceAll('"', '\\"');
  const escapedDescription = input.description.replaceAll('"', '\\"');
  const markdown = `---\nname: "${escapedName}"\ndescription: "${escapedDescription}"\n---\n\n${input.instructions}\n`;
  const zipEntries = [
    Zip.file("SKILL.md", markdown, { method: "Store" }),
    ...Object.entries(input.extraFiles ?? {})
      .filter(([path]) => path !== "SKILL.md" && !path.startsWith("/") && !path.includes(".."))
      .map(([path, content]) => Zip.file(path, content, { method: "Store" })),
  ];
  const chunks = yield* Stream.fromIterable(zipEntries).pipe(
    Stream.pipeThroughChannel(Zip.encode()),
    Stream.runCollect,
    Effect.orDie,
  );
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
});

function parsePageParams(params: URLSearchParams) {
  const query = params.get("query")?.trim().toLowerCase() ?? "";
  const category = params.get("category")?.trim() ?? "";
  const featured = params.get("featured");
  const verified = params.get("verified");
  const sort = params.get("sort")?.trim() ?? "";
  const rawLimit = Number(params.get("limit") ?? "50");
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;
  const rawCursor = Number(params.get("cursor") ?? "0");
  const offset = Number.isInteger(rawCursor) && rawCursor >= 0 ? rawCursor : 0;
  return { query, category, featured, verified, sort, limit, offset };
}

function paginate<T>(items: ReadonlyArray<T>, offset: number, limit: number) {
  const slice = items.slice(offset, offset + limit);
  const nextCursor = offset + limit < items.length ? String(offset + limit) : null;
  return { items: slice, nextCursor };
}

function serializeAgentSummary(row: OpenBotMarketplaceAgentRow) {
  const skills = readArrayField(row.profile, "skills");
  const routines = readArrayField(row.profile, "routines");
  const activeRoutineCount = routines.filter(
    (routine) => isRecord(routine) && routine.active === true,
  ).length;
  return {
    id: row.id,
    ...(row.category ? { category: row.category } : {}),
    ...(row.creatorAvatarUrl !== null ? { creatorAvatarUrl: row.creatorAvatarUrl } : {}),
    name: row.name,
    title: row.title,
    description: row.description,
    creatorName: row.creatorName,
    version: row.version,
    installs: row.installs,
    featured: row.featured,
    verified: row.verified,
    avatarSeed: row.avatarSeed,
    avatarHue: row.avatarHue,
    avatarUrl: row.avatarBase64 ? `/v1/openbot/assets/agent/${encodeURIComponent(row.id)}` : null,
    skillCount: skills.length,
    routineCount: routines.length,
    activeRoutineCount,
    updatedAt: row.updatedAt,
    ...(row.orgId !== null ? { orgId: row.orgId } : {}),
  };
}

function serializeAgentDetail(row: OpenBotMarketplaceAgentRow) {
  const skills = readArrayField(row.profile, "skills");
  const routines = readArrayField(row.profile, "routines");
  return {
    ...serializeAgentSummary(row),
    versionId: row.versionId,
    pending: row.status === "pending",
    skills,
    routines,
  };
}

function serializeAgentSubmission(row: OpenBotMarketplaceAgentRow) {
  const skills = readArrayField(row.profile, "skills");
  const routines = readArrayField(row.profile, "routines");
  const activeRoutineCount = routines.filter(
    (routine) => isRecord(routine) && routine.active === true,
  ).length;
  const showCreatorAvatar = readBooleanField(row.profile, "showCreatorAvatar");
  return {
    id: row.versionId,
    agentId: row.id,
    ...(row.category ? { category: row.category } : {}),
    ...(showCreatorAvatar !== undefined ? { showCreatorAvatar } : {}),
    name: row.name,
    title: row.title,
    description: row.description,
    version: row.version,
    status: row.status,
    rejectionNote: row.rejectionNote,
    avatarSeed: row.avatarSeed,
    avatarHue: row.avatarHue,
    avatarUrl: row.avatarBase64 ? `/v1/openbot/assets/agent/${encodeURIComponent(row.id)}` : null,
    skillCount: skills.length,
    routineCount: routines.length,
    activeRoutineCount,
    createdAt: row.createdAt,
  };
}

function serializeOwnedTemplate(row: OpenBotAgentTemplateRow) {
  return {
    id: row.id,
    sourceAgentId: readStringField(row.profile, "sourceAgentId") ?? row.id,
    updatedAt: row.updatedAt,
  };
}

function serializeTemplateDetail(row: OpenBotAgentTemplateRow) {
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    description: row.description,
    avatarSeed: row.avatarSeed,
    avatarHue: row.avatarHue,
    skills: readArrayField(row.profile, "skills"),
    routines: readArrayField(row.profile, "routines"),
    avatarUrl: row.avatarBase64
      ? `/v1/openbot/assets/template/${encodeURIComponent(row.id)}`
      : null,
    creatorName: readStringField(row.profile, "creatorName") ?? row.ownerSub,
    updatedAt: row.updatedAt,
    ...(row.orgId !== null ? { orgId: row.orgId } : {}),
  };
}

function serializeSkillSummary(row: OpenBotMarketplaceSkillRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: normalizeSkillCategory(row.category),
    creatorName: row.creatorName,
    ...(row.creatorAvatarUrl !== null ? { creatorAvatarUrl: row.creatorAvatarUrl } : {}),
    version: row.version,
    installs: row.installs,
    featured: row.featured,
    verified: row.verified,
    iconUrl: row.iconBase64 ? `/v1/openbot/assets/skill/${encodeURIComponent(row.id)}` : null,
    updatedAt: row.updatedAt,
    ...(row.orgId !== null ? { orgId: row.orgId } : {}),
  };
}

function serializeSkillSubmission(row: OpenBotMarketplaceSkillRow, versionId: string) {
  return {
    id: versionId,
    skillId: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: normalizeSkillCategory(row.category),
    version: row.version,
    status: row.status,
    rejectionNote: row.rejectionNote,
    iconUrl: row.iconBase64 ? `/v1/openbot/assets/skill/${encodeURIComponent(row.id)}` : null,
    createdAt: row.createdAt,
  };
}

function serializePlugin(row: OpenBotPluginRow) {
  return {
    id: row.id,
    slug: row.slug,
    ownerSub: row.ownerSub,
    orgId: row.orgId,
    name: row.name,
    description: row.description,
    category: row.category,
    version: row.version,
    manifest: row.manifest,
    packageUrl: row.packageUrl,
    installs: row.installs,
    featured: row.featured,
    verified: row.verified,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const decodeBase64Bytes = (value: string): Uint8Array | null => {
  const result = Base64.decode(value);
  return result._tag === "Success" ? result.success : null;
};

export class OpenBotMarketplace extends Context.Service<
  OpenBotMarketplace,
  {
    readonly listAgents: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly listMyAgents: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getAgent: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getAgentListing: (
      request: HttpServerRequest.HttpServerRequest,
      agentId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly submitAgent: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly installAgent: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getAgentAsset: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;

    readonly publishTemplate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly listMyTemplates: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getTemplate: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly deleteTemplate: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getTemplateAsset: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;

    readonly listSkills: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly listMySkills: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSkillBySlug: (
      request: HttpServerRequest.HttpServerRequest,
      slug: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSkill: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSkillContent: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSkillVersion: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
      versionId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSkillVersionContent: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
      versionId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly submitSkill: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly installSkill: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSkillAsset: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;

    readonly listPlugins: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getPlugin: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly publishPlugin: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly installPlugin: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly deletePlugin: (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/openbot/OpenBotMarketplace") {}

export const make = Effect.gen(function* () {
  const store = yield* OpenBotStore;
  const auth = yield* OpenBotAuth;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const sha256Hex = (input: string | Uint8Array) => sha256HexWith(digest, input);
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const resolveReadScope = Effect.fn("OpenBotMarketplace.resolveReadScope")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principal = yield* auth.authenticate(request);
    const orgId = requestedOrgId(request);
    if (orgId === null) {
      return { principal, orgId: null as string | null };
    }
    if (principal === null) {
      return yield* Effect.fail(
        errorResponse(401, "unauthorized", "Authentication required for organization scope."),
      );
    }
    const scope = yield* auth.resolveOrgScope(principal, orgId);
    return { principal, orgId: scope.orgId };
  });

  const resolveWriteScope = Effect.fn("OpenBotMarketplace.resolveWriteScope")(function* (
    principal: OpenBotPrincipal,
    orgId: string | null,
  ) {
    if (orgId === null) return null;
    const scope = yield* auth.resolveOrgScope(principal, orgId);
    if (scope.role === "viewer") {
      return yield* Effect.fail(
        errorResponse(403, "forbidden", "Viewers cannot publish to this organization."),
      );
    }
    return scope.orgId;
  });

  const buildSkillDetail = Effect.fn("OpenBotMarketplace.buildSkillDetail")(function* (
    skill: OpenBotMarketplaceSkillRow,
    version: OpenBotSkillVersionRow,
  ) {
    const bytes = decodeBase64Bytes(version.contentBase64) ?? new Uint8Array(0);
    const inspected = yield* inspectSkillZip(bytes);
    return {
      ...serializeSkillSummary(skill),
      version: version.version,
      versionId: version.id,
      bundleSha256: version.sha256,
      files: inspected.files.length > 0 ? inspected.files : ["SKILL.md"],
      instructions: inspected.instructions,
      ...(inspected.examplePrompt ? { examplePrompt: inspected.examplePrompt } : {}),
    };
  });

  const listAgents = Effect.fn("OpenBotMarketplace.listAgents")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { orgId } = scopeResult.success;

    const params = parsePageParams(requestSearchParams(request));
    const all = yield* store.listMarketplaceAgents();
    const filtered = all
      .filter((row) => row.status === "approved")
      .filter((row) => row.orgId === null || (orgId !== null && row.orgId === orgId))
      .filter((row) => !params.category || row.category === params.category)
      .filter((row) => params.featured !== "true" || row.featured)
      .filter((row) => {
        if (params.verified === "true") return row.verified;
        if (params.verified === "false") return !row.verified;
        return true;
      })
      .filter((row) => {
        if (!params.query) return true;
        return (
          row.name.toLowerCase().includes(params.query) ||
          row.title.toLowerCase().includes(params.query) ||
          row.description.toLowerCase().includes(params.query)
        );
      });

    const sorted =
      params.sort === "installs"
        ? filtered.toSorted((left, right) => right.installs - left.installs)
        : filtered;
    const page = paginate(sorted, params.offset, params.limit);
    return jsonResponse({
      agents: page.items.map(serializeAgentSummary),
      nextCursor: page.nextCursor,
    });
  });

  const listMyAgents = Effect.fn("OpenBotMarketplace.listMyAgents")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;
    const orgId = requestedOrgId(request);
    if (orgId !== null) {
      const scope = yield* auth.resolveOrgScope(principal, orgId).pipe(Effect.result);
      if (scope._tag === "Failure") return scope.failure;
    }

    const all = yield* store.listMarketplaceAgents();
    const mine = all.filter(
      (row) => row.ownerSub === principal.userSub && (orgId === null || row.orgId === orgId),
    );
    return jsonResponse(mine.map(serializeAgentSubmission));
  });

  const getAgent = Effect.fn("OpenBotMarketplace.getAgent")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findMarketplaceAgent(decodeURIComponent(id));
    if (row === null) return errorResponse(404, "not_found", "Agent listing not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Agent listing not found.");
    return jsonResponse(serializeAgentDetail(row));
  });

  const getAgentListing = Effect.fn("OpenBotMarketplace.getAgentListing")(function* (
    request: HttpServerRequest.HttpServerRequest,
    agentId: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findMarketplaceAgentBySource(decodeURIComponent(agentId));
    if (row === null) return errorResponse(404, "not_found", "Agent listing not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Agent listing not found.");
    return jsonResponse(serializeAgentDetail(row));
  });

  const submitAgent = Effect.fn("OpenBotMarketplace.submitAgent")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;

    const isMultipart = request.headers["content-type"]?.startsWith("multipart/form-data") ?? false;
    let snapshot: JsonRecord = {};
    let category: string | undefined;
    let showCreatorAvatar: boolean | undefined;
    let listingId: string | undefined;
    let bodyOrgId: string | null = null;
    let avatarBase64: string | null = null;
    let avatarMimeType: string | null = null;
    let creatorNameOverride: unknown;
    let featured = false;
    let verified = false;

    if (isMultipart) {
      const formResult = yield* readMultipartBody(request).pipe(Effect.result);
      if (formResult._tag === "Failure") {
        return errorResponse(
          formResult.failure === "payload_too_large" ? 413 : 400,
          formResult.failure,
        );
      }
      const { fields, files } = formResult.success;
      if (fields.snapshot) {
        const parsed = yield* decodeJson(fields.snapshot).pipe(Effect.option);
        if (parsed._tag === "None" || !isRecord(parsed.value)) {
          return errorResponse(400, "invalid_snapshot", "snapshot must be a JSON object.");
        }
        snapshot = parsed.value;
      }
      category = normalizeCategory(fields.category);
      if (fields.showCreatorAvatar !== undefined) {
        showCreatorAvatar = fields.showCreatorAvatar === "true";
      }
      listingId = fields.agentId?.trim() || fields.listingId?.trim() || undefined;
      bodyOrgId = fields.orgId?.trim() || null;
      const avatar = files.avatar;
      if (avatar) {
        avatarBase64 = Base64.encode(avatar.bytes);
        avatarMimeType = avatar.contentType || "image/png";
      }
    } else {
      const rawBody = yield* readJsonBody(request).pipe(Effect.option);
      if (rawBody._tag === "None" || !isRecord(rawBody.value)) {
        return errorResponse(400, "invalid_request", "Expected JSON object or multipart body.");
      }
      const body = rawBody.value;
      snapshot = isRecord(body.snapshot) ? body.snapshot : body;
      category = normalizeCategory(body.category ?? snapshot.category);
      showCreatorAvatar = readBooleanField(body, "showCreatorAvatar");
      listingId =
        readStringField(body, "listingId")?.trim() ||
        readStringField(body, "agentId")?.trim() ||
        undefined;
      bodyOrgId = readStringField(body, "orgId")?.trim() || null;
      avatarBase64 = readStringField(body, "avatarBase64") ?? null;
      avatarMimeType =
        readStringField(body, "avatarMimeType") ?? (avatarBase64 ? "image/png" : null);
      creatorNameOverride = body.creatorName;
      featured = readBooleanField(body, "featured") ?? false;
      verified = readBooleanField(body, "verified") ?? false;
    }

    const orgId = bodyOrgId ?? requestedOrgId(request);
    const scopeResult = yield* resolveWriteScope(principal, orgId).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const resolvedOrgId = scopeResult.success;

    const name = readStringField(snapshot, "name")?.trim() ?? "";
    const title = readStringField(snapshot, "title")?.trim() ?? "";
    const description = readStringField(snapshot, "description")?.trim() ?? "";
    if (!name || !description) {
      return errorResponse(400, "invalid_agent", "name and description are required.");
    }

    const existing = listingId ? yield* store.findMarketplaceAgent(listingId) : null;
    if (existing !== null) {
      const canManage = yield* auth.canManageResource({
        principal,
        ownerSub: existing.ownerSub,
        resourceOrgId: existing.orgId,
      });
      if (!canManage) {
        return errorResponse(403, "forbidden", "Cannot update another user's listing.");
      }
    }

    const now = yield* nowIso;
    const id = existing?.id ?? (yield* random.uuidV4());
    const versionId = yield* random.uuidV4();
    const sourceAgentId =
      readStringField(snapshot, "botId") ??
      readStringField(snapshot, "agentId") ??
      readStringField(snapshot, "sourceAgentId") ??
      existing?.sourceAgentId ??
      null;
    const skills = readArrayField(snapshot, "skills");
    const routines = readArrayField(snapshot, "routines");

    const row: OpenBotMarketplaceAgentRow = {
      id,
      ownerSub: existing?.ownerSub ?? principal.userSub,
      orgId: existing ? existing.orgId : resolvedOrgId,
      sourceAgentId,
      name,
      title,
      description,
      category: category ?? existing?.category ?? null,
      creatorName: creatorNameFor(principal, creatorNameOverride),
      creatorAvatarUrl: existing?.creatorAvatarUrl ?? null,
      version: existing ? existing.version + 1 : 1,
      versionId,
      status: "approved",
      rejectionNote: null,
      installs: existing?.installs ?? 0,
      featured: existing?.featured ?? featured,
      verified: existing?.verified ?? verified,
      avatarSeed: normalizeAvatarSeed(snapshot.avatarSeed, id),
      avatarHue: normalizeAvatarHue(snapshot.avatarHue),
      avatarBase64: avatarBase64 ?? existing?.avatarBase64 ?? null,
      avatarMimeType: avatarMimeType ?? existing?.avatarMimeType ?? null,
      profile: {
        skills,
        routines,
        ...(showCreatorAvatar !== undefined ? { showCreatorAvatar } : {}),
      },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    yield* store.upsertMarketplaceAgent(row);
    return jsonResponse(serializeAgentSubmission(row), existing ? 200 : 201);
  });

  const installAgent = Effect.fn("OpenBotMarketplace.installAgent")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const decodedId = decodeURIComponent(id);
    const row = yield* store.findMarketplaceAgent(decodedId);
    if (row === null) return errorResponse(404, "not_found", "Agent listing not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Agent listing not found.");
    yield* store.incrementMarketplaceAgentInstalls(row.id);
    return jsonResponse({ installed: true });
  });

  const getAgentAsset = Effect.fn("OpenBotMarketplace.getAgentAsset")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findMarketplaceAgent(decodeURIComponent(id));
    if (row === null || row.avatarBase64 === null) {
      return errorResponse(404, "not_found", "Agent avatar not found.");
    }
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Agent avatar not found.");
    const bytes = decodeBase64Bytes(row.avatarBase64);
    if (bytes === null) return errorResponse(404, "not_found", "Agent avatar invalid.");
    return HttpServerResponse.uint8Array(bytes, {
      status: 200,
      contentType: row.avatarMimeType ?? "image/png",
      headers: { "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600" },
    });
  });

  const publishTemplate = Effect.fn("OpenBotMarketplace.publishTemplate")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;

    const isMultipart = request.headers["content-type"]?.startsWith("multipart/form-data") ?? false;
    let snapshot: JsonRecord = {};
    let sourceAgentId = "";
    let bodyOrgId: string | null = null;
    let avatarBase64: string | null = null;
    let avatarMimeType: string | null = null;

    if (isMultipart) {
      const formResult = yield* readMultipartBody(request).pipe(Effect.result);
      if (formResult._tag === "Failure") {
        return errorResponse(
          formResult.failure === "payload_too_large" ? 413 : 400,
          formResult.failure,
        );
      }
      const { fields, files } = formResult.success;
      if (fields.snapshot) {
        const parsed = yield* decodeJson(fields.snapshot).pipe(Effect.option);
        if (parsed._tag === "None" || !isRecord(parsed.value)) {
          return errorResponse(400, "invalid_snapshot", "snapshot must be a JSON object.");
        }
        snapshot = parsed.value;
      }
      sourceAgentId = fields.sourceAgentId?.trim() ?? "";
      bodyOrgId = fields.orgId?.trim() || null;
      const avatar = files.avatar;
      if (avatar) {
        avatarBase64 = Base64.encode(avatar.bytes);
        avatarMimeType = avatar.contentType || "image/png";
      }
    } else {
      const rawBody = yield* readJsonBody(request).pipe(Effect.option);
      if (rawBody._tag === "None" || !isRecord(rawBody.value)) {
        return errorResponse(400, "invalid_request", "Expected JSON object or multipart body.");
      }
      const body = rawBody.value;
      snapshot = isRecord(body.snapshot) ? body.snapshot : body;
      sourceAgentId = readStringField(body, "sourceAgentId")?.trim() ?? "";
      bodyOrgId = readStringField(body, "orgId")?.trim() || null;
      avatarBase64 = readStringField(body, "avatarBase64") ?? null;
      avatarMimeType =
        readStringField(body, "avatarMimeType") ?? (avatarBase64 ? "image/png" : null);
    }

    const orgId = bodyOrgId ?? requestedOrgId(request);
    const scopeResult = yield* resolveWriteScope(principal, orgId).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const resolvedOrgId = scopeResult.success;

    const name = readStringField(snapshot, "name")?.trim() ?? "";
    const title = readStringField(snapshot, "title")?.trim() ?? "";
    const description = readStringField(snapshot, "description")?.trim() ?? "";
    if (!name || !description) {
      return errorResponse(400, "invalid_template", "name and description are required.");
    }

    const ownedTemplates = yield* store.listAgentTemplatesByOwner(principal.userSub);
    const existing =
      sourceAgentId.length > 0
        ? (ownedTemplates.find(
            (candidate) => readStringField(candidate.profile, "sourceAgentId") === sourceAgentId,
          ) ?? null)
        : null;

    // OpenBot's template contract requires 22-char Base64Url IDs (/^[A-Za-z0-9_-]{22}$/).
    const id = existing?.id ?? Base64Url.encode(yield* random.randomBytes(16));
    const resolvedSourceAgentId = sourceAgentId || id;
    const now = yield* nowIso;

    const row: OpenBotAgentTemplateRow = {
      id,
      ownerSub: principal.userSub,
      orgId: existing ? existing.orgId : resolvedOrgId,
      name,
      title,
      description,
      avatarSeed: normalizeAvatarSeed(snapshot.avatarSeed, id),
      avatarHue: normalizeAvatarHue(snapshot.avatarHue),
      avatarBase64: avatarBase64 ?? existing?.avatarBase64 ?? null,
      avatarMimeType: avatarMimeType ?? existing?.avatarMimeType ?? null,
      profile: {
        sourceAgentId: resolvedSourceAgentId,
        creatorName: creatorNameFor(principal),
        skills: readArrayField(snapshot, "skills"),
        routines: readArrayField(snapshot, "routines"),
      },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    yield* store.upsertAgentTemplate(row);
    return jsonResponse(serializeOwnedTemplate(row), existing ? 200 : 201);
  });

  const listMyTemplates = Effect.fn("OpenBotMarketplace.listMyTemplates")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const rows = yield* store.listAgentTemplatesByOwner(principalResult.success.userSub);
    return jsonResponse(rows.map(serializeOwnedTemplate));
  });

  const getTemplate = Effect.fn("OpenBotMarketplace.getTemplate")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findAgentTemplate(decodeURIComponent(id));
    if (row === null) return errorResponse(404, "not_found", "Agent template not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Agent template not found.");
    return jsonResponse(serializeTemplateDetail(row));
  });

  const deleteTemplate = Effect.fn("OpenBotMarketplace.deleteTemplate")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;

    const decodedId = decodeURIComponent(id);
    const row = yield* store.findAgentTemplate(decodedId);
    if (row === null) return errorResponse(404, "not_found", "Agent template not found.");
    const canManage = yield* auth.canManageResource({
      principal,
      ownerSub: row.ownerSub,
      resourceOrgId: row.orgId,
    });
    if (!canManage) {
      return errorResponse(403, "forbidden", "Cannot delete another user's agent template.");
    }
    yield* store.deleteAgentTemplate(row.id);
    return jsonResponse({ deleted: true });
  });

  const getTemplateAsset = Effect.fn("OpenBotMarketplace.getTemplateAsset")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findAgentTemplate(decodeURIComponent(id));
    if (row === null || row.avatarBase64 === null) {
      return errorResponse(404, "not_found", "Template avatar not found.");
    }
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Template avatar not found.");
    const bytes = decodeBase64Bytes(row.avatarBase64);
    if (bytes === null) return errorResponse(404, "not_found", "Template avatar invalid.");
    return HttpServerResponse.uint8Array(bytes, {
      status: 200,
      contentType: row.avatarMimeType ?? "image/png",
      headers: { "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600" },
    });
  });

  const listSkills = Effect.fn("OpenBotMarketplace.listSkills")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { orgId } = scopeResult.success;

    const params = parsePageParams(requestSearchParams(request));
    const all = yield* store.listMarketplaceSkills();
    const filtered = all
      .filter((row) => row.status === "approved")
      .filter((row) => row.orgId === null || (orgId !== null && row.orgId === orgId))
      .filter((row) => !params.category || row.category === params.category)
      .filter((row) => params.featured !== "true" || row.featured)
      .filter((row) => {
        if (params.verified === "true") return row.verified;
        if (params.verified === "false") return !row.verified;
        return true;
      })
      .filter((row) => {
        if (!params.query) return true;
        return (
          row.name.toLowerCase().includes(params.query) ||
          row.slug.toLowerCase().includes(params.query) ||
          row.description.toLowerCase().includes(params.query)
        );
      });

    const sorted =
      params.sort === "installs"
        ? filtered.toSorted((left, right) => right.installs - left.installs)
        : params.sort === "name"
          ? filtered.toSorted((left, right) => left.name.localeCompare(right.name))
          : filtered;
    const page = paginate(sorted, params.offset, params.limit);
    return jsonResponse({
      skills: page.items.map(serializeSkillSummary),
      nextCursor: page.nextCursor,
    });
  });

  const listMySkills = Effect.fn("OpenBotMarketplace.listMySkills")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;
    const orgId = requestedOrgId(request);
    if (orgId !== null) {
      const scope = yield* auth.resolveOrgScope(principal, orgId).pipe(Effect.result);
      if (scope._tag === "Failure") return scope.failure;
    }

    const all = yield* store.listMarketplaceSkills();
    const mine = all.filter(
      (row) => row.ownerSub === principal.userSub && (orgId === null || row.orgId === orgId),
    );
    return jsonResponse(mine.map((row) => serializeSkillSubmission(row, row.latestVersionId)));
  });

  const getSkillBySlug = Effect.fn("OpenBotMarketplace.getSkillBySlug")(function* (
    request: HttpServerRequest.HttpServerRequest,
    slug: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const skill = yield* store.findMarketplaceSkillBySlug(decodeURIComponent(slug), orgId);
    if (skill === null) return errorResponse(404, "not_found", "Skill not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: skill.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Skill not found.");
    const version = yield* store.findSkillVersion(skill.id, skill.latestVersionId);
    if (version === null) return errorResponse(404, "not_found", "Skill version not found.");
    return jsonResponse(yield* buildSkillDetail(skill, version));
  });

  const getSkill = Effect.fn("OpenBotMarketplace.getSkill")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const skill = yield* store.findMarketplaceSkill(decodeURIComponent(id));
    if (skill === null) return errorResponse(404, "not_found", "Skill not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: skill.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Skill not found.");
    const version = yield* store.findSkillVersion(skill.id, skill.latestVersionId);
    if (version === null) return errorResponse(404, "not_found", "Skill version not found.");
    return jsonResponse(yield* buildSkillDetail(skill, version));
  });

  const getSkillVersion = Effect.fn("OpenBotMarketplace.getSkillVersion")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
    versionId: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const skill = yield* store.findMarketplaceSkill(decodeURIComponent(id));
    if (skill === null) return errorResponse(404, "not_found", "Skill not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: skill.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Skill not found.");
    const version = yield* store.findSkillVersion(skill.id, decodeURIComponent(versionId));
    if (version === null) return errorResponse(404, "not_found", "Skill version not found.");
    return jsonResponse(yield* buildSkillDetail(skill, version));
  });

  const serveSkillVersionContent = Effect.fn("OpenBotMarketplace.serveSkillVersionContent")(
    function* (
      request: HttpServerRequest.HttpServerRequest,
      id: string,
      explicitVersionId: string | null,
    ) {
      const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
      if (scopeResult._tag === "Failure") return scopeResult.failure;
      const { principal, orgId } = scopeResult.success;

      const skill = yield* store.findMarketplaceSkill(decodeURIComponent(id));
      if (skill === null) return errorResponse(404, "not_found", "Skill not found.");
      const allowed = yield* auth.canReadResource({
        principal,
        resourceOrgId: skill.orgId,
        scopedOrgId: orgId,
      });
      if (!allowed) return errorResponse(404, "not_found", "Skill not found.");
      const versionId = explicitVersionId
        ? decodeURIComponent(explicitVersionId)
        : skill.latestVersionId;
      const version = yield* store.findSkillVersion(skill.id, versionId);
      if (version === null) return errorResponse(404, "not_found", "Skill version not found.");
      const bytes = decodeBase64Bytes(version.contentBase64);
      if (bytes === null) return errorResponse(500, "corrupt_bundle", "Skill bundle invalid.");
      return HttpServerResponse.uint8Array(bytes, {
        status: 200,
        contentType: "application/zip",
        headers: {
          "x-content-type-options": "nosniff",
          "content-disposition": `attachment; filename="${skill.slug}.zip"`,
        },
      });
    },
  );

  const submitSkill = Effect.fn("OpenBotMarketplace.submitSkill")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;

    const isMultipart = request.headers["content-type"]?.startsWith("multipart/form-data") ?? false;
    let skillId: string | undefined;
    let category = "other";
    let bodyOrgId: string | null = null;
    let explicitName: string | undefined;
    let explicitSlug: string | undefined;
    let explicitDescription: string | undefined;
    let explicitInstructions: string | undefined;
    let changelog: string | null = null;
    let bundleBytes: Uint8Array | null = null;
    let iconBase64: string | null = null;
    let iconMimeType: string | null = null;
    let featured = false;
    let verified = false;

    if (isMultipart) {
      const formResult = yield* readMultipartBody(request).pipe(Effect.result);
      if (formResult._tag === "Failure") {
        return errorResponse(
          formResult.failure === "payload_too_large" ? 413 : 400,
          formResult.failure,
        );
      }
      const { fields, files } = formResult.success;
      skillId = fields.skillId?.trim() || undefined;
      category = normalizeSkillCategory(fields.category);
      bodyOrgId = fields.orgId?.trim() || null;
      explicitName = fields.name?.trim() || undefined;
      explicitSlug = fields.slug?.trim() || undefined;
      explicitDescription = fields.description?.trim() || undefined;
      changelog = fields.changelog?.trim() || null;
      if (files.bundle) {
        bundleBytes = files.bundle.bytes;
      }
      if (files.icon) {
        iconBase64 = Base64.encode(files.icon.bytes);
        iconMimeType = files.icon.contentType || "image/png";
      }
    } else {
      const rawBody = yield* readJsonBody(request).pipe(Effect.option);
      if (rawBody._tag === "None" || !isRecord(rawBody.value)) {
        return errorResponse(400, "invalid_request", "Expected JSON object or multipart body.");
      }
      const body = rawBody.value;
      skillId = readStringField(body, "skillId")?.trim() || undefined;
      category = normalizeSkillCategory(body.category);
      bodyOrgId = readStringField(body, "orgId")?.trim() || null;
      explicitName = readStringField(body, "name")?.trim() || undefined;
      explicitSlug = readStringField(body, "slug")?.trim() || undefined;
      explicitDescription = readStringField(body, "description")?.trim() || undefined;
      explicitInstructions = readStringField(body, "instructions")?.trim() || undefined;
      changelog = readStringField(body, "changelog")?.trim() || null;
      featured = readBooleanField(body, "featured") ?? false;
      verified = readBooleanField(body, "verified") ?? false;
      const contentBase64 = readStringField(body, "contentBase64");
      if (contentBase64) {
        const decoded = decodeBase64Bytes(contentBase64);
        if (decoded === null) {
          return errorResponse(400, "invalid_bundle", "contentBase64 must be valid base64.");
        }
        bundleBytes = decoded;
      }
      iconBase64 = readStringField(body, "iconBase64") ?? null;
      iconMimeType = readStringField(body, "iconMimeType") ?? (iconBase64 ? "image/png" : null);
    }

    const orgId = bodyOrgId ?? requestedOrgId(request);
    const scopeResult = yield* resolveWriteScope(principal, orgId).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const resolvedOrgId = scopeResult.success;

    const inspected = bundleBytes ? yield* inspectSkillZip(bundleBytes) : null;
    const name = explicitName ?? inspected?.name ?? "";
    const description = explicitDescription ?? inspected?.description ?? "";
    if (!name || !description) {
      return errorResponse(
        400,
        "invalid_skill",
        "Skill name and description are required (via fields or SKILL.md frontmatter).",
      );
    }
    const slug = slugifyValue(explicitSlug ?? name, "skill");
    if (bundleBytes === null) {
      bundleBytes = yield* buildSkillZip({
        name,
        description,
        instructions: explicitInstructions ?? description,
      });
    }

    const existing = skillId ? yield* store.findMarketplaceSkill(skillId) : null;
    if (existing !== null) {
      const canManage = yield* auth.canManageResource({
        principal,
        ownerSub: existing.ownerSub,
        resourceOrgId: existing.orgId,
      });
      if (!canManage) {
        return errorResponse(403, "forbidden", "Cannot update another user's skill.");
      }
    }

    const now = yield* nowIso;
    const id = existing?.id ?? (yield* random.uuidV4());
    const versionNumber = existing ? existing.version + 1 : 1;
    const versionId = yield* random.uuidV4();
    const sha256 = yield* sha256Hex(bundleBytes);
    const contentBase64 = Base64.encode(bundleBytes);

    const skillRow: OpenBotMarketplaceSkillRow = {
      id,
      slug,
      ownerSub: existing?.ownerSub ?? principal.userSub,
      orgId: existing ? existing.orgId : resolvedOrgId,
      name,
      description,
      category,
      creatorName: creatorNameFor(principal),
      creatorAvatarUrl: existing?.creatorAvatarUrl ?? null,
      version: versionNumber,
      latestVersionId: versionId,
      status: "approved",
      rejectionNote: null,
      installs: existing?.installs ?? 0,
      featured: existing?.featured ?? featured,
      verified: existing?.verified ?? verified,
      iconBase64: iconBase64 ?? existing?.iconBase64 ?? null,
      iconMimeType: iconMimeType ?? existing?.iconMimeType ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const versionRow: OpenBotSkillVersionRow = {
      id: versionId,
      skillId: id,
      version: versionNumber,
      changelog,
      contentBase64,
      sha256,
      createdAt: now,
    };

    yield* store.upsertMarketplaceSkill({ skill: skillRow, version: versionRow });
    return jsonResponse(serializeSkillSubmission(skillRow, versionId), existing ? 200 : 201);
  });

  const installSkill = Effect.fn("OpenBotMarketplace.installSkill")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const skill = yield* store.findMarketplaceSkill(decodeURIComponent(id));
    if (skill === null) return errorResponse(404, "not_found", "Skill not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: skill.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Skill not found.");
    yield* store.incrementMarketplaceSkillInstalls(skill.id);
    return jsonResponse({ installed: true });
  });

  const getSkillAsset = Effect.fn("OpenBotMarketplace.getSkillAsset")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findMarketplaceSkill(decodeURIComponent(id));
    if (row === null || row.iconBase64 === null) {
      return errorResponse(404, "not_found", "Skill icon not found.");
    }
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Skill icon not found.");
    const bytes = decodeBase64Bytes(row.iconBase64);
    if (bytes === null) return errorResponse(404, "not_found", "Skill icon invalid.");
    return HttpServerResponse.uint8Array(bytes, {
      status: 200,
      contentType: row.iconMimeType ?? "image/png",
      headers: { "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600" },
    });
  });

  const listPlugins = Effect.fn("OpenBotMarketplace.listPlugins")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { orgId } = scopeResult.success;

    const params = parsePageParams(requestSearchParams(request));
    const all = yield* store.listPlugins();
    const filtered = all
      .filter((row) => row.orgId === null || (orgId !== null && row.orgId === orgId))
      .filter((row) => !params.category || row.category === params.category)
      .filter((row) => params.featured !== "true" || row.featured)
      .filter((row) => {
        if (params.verified === "true") return row.verified;
        if (params.verified === "false") return !row.verified;
        return true;
      })
      .filter((row) => {
        if (!params.query) return true;
        return (
          row.name.toLowerCase().includes(params.query) ||
          row.slug.toLowerCase().includes(params.query) ||
          row.description.toLowerCase().includes(params.query)
        );
      });
    const page = paginate(filtered, params.offset, params.limit);
    return jsonResponse({
      plugins: page.items.map(serializePlugin),
      nextCursor: page.nextCursor,
    });
  });

  const getPlugin = Effect.fn("OpenBotMarketplace.getPlugin")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findPlugin(decodeURIComponent(id));
    if (row === null) return errorResponse(404, "not_found", "Plugin not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Plugin not found.");
    return jsonResponse(serializePlugin(row));
  });

  const publishPlugin = Effect.fn("OpenBotMarketplace.publishPlugin")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;

    const rawBody = yield* readJsonBody(request).pipe(Effect.option);
    if (rawBody._tag === "None" || !isRecord(rawBody.value)) {
      return errorResponse(400, "invalid_request", "Expected JSON object.");
    }
    const body = rawBody.value;
    const name = readStringField(body, "name")?.trim() ?? "";
    const description = readStringField(body, "description")?.trim() ?? "";
    const version = readStringField(body, "version")?.trim() ?? "1.0.0";
    if (!name || !description) {
      return errorResponse(400, "invalid_plugin", "name and description are required.");
    }

    const orgId = readStringField(body, "orgId")?.trim() || requestedOrgId(request);
    const scopeResult = yield* resolveWriteScope(principal, orgId).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const resolvedOrgId = scopeResult.success;

    const existingId = readStringField(body, "id")?.trim();
    const existing = existingId ? yield* store.findPlugin(existingId) : null;
    if (existing !== null) {
      const canManage = yield* auth.canManageResource({
        principal,
        ownerSub: existing.ownerSub,
        resourceOrgId: existing.orgId,
      });
      if (!canManage) {
        return errorResponse(403, "forbidden", "Cannot update another user's plugin.");
      }
    }

    const now = yield* nowIso;
    const id = existing?.id ?? (yield* random.uuidV4());
    const row: OpenBotPluginRow = {
      id,
      slug: slugifyValue(readStringField(body, "slug") ?? name, "plugin"),
      ownerSub: existing?.ownerSub ?? principal.userSub,
      orgId: existing ? existing.orgId : resolvedOrgId,
      name,
      description,
      category: normalizeSkillCategory(body.category),
      version,
      manifest: isRecord(body.manifest) ? body.manifest : {},
      packageUrl: readStringField(body, "packageUrl") ?? null,
      installs: existing?.installs ?? 0,
      featured: readBooleanField(body, "featured") ?? existing?.featured ?? false,
      verified: readBooleanField(body, "verified") ?? existing?.verified ?? false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    yield* store.upsertPlugin(row);
    return jsonResponse(serializePlugin(row), existing ? 200 : 201);
  });

  const installPlugin = Effect.fn("OpenBotMarketplace.installPlugin")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const scopeResult = yield* resolveReadScope(request).pipe(Effect.result);
    if (scopeResult._tag === "Failure") return scopeResult.failure;
    const { principal, orgId } = scopeResult.success;

    const row = yield* store.findPlugin(decodeURIComponent(id));
    if (row === null) return errorResponse(404, "not_found", "Plugin not found.");
    const allowed = yield* auth.canReadResource({
      principal,
      resourceOrgId: row.orgId,
      scopedOrgId: orgId,
    });
    if (!allowed) return errorResponse(404, "not_found", "Plugin not found.");
    const installs = yield* store.incrementPluginInstalls(row.id);
    return jsonResponse({ installed: true, installs: installs ?? row.installs + 1 });
  });

  const deletePlugin = Effect.fn("OpenBotMarketplace.deletePlugin")(function* (
    request: HttpServerRequest.HttpServerRequest,
    id: string,
  ) {
    const principalResult = yield* auth.requireAuth(request).pipe(Effect.result);
    if (principalResult._tag === "Failure") return principalResult.failure;
    const principal = principalResult.success;

    const row = yield* store.findPlugin(decodeURIComponent(id));
    if (row === null) return errorResponse(404, "not_found", "Plugin not found.");
    const canManage = yield* auth.canManageResource({
      principal,
      ownerSub: row.ownerSub,
      resourceOrgId: row.orgId,
    });
    if (!canManage) {
      return errorResponse(403, "forbidden", "Cannot delete another user's plugin.");
    }
    yield* store.deletePlugin(row.id);
    return jsonResponse({ deleted: true });
  });

  return OpenBotMarketplace.of({
    listAgents,
    listMyAgents,
    getAgent,
    getAgentListing,
    submitAgent,
    installAgent,
    getAgentAsset,
    publishTemplate,
    listMyTemplates,
    getTemplate,
    deleteTemplate,
    getTemplateAsset,
    listSkills,
    listMySkills,
    getSkillBySlug,
    getSkill,
    getSkillContent: Effect.fn("OpenBotMarketplace.getSkillContent")((request, id) =>
      serveSkillVersionContent(request, id, null),
    ),
    getSkillVersion,
    getSkillVersionContent: Effect.fn("OpenBotMarketplace.getSkillVersionContent")(
      (request, id, versionId) => serveSkillVersionContent(request, id, versionId),
    ),
    submitSkill,
    installSkill,
    getSkillAsset,
    listPlugins,
    getPlugin,
    publishPlugin,
    installPlugin,
    deletePlugin,
  });
});

export const layer = Layer.effect(OpenBotMarketplace, make);

export const layerRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const marketplace = yield* OpenBotMarketplace;

    const addRequestRoute = (
      method: "GET" | "POST" | "DELETE",
      path: HttpRouter.PathInput,
      handle: (
        request: HttpServerRequest.HttpServerRequest,
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse>,
    ) =>
      router.add(
        method,
        path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* handle(request);
        }),
      );

    const addParamRoute = (
      method: "GET" | "POST" | "DELETE",
      path: HttpRouter.PathInput,
      handle: (
        request: HttpServerRequest.HttpServerRequest,
        params: Readonly<Record<string, string | undefined>>,
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse>,
    ) =>
      router.add(
        method,
        path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* handle(request, params);
        }),
      );

    yield* addRequestRoute("GET", "/v1/marketplace/agents", marketplace.listAgents);
    yield* addRequestRoute("GET", "/v1/marketplace/agents/mine", marketplace.listMyAgents);
    yield* addParamRoute("GET", "/v1/marketplace/agents/:id", (request, params) =>
      marketplace.getAgent(request, params.id ?? ""),
    );
    yield* addParamRoute("GET", "/v1/marketplace/agents/:agentId/listing", (request, params) =>
      marketplace.getAgentListing(request, params.agentId ?? ""),
    );
    yield* addRequestRoute("POST", "/v1/marketplace/agents", marketplace.submitAgent);
    yield* addParamRoute("POST", "/v1/marketplace/agents/:id/install", (request, params) =>
      marketplace.installAgent(request, params.id ?? ""),
    );
    yield* addParamRoute("GET", "/v1/openbot/assets/agent/:id", (request, params) =>
      marketplace.getAgentAsset(request, params.id ?? ""),
    );

    yield* addRequestRoute("POST", "/v1/agent-templates", marketplace.publishTemplate);
    yield* addRequestRoute("GET", "/v1/agent-templates/mine", marketplace.listMyTemplates);
    yield* addParamRoute("GET", "/v1/agent-templates/:id", (request, params) =>
      marketplace.getTemplate(request, params.id ?? ""),
    );
    yield* addParamRoute("DELETE", "/v1/agent-templates/:id", (request, params) =>
      marketplace.deleteTemplate(request, params.id ?? ""),
    );
    yield* addParamRoute("GET", "/v1/openbot/assets/template/:id", (request, params) =>
      marketplace.getTemplateAsset(request, params.id ?? ""),
    );

    yield* addRequestRoute("GET", "/v1/skills", marketplace.listSkills);
    yield* addRequestRoute("GET", "/v1/skills/mine", marketplace.listMySkills);
    yield* addParamRoute("GET", "/v1/skills/slug/:slug", (request, params) =>
      marketplace.getSkillBySlug(request, params.slug ?? ""),
    );
    yield* addParamRoute("GET", "/v1/skills/:id", (request, params) =>
      marketplace.getSkill(request, params.id ?? ""),
    );
    yield* addParamRoute("GET", "/v1/skills/:id/content", (request, params) =>
      marketplace.getSkillContent(request, params.id ?? ""),
    );
    yield* addParamRoute("GET", "/v1/skills/:id/versions/:versionId", (request, params) =>
      marketplace.getSkillVersion(request, params.id ?? "", params.versionId ?? ""),
    );
    yield* addParamRoute("GET", "/v1/skills/:id/versions/:versionId/content", (request, params) =>
      marketplace.getSkillVersionContent(request, params.id ?? "", params.versionId ?? ""),
    );
    yield* addRequestRoute("POST", "/v1/skills", marketplace.submitSkill);
    yield* addParamRoute("POST", "/v1/skills/:id/install", (request, params) =>
      marketplace.installSkill(request, params.id ?? ""),
    );
    yield* addParamRoute("GET", "/v1/openbot/assets/skill/:id", (request, params) =>
      marketplace.getSkillAsset(request, params.id ?? ""),
    );

    yield* addRequestRoute("GET", "/v1/plugins", marketplace.listPlugins);
    yield* addParamRoute("GET", "/v1/plugins/:id", (request, params) =>
      marketplace.getPlugin(request, params.id ?? ""),
    );
    yield* addRequestRoute("POST", "/v1/plugins", marketplace.publishPlugin);
    yield* addParamRoute("POST", "/v1/plugins/:id/install", (request, params) =>
      marketplace.installPlugin(request, params.id ?? ""),
    );
    yield* addParamRoute("DELETE", "/v1/plugins/:id", (request, params) =>
      marketplace.deletePlugin(request, params.id ?? ""),
    );
  }),
);
