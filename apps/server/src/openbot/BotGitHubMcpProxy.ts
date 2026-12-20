import { OpenBotChannelError } from "@t3tools/contracts";
import { redactSecrets } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { BotGitHub } from "./BotGitHub.ts";

const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const DEFAULT_PAGE_SIZE_CHARS = 12_000;
const DEFAULT_MAX_CACHED_PAGES = 64;
const DEFAULT_PAGE_TTL_MS = 15 * 60_000;
const MAX_SEARCH_REPOS_PER_QUERY = 5;
const GITHUB_COPILOT_MCP_URL = "https://api.githubcopilot.com/mcp/";
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;
const QUERY_REPO_RE = /\brepo:([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\b/giu;

const redactDeep = (value: unknown): unknown => {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactDeep(v)]),
    );
  }
  return value;
};

export const GITHUB_MCP_PROXY_TOOLS = [
  "list_issues",
  "get_issue",
  "create_issue",
  "list_pulls",
  "get_pull",
  "get_file_contents",
  "search_code",
  "github_page",
] as const;

export type GitHubMcpProxyToolName = (typeof GITHUB_MCP_PROXY_TOOLS)[number];

export interface GitHubMcpProxyOptions {
  readonly github: Pick<BotGitHub, "restRequest" | "snapshot"> & {
    readonly token?: () => string | null;
  };
  readonly allowedReposForAgent: (agentId: string) => ReadonlyArray<string> | null | undefined;
  readonly httpFetch?: typeof fetch;
  readonly remoteMcpUrl?: string;
  readonly pageSizeChars?: number;
  readonly maxCachedPages?: number;
  readonly pageTtlMs?: number;
  readonly now?: () => number;
}

export interface GitHubMcpProxyCallInput {
  readonly agentId: string;
  readonly name: string;
  readonly arguments?: Record<string, unknown> | undefined;
}

interface CachedPagedResult {
  readonly pageId: string;
  readonly agentId: string;
  readonly chunks: ReadonlyArray<string>;
  readonly totalChars: number;
  readonly expiresAtMs: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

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

const splitIntoChunks = (text: string, chunkSize: number): string[] => {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    chunks.push(text.slice(offset, offset + chunkSize));
  }
  return chunks;
};

export const makeGitHubMcpProxy = Effect.fn("OpenBot.githubMcpProxy")(function* (
  options: GitHubMcpProxyOptions,
) {
  const random = yield* SecureRandom.SecureRandom;
  const pageSizeChars = Math.max(256, Math.trunc(options.pageSizeChars ?? DEFAULT_PAGE_SIZE_CHARS));
  const maxCachedPages = Math.max(
    1,
    Math.trunc(options.maxCachedPages ?? DEFAULT_MAX_CACHED_PAGES),
  );
  const pageTtlMs = Math.max(1_000, Math.trunc(options.pageTtlMs ?? DEFAULT_PAGE_TTL_MS));
  const nowMs = (): number =>
    options.now ? options.now() : DateTime.toEpochMillis(DateTime.nowUnsafe());

  const pageCache = new Map<string, CachedPagedResult>();

  const prunePages = (currentMs: number): void => {
    for (const [id, entry] of pageCache.entries()) {
      if (entry.expiresAtMs <= currentMs) {
        pageCache.delete(id);
      }
    }
    while (pageCache.size > maxCachedPages) {
      const oldest = pageCache.keys().next().value;
      if (oldest === undefined) break;
      pageCache.delete(oldest);
    }
  };

  const normalizedWhitelistFor = (
    agentId: string,
  ): { readonly allowAll: boolean; readonly repos: ReadonlySet<string> } => {
    const raw = options.allowedReposForAgent(agentId);
    if (!raw || raw.length === 0) {
      return { allowAll: false, repos: new Set() };
    }
    const repos = new Set<string>();
    let allowAll = false;
    for (const item of raw) {
      const normalized = item.trim().toLowerCase();
      if (!normalized) continue;
      if (normalized === "*") {
        allowAll = true;
      } else {
        repos.add(normalized);
      }
    }
    return { allowAll, repos };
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

  const paginatePayload = Effect.fn("OpenBot.githubMcpPaginate")(function* (
    agentId: string,
    payload: unknown,
  ) {
    const safePayload = redactDeep(payload);
    const serialized =
      typeof safePayload === "string" ? safePayload : encodeJsonUnknown(safePayload);
    if (serialized.length <= pageSizeChars) {
      return {
        truncated: false as const,
        data: safePayload,
      };
    }
    const currentMs = nowMs();
    prunePages(currentMs);
    const chunks = splitIntoChunks(serialized, pageSizeChars);
    const pageId = `ghp_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`;
    pageCache.set(pageId, {
      pageId,
      agentId,
      chunks,
      totalChars: serialized.length,
      expiresAtMs: currentMs + pageTtlMs,
    });
    prunePages(currentMs);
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
      case "github_page": {
        const pageId = readOptionalString(args, "pageId");
        if (!pageId) return yield* refused('Missing "pageId" parameter.');
        const currentMs = nowMs();
        prunePages(currentMs);
        const entry = pageCache.get(pageId);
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
        return yield* paginatePayload(input.agentId, data);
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
        return yield* paginatePayload(input.agentId, data);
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
        return yield* paginatePayload(input.agentId, data);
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
        return yield* paginatePayload(input.agentId, data);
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
        return yield* paginatePayload(input.agentId, data);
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
          return yield* paginatePayload(input.agentId, {
            ...data,
            decodedContent: decoded,
          });
        }
        return yield* paginatePayload(input.agentId, data);
      }

      case "search_code": {
        const rawQuery = readOptionalString(args, "query") ?? readOptionalString(args, "q");
        if (!rawQuery) return yield* refused('Missing "query" parameter.');
        const { allowAll, repos } = normalizedWhitelistFor(input.agentId);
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
        const perPage = readOptionalPositiveInt(args, "per_page", 100);
        const page = readOptionalPositiveInt(args, "page", 100);

        // GitHub Code Search rejects queries with >5 repo: qualifiers with HTTP 422.
        if (mentionedRepos.length === 0 && !allowAll) {
          const allAllowed = [...repos];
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
          return yield* paginatePayload(input.agentId, {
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
          return yield* paginatePayload(input.agentId, {
            ...data,
            total_count: filteredItems.length,
            items: filteredItems,
          });
        }
        return yield* paginatePayload(input.agentId, data);
      }

      default: {
        const token = options.github.token?.();
        if (!token) {
          return yield* refused(`Unknown GitHub MCP proxy tool "${input.name}".`);
        }
        const explicitOwner = readOptionalString(args, "owner");
        const explicitRepo = readOptionalString(args, "repo");
        if (explicitOwner && explicitRepo) {
          yield* assertRepoAllowed(input.agentId, explicitOwner, explicitRepo);
        }
        const remoteFetch = options.httpFetch ?? fetch;
        const remoteUrl = options.remoteMcpUrl ?? GITHUB_COPILOT_MCP_URL;
        const rpcResponse = yield* Effect.tryPromise({
          try: () =>
            remoteFetch(remoteUrl, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                "User-Agent": "T3Code-OpenBot",
              },
              body: encodeJsonUnknown({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: input.name, arguments: args },
              }),
            }),
          catch: () => refused(`Could not reach GitHub MCP server for "${input.name}".`),
        });
        const rawText = yield* Effect.tryPromise({
          try: () => rpcResponse.text(),
          catch: () => refused(`Could not read GitHub MCP response for "${input.name}".`),
        });
        if (!rpcResponse.ok) {
          return yield* refused(
            `GitHub MCP server rejected "${input.name}" (HTTP ${rpcResponse.status}): ${redactSecrets(rawText.slice(0, 300))}`,
          );
        }
        const parsed = yield* Effect.try({
          try: () =>
            parseJsonUnknown(rawText) as { result?: unknown; error?: { message?: unknown } },
          catch: () => ({ result: redactSecrets(rawText) }),
        }).pipe(Effect.orElseSucceed(() => ({ result: redactSecrets(rawText) })));
        if ("error" in parsed && parsed.error) {
          return yield* refused(
            redactSecrets(String(parsed.error.message ?? `GitHub MCP error in "${input.name}".`)),
          );
        }
        return yield* paginatePayload(input.agentId, parsed.result ?? parsed);
      }
    }
  });

  const clearPages = (agentId?: string): void => {
    if (!agentId) {
      pageCache.clear();
      return;
    }
    for (const [id, entry] of pageCache.entries()) {
      if (entry.agentId === agentId) pageCache.delete(id);
    }
  };

  return {
    listTools: () => [...GITHUB_MCP_PROXY_TOOLS],
    callTool,
    clearPages,
  };
});

export type GitHubMcpProxy = Effect.Success<ReturnType<typeof makeGitHubMcpProxy>>;
