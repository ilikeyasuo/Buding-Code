import * as NodeOS from "node:os";
import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import {
  AGENT_SKILL_TARGETS,
  AgentSkillsError,
  type AgentSkillTargetId,
  type AgentSkillTargetInfo,
  type AgentSkillsAction,
  type AgentSkillsResult,
  type InstalledAgentSkill,
  type OnlineAgentSkillItem,
  type OnlineRepoSkillSummary,
} from "@t3tools/contracts/agentSkills";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

interface TargetDef {
  readonly id: AgentSkillTargetId;
  readonly label: string;
  readonly parentRels: ReadonlyArray<string>;
  readonly skillsRel: string;
}

const TARGET_DEFS: ReadonlyArray<TargetDef> = [
  {
    id: "agents",
    label: "Universal (.agents)",
    parentRels: [".agents"],
    skillsRel: ".agents/skills",
  },
  { id: "claude", label: "Claude Code", parentRels: [".claude"], skillsRel: ".claude/skills" },
  { id: "codex", label: "Codex", parentRels: [".codex"], skillsRel: ".codex/skills" },
  { id: "cursor", label: "Cursor", parentRels: [".cursor"], skillsRel: ".cursor/skills" },
  {
    id: "opencode",
    label: "OpenCode",
    parentRels: [".config/opencode", ".opencode"],
    skillsRel: ".config/opencode/skills",
  },
  {
    id: "gemini",
    label: "Antigravity / Gemini",
    parentRels: [".gemini"],
    skillsRel: ".gemini/config/skills",
  },
];

const DEFAULT_ONLINE_QUERY = "skill";
const MAX_SKILL_FILES = 40;
const MAX_FILE_BYTES = 512 * 1024;

function fail(message: string) {
  return Effect.fail(new AgentSkillsError({ message }));
}

function sanitizeSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[.-]+|[.-]+$/gu, "");
  return cleaned;
}

function isSafeSkillSlug(slug: string): boolean {
  return (
    slug.length > 0 &&
    slug.length <= 120 &&
    !slug.includes("..") &&
    !slug.includes("/") &&
    !slug.includes("\\")
  );
}

function parseSkillMarkdown(
  raw: string,
  fallbackName: string,
): {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
} {
  const normalized = raw.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      name: fallbackName,
      description: firstParagraph(normalized),
      instructions: normalized.trim(),
    };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx < 0) {
    return {
      name: fallbackName,
      description: firstParagraph(normalized),
      instructions: normalized.trim(),
    };
  }
  const frontmatter = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/u, "");
  let name = fallbackName;
  let description = "";
  const lines = frontmatter.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/u.exec(line);
    if (!match) continue;
    const key = match[1]?.toLowerCase();
    let value = (match[2] ?? "").trim();
    if (value === "|" || value === ">") {
      const blockLines: string[] = [];
      while (
        i + 1 < lines.length &&
        (/^\s+/u.test(lines[i + 1] ?? "") || (lines[i + 1] ?? "") === "")
      ) {
        i += 1;
        blockLines.push((lines[i] ?? "").trim());
      }
      value = blockLines.join(" ").trim();
    } else if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key === "name" && value) name = value;
    if (key === "description" && value) description = value;
  }
  return {
    name,
    description: description || firstParagraph(body),
    instructions: body.trim(),
  };
}

function firstParagraph(body: string): string {
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    return trimmed.slice(0, 220);
  }
  return "";
}

function formatSkillMarkdown(name: string, description: string, instructions: string): string {
  const quote = (value: string) => (/[:#\n"'[\]{}]/u.test(value) ? JSON.stringify(value) : value);
  const header = [`---`, `name: ${quote(name.trim())}`];
  if (description.trim()) {
    header.push(`description: ${quote(description.trim())}`);
  }
  header.push(`---`, ``);
  return `${header.join("\n")}${instructions.trim()}\n`;
}

function candidateSkillDirs(skillId: string): string[] {
  const candidates = new Set<string>();
  const add = (value: string) => {
    const clean = value.replace(/^\/+|\/+$/gu, "");
    if (clean) candidates.add(clean);
  };
  add(`skills/${skillId}`);
  add(skillId);
  const parts = skillId.split("-");
  for (let i = 1; i < parts.length; i += 1) {
    const tail = parts.slice(i).join("-");
    if (tail.length >= 3) {
      add(`skills/${tail}`);
      add(tail);
    }
  }
  return [...candidates];
}

type ParsedSkillSource =
  | {
      readonly kind: "github";
      readonly owner: string;
      readonly repo: string;
      readonly ref?: string;
      readonly subpath?: string;
    }
  | { readonly kind: "domain"; readonly host: string; readonly pathPrefix: string };

function isLikelySkillMarkdown(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (/^<!doctype\s+html\b|^<html\b/iu.test(trimmed)) return false;
  return true;
}

function parseSkillSource(source: string): ParsedSkillSource | null {
  const raw = source.trim().replace(/[?#].*$/u, "");
  const sshMatch = /^git@github\.com:([a-zA-Z0-9_-]+)\/([a-zA-Z0-9._-]+?)(?:\.git)?\/?$/iu.exec(
    raw,
  );
  if (sshMatch) {
    return { kind: "github", owner: sshMatch[1]!, repo: sshMatch[2]! };
  }
  const hadGitHubOrigin = /^(?:https?:\/\/)?(?:www\.)?github\.com\//iu.test(raw);
  const hadSkillsShOrigin = /^(?:https?:\/\/)?(?:www\.)?skills\.sh\//iu.test(raw);
  const cleaned = raw
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//iu, "")
    .replace(/^(?:https?:\/\/)?(?:www\.)?skills\.sh\//iu, "")
    .replace(/^https?:\/\//iu, "")
    .replace(/\.git$/iu, "")
    .replace(/^\/+|\/+$/gu, "");
  const parts = cleaned.split("/").filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  const first = parts[0] ?? "";
  if (
    !hadGitHubOrigin &&
    !hadSkillsShOrigin &&
    first.includes(".") &&
    /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/u.test(first)
  ) {
    const rest = parts.slice(1);
    if (rest.some((segment) => segment === ".." || !/^[a-zA-Z0-9._-]+$/u.test(segment))) {
      return null;
    }
    return {
      kind: "domain",
      host: first,
      pathPrefix: rest.join("/"),
    };
  }
  if (parts.length < 2) return null;
  const owner = first;
  const repo = (parts[1] ?? "").replace(/\.git$/iu, "");
  if (!/^[a-zA-Z0-9_-]+$/u.test(owner) || !/^[a-zA-Z0-9._-]+$/u.test(repo)) return null;

  let ref: string | undefined;
  let subpath: string | undefined;
  const mode = parts[2];
  if ((mode === "tree" || mode === "blob") && parts.length >= 4) {
    ref = parts[3];
    const rest = parts.slice(4);
    const cleanedRest = mode === "blob" && rest.length > 0 ? rest.slice(0, -1) : rest;
    if (cleanedRest.length > 0 && !cleanedRest.includes("..")) {
      subpath = cleanedRest.join("/");
    }
  }
  return {
    kind: "github",
    owner,
    repo,
    ...(ref ? { ref } : {}),
    ...(subpath ? { subpath } : {}),
  };
}

function canonicalSourceId(source: string): string {
  const parsed = parseSkillSource(source);
  if (!parsed) return source.trim();
  if (parsed.kind === "github") return `${parsed.owner}/${parsed.repo}`;
  return parsed.pathPrefix ? `${parsed.host}/${parsed.pathPrefix}` : parsed.host;
}

const SKIP_REPO_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "target",
  "vendor",
  ".venv",
  "__pycache__",
]);
const MAX_REPO_SCAN_DEPTH = 6;
const MAX_REPO_SKILLS = 80;

const SkillSourceRecordSchema = Schema.Struct({
  source: Schema.String,
  sourceName: Schema.String,
  installedAt: Schema.String,
});
type SkillSourceRecord = typeof SkillSourceRecordSchema.Type;

const SkillSourcesStoreSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    skills: Schema.Record(Schema.String, SkillSourceRecordSchema),
  }),
);
const decodeSkillSourcesStore = Schema.decodeUnknownEffect(SkillSourcesStoreSchema);
const encodeSkillSourcesStore = Schema.encodeSync(SkillSourcesStoreSchema);

const BundleManifestSchema = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(Schema.String),
    plugins: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          name: Schema.optionalKey(Schema.String),
          description: Schema.optionalKey(Schema.String),
          version: Schema.optionalKey(Schema.String),
        }),
      ),
    ),
  }),
);
const decodeBundleManifest = Schema.decodeUnknownEffect(BundleManifestSchema);

interface DiscoveredRepoSkill {
  readonly summary: OnlineRepoSkillSummary;
  readonly localDir?: string;
  readonly files?: ReadonlyArray<{ readonly relativePath: string; readonly content: string }>;
}

interface InspectedRepoBundle {
  readonly source: string;
  readonly repoUrl: string;
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly hasPluginExtras: boolean;
  readonly skills: ReadonlyArray<DiscoveredRepoSkill>;
}

interface ResolvedOnlineSkill {
  readonly files: ReadonlyArray<{ readonly relativePath: string; readonly content: string }>;
  readonly skillMarkdown: string;
}

const GitHubTreeResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    sha: Schema.optionalKey(Schema.String),
    tree: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          path: Schema.optionalKey(Schema.String),
          type: Schema.optionalKey(Schema.String),
          size: Schema.optionalKey(Schema.Number),
        }),
      ),
    ),
  }),
);

const SkillsShSearchResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    skills: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: Schema.optionalKey(Schema.String),
          skillId: Schema.optionalKey(Schema.String),
          name: Schema.optionalKey(Schema.String),
          source: Schema.optionalKey(Schema.String),
          installs: Schema.optionalKey(Schema.Number),
        }),
      ),
    ),
  }),
);

const decodeGitHubTree = Schema.decodeUnknownEffect(GitHubTreeResponseSchema);
const decodeSkillsShSearch = Schema.decodeUnknownEffect(SkillsShSearchResponseSchema);

const fetchText = Effect.fn("AgentSkills.fetchText")(
  function* (url: string) {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader(
        "accept",
        "application/vnd.github+json, application/json, text/plain, */*",
      ),
      HttpClientRequest.setHeader("user-agent", "Buding-Code-AgentSkills/1.0"),
    );
    const response = yield* client.execute(request);
    if (response.status < 200 || response.status >= 300) return null;
    return yield* response.text;
  },
  Effect.timeout("15 seconds"),
  Effect.provide(FetchHttpClient.layer),
  Effect.orElseSucceed(() => null),
);

const resolveOnlineSkill = Effect.fn("AgentSkills.resolveOnlineSkill")(function* (
  source: string,
  skillId: string,
): Effect.fn.Return<ResolvedOnlineSkill, AgentSkillsError> {
  const parsedSource = parseSkillSource(source);
  if (!parsedSource) {
    return yield* fail(
      `Unsupported skill source "${source}". Expected a GitHub owner/repo or HTTPS domain.`,
    );
  }

  if (parsedSource.kind === "domain") {
    const { host, pathPrefix } = parsedSource;
    const slug = sanitizeSkillSlug(skillId);
    const urls = new Set<string>();
    const addUrl = (url: string) => {
      urls.add(url);
    };
    if (pathPrefix) {
      addUrl(`https://${host}/${pathPrefix}/.well-known/skills/${skillId}/SKILL.md`);
      if (slug && slug !== skillId) {
        addUrl(`https://${host}/${pathPrefix}/.well-known/skills/${slug}/SKILL.md`);
      }
      addUrl(`https://${host}/${pathPrefix}/SKILL.md`);
      addUrl(`https://${host}/.well-known/skills/${pathPrefix}/SKILL.md`);
    }
    addUrl(`https://${host}/.well-known/skills/${skillId}/SKILL.md`);
    if (slug && slug !== skillId) {
      addUrl(`https://${host}/.well-known/skills/${slug}/SKILL.md`);
    }
    addUrl(`https://${host}/skills/${skillId}/SKILL.md`);
    addUrl(`https://${host}/${skillId}/SKILL.md`);

    for (const url of urls) {
      const content = yield* fetchText(url).pipe(Effect.orElseSucceed(() => null));
      if (content && isLikelySkillMarkdown(content)) {
        return {
          files: [{ relativePath: "SKILL.md", content }],
          skillMarkdown: content,
        };
      }
    }

    return yield* fail(
      `Could not download SKILL.md for "${skillId}" from "${host}". This domain-hosted skill may not expose a public SKILL.md URL.`,
    );
  }

  const repo = parsedSource;

  // 1. Try GitHub recursive tree API first so multi-file skills (scripts/references) download completely.
  const treeText = yield* fetchText(
    `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/HEAD?recursive=1`,
  ).pipe(Effect.orElseSucceed(() => null));

  if (treeText) {
    const parsedTree = yield* decodeGitHubTree(treeText).pipe(Effect.orElseSucceed(() => null));

    const blobs = (parsedTree?.tree ?? []).filter(
      (entry): entry is { path: string; type: "blob"; size?: number } =>
        entry.type === "blob" && typeof entry.path === "string",
    );
    const skillMdEntries = blobs.filter(
      (entry) => entry.path === "SKILL.md" || entry.path.endsWith("/SKILL.md"),
    );

    const normalizedId = skillId.toLowerCase();
    const matchedEntry =
      skillMdEntries.find((entry) => {
        const dir = entry.path === "SKILL.md" ? "" : entry.path.slice(0, -"/SKILL.md".length);
        const leaf = dir.split("/").at(-1)?.toLowerCase() ?? "";
        return leaf === normalizedId;
      }) ??
      skillMdEntries.find((entry) => {
        const dir = entry.path === "SKILL.md" ? "" : entry.path.slice(0, -"/SKILL.md".length);
        const leaf = dir.split("/").at(-1)?.toLowerCase() ?? "";
        return (
          leaf.length >= 3 &&
          (normalizedId.endsWith(`-${leaf}`) || leaf.endsWith(`-${normalizedId}`))
        );
      }) ??
      (skillMdEntries.length === 1 ? skillMdEntries[0] : undefined);

    let chosen = matchedEntry;
    if (!chosen && skillMdEntries.length > 0 && skillMdEntries.length <= 20) {
      // Check frontmatter `name` across candidate SKILL.md files when folder name differs from skillId.
      const ref = parsedTree?.sha ?? "HEAD";
      for (const candidate of skillMdEntries) {
        const content = yield* fetchText(
          `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${ref}/${candidate.path}`,
        ).pipe(Effect.orElseSucceed(() => null));
        if (!content) continue;
        const meta = parseSkillMarkdown(content, "");
        if (sanitizeSkillSlug(meta.name) === sanitizeSkillSlug(skillId)) {
          chosen = candidate;
          break;
        }
      }
    }

    if (chosen) {
      const ref = parsedTree?.sha ?? "HEAD";
      const prefix =
        chosen.path === "SKILL.md" ? "" : `${chosen.path.slice(0, -"/SKILL.md".length)}/`;
      const siblingBlobs = blobs
        .filter(
          (entry) =>
            (prefix === "" ? entry.path === "SKILL.md" : entry.path.startsWith(prefix)) &&
            (entry.size ?? 0) <= MAX_FILE_BYTES,
        )
        .slice(0, MAX_SKILL_FILES);

      const downloaded: Array<{ relativePath: string; content: string }> = [];
      let skillMarkdown = "";
      for (const blob of siblingBlobs) {
        const rel = prefix ? blob.path.slice(prefix.length) : blob.path;
        if (!rel || rel.includes("..")) continue;
        const content = yield* fetchText(
          `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${ref}/${blob.path}`,
        ).pipe(Effect.orElseSucceed(() => null));
        if (content === null) continue;
        downloaded.push({ relativePath: rel, content });
        if (rel === "SKILL.md") skillMarkdown = content;
      }
      if (skillMarkdown) {
        return { files: downloaded, skillMarkdown };
      }
    }
  }

  // 2. Fallback: probe raw.githubusercontent.com directly (no GitHub REST API rate limit).
  const branches = ["main", "master"];
  const dirs = [...candidateSkillDirs(skillId), ""];
  for (const branch of branches) {
    for (const dir of dirs) {
      const filePath = dir ? `${dir}/SKILL.md` : "SKILL.md";
      const url = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${branch}/${filePath}`;
      const content = yield* fetchText(url).pipe(Effect.orElseSucceed(() => null));
      if (content && isLikelySkillMarkdown(content)) {
        return {
          files: [{ relativePath: "SKILL.md", content }],
          skillMarkdown: content,
        };
      }
    }
  }

  return yield* fail(`Could not locate SKILL.md for "${skillId}" in ${repo.owner}/${repo.repo}.`);
});

const copyDirectoryDereferenced = Effect.fn("AgentSkills.copyDirectoryDereferenced")(function* (
  sourceDir: string,
  destDir: string,
): Effect.fn.Return<void, AgentSkillsError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolvedSource = yield* fs
    .realPath(sourceDir)
    .pipe(Effect.orElseSucceed(() => path.resolve(sourceDir)));
  const destIsSymlink = yield* fs.readLink(destDir).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!destIsSymlink && path.resolve(destDir) === path.resolve(resolvedSource)) {
    return;
  }

  const visited = new Set<string>();
  const copyTree = Effect.fn("AgentSkills.copyTree")(function* (
    src: string,
    dst: string,
  ): Effect.fn.Return<void, AgentSkillsError, FileSystem.FileSystem | Path.Path> {
    const canonical = yield* fs.realPath(src).pipe(Effect.orElseSucceed(() => path.resolve(src)));
    if (visited.has(canonical)) return;
    visited.add(canonical);

    yield* fs
      .makeDirectory(dst, { recursive: true })
      .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
    const entries = yield* fs
      .readDirectory(src)
      .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
    for (const entry of entries) {
      const srcEntry = path.join(src, entry);
      const dstEntry = path.join(dst, entry);
      const stat = yield* fs.stat(srcEntry).pipe(Effect.orElseSucceed(() => undefined));
      if (!stat) continue;
      if (stat.type === "Directory") {
        yield* copyTree(srcEntry, dstEntry);
      } else if (stat.type === "File") {
        const bytes = yield* fs
          .readFile(srcEntry)
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        yield* fs
          .writeFile(dstEntry, bytes)
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
      }
    }
  });

  yield* fs
    .makeDirectory(path.dirname(destDir), { recursive: true })
    .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
  if (destIsSymlink || (yield* fs.exists(destDir).pipe(Effect.orElseSucceed(() => false)))) {
    yield* fs
      .remove(destDir, { recursive: true })
      .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
  }
  yield* copyTree(resolvedSource, destDir);
});

const cloneGithubRepo = Effect.fn("AgentSkills.cloneGithubRepo")(
  function* (input: { readonly repoUrl: string; readonly destDir: string; readonly ref?: string }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const args = [
      "clone",
      "--depth",
      "1",
      "--single-branch",
      ...(input.ref ? ["--branch", input.ref] : []),
      input.repoUrl,
      input.destDir,
    ];
    const exitCode = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make("git", args, {
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
            extendEnv: false,
          }),
        );
        return yield* handle.exitCode;
      }),
    );
    return Number(exitCode) === 0;
  },
  Effect.timeout("30 seconds"),
  Effect.provide(NodeChildProcessSpawner.layer),
  Effect.orElseSucceed(() => false),
);

const listSkillFilesRelative = Effect.fn("AgentSkills.listSkillFilesRelative")(function* (
  skillRoot: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const results: string[] = [];

  const walk = Effect.fn("AgentSkills.walkSkillFiles")(function* (
    currentDir: string,
    prefix: string,
  ): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    if (results.length >= MAX_SKILL_FILES) return;
    const entries = yield* fs.readDirectory(currentDir).pipe(Effect.orElseSucceed(() => []));
    for (const entry of entries.toSorted()) {
      if (results.length >= MAX_SKILL_FILES) break;
      if (entry === ".git" || entry === "node_modules") continue;
      const fullPath = path.join(currentDir, entry);
      const stat = yield* fs.stat(fullPath).pipe(Effect.orElseSucceed(() => undefined));
      if (!stat) continue;
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (stat.type === "Directory") {
        yield* walk(fullPath, rel);
      } else if (stat.type === "File" && stat.size <= BigInt(MAX_FILE_BYTES)) {
        results.push(rel);
      }
    }
  });

  yield* walk(skillRoot, "");
  return results;
});

const readRepoBundleMetadata = Effect.fn("AgentSkills.readRepoBundleMetadata")(function* (
  repoRoot: string,
  fallbackName: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let name = fallbackName;
  let description = "";
  let version: string | undefined;
  let hasPluginExtras = false;

  const manifestCandidates = [
    [".claude-plugin", "marketplace.json"],
    [".claude-plugin", "plugin.json"],
    [".antigravity-plugin", "plugin.json"],
    [".gemini-plugin", "plugin.json"],
    ["plugin.json"],
  ] as const;

  for (const segments of manifestCandidates) {
    const candidate = path.join(repoRoot, ...segments);
    const raw = yield* fs.readFileString(candidate).pipe(Effect.orElseSucceed(() => undefined));
    if (raw === undefined) continue;
    hasPluginExtras = true;
    const parsed = yield* decodeBundleManifest(raw).pipe(Effect.orElseSucceed(() => undefined));
    if (!parsed) continue;
    const firstPlugin = parsed.plugins?.[0];
    if (!description) {
      description = firstPlugin?.description?.trim() || parsed.description?.trim() || "";
    }
    if (!version) {
      version = firstPlugin?.version?.trim() || parsed.version?.trim() || undefined;
    }
    if (name === fallbackName) {
      const candidateName = parsed.name?.trim() || firstPlugin?.name?.trim();
      if (candidateName && candidateName.includes("/")) {
        name = candidateName;
      }
    }
  }

  for (const extra of [["hooks.json"], ["hooks", "hooks.json"], ["rules"]] as const) {
    if (yield* fs.exists(path.join(repoRoot, ...extra)).pipe(Effect.orElseSucceed(() => false))) {
      hasPluginExtras = true;
      break;
    }
  }

  return { name, description, ...(version ? { version } : {}), hasPluginExtras };
});

const discoverRepoSkillsFromLocalDir = Effect.fn("AgentSkills.discoverRepoSkillsFromLocalDir")(
  function* (input: {
    readonly repoRoot: string;
    readonly source: string;
    readonly repoUrl: string;
    readonly repoName: string;
    readonly subpath?: string;
  }): Effect.fn.Return<InspectedRepoBundle, AgentSkillsError, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const meta = yield* readRepoBundleMetadata(input.repoRoot, input.source);
    const scanRoot = input.subpath
      ? path.resolve(input.repoRoot, input.subpath)
      : path.resolve(input.repoRoot);
    const resolvedRepoRoot = path.resolve(input.repoRoot);
    if (scanRoot !== resolvedRepoRoot && !scanRoot.startsWith(`${resolvedRepoRoot}${path.sep}`)) {
      return yield* fail("Invalid repository subpath.");
    }
    if (!(yield* fs.exists(scanRoot).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* fail(`Subpath "${input.subpath}" was not found in ${input.source}.`);
    }

    const foundBySlug = new Map<string, DiscoveredRepoSkill>();

    const walk = Effect.fn("AgentSkills.walkRepoSkills")(function* (
      currentDir: string,
      depth: number,
    ): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
      if (depth > MAX_REPO_SCAN_DEPTH || foundBySlug.size >= MAX_REPO_SKILLS) return;
      const skillMdPath = path.join(currentDir, "SKILL.md");
      const hasSkillMd = yield* fs.exists(skillMdPath).pipe(Effect.orElseSucceed(() => false));
      if (hasSkillMd) {
        const raw = yield* fs.readFileString(skillMdPath).pipe(Effect.orElseSucceed(() => ""));
        if (isLikelySkillMarkdown(raw)) {
          const relDir = path.relative(resolvedRepoRoot, currentDir).split(path.sep).join("/");
          const fallbackName = relDir === "" ? input.repoName : path.basename(currentDir);
          const parsed = parseSkillMarkdown(raw, fallbackName);
          const slug = sanitizeSkillSlug(
            relDir === "" ? parsed.name || input.repoName : path.basename(currentDir),
          );
          if (isSafeSkillSlug(slug) && !foundBySlug.has(slug)) {
            const files = yield* listSkillFilesRelative(currentDir);
            foundBySlug.set(slug, {
              localDir: currentDir,
              summary: {
                skillId: slug,
                name: parsed.name || slug,
                description: parsed.description,
                relativeDir: relDir,
                files,
              },
            });
          }
        }
        return;
      }

      const entries = yield* fs.readDirectory(currentDir).pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries.toSorted()) {
        if (foundBySlug.size >= MAX_REPO_SKILLS) break;
        if (SKIP_REPO_DIRS.has(entry)) continue;
        // Skip hidden dirs except standard skill containers (.agents, .agent, .claude, .codex, .cursor, .gemini, .opencode).
        if (
          entry.startsWith(".") &&
          entry !== ".agents" &&
          entry !== ".agent" &&
          entry !== ".claude" &&
          entry !== ".codex" &&
          entry !== ".cursor" &&
          entry !== ".gemini" &&
          entry !== ".opencode"
        ) {
          continue;
        }
        const child = path.join(currentDir, entry);
        const stat = yield* fs.stat(child).pipe(Effect.orElseSucceed(() => undefined));
        if (stat?.type === "Directory") {
          yield* walk(child, depth + 1);
        }
      }
    });

    yield* walk(scanRoot, 0);
    const skills = [...foundBySlug.values()].toSorted((a, b) =>
      a.summary.name.localeCompare(b.summary.name),
    );
    if (skills.length === 0) {
      return yield* fail(`No SKILL.md files were found in ${input.source}.`);
    }

    return {
      source: input.source,
      repoUrl: input.repoUrl,
      name: meta.name,
      description: meta.description,
      ...(meta.version ? { version: meta.version } : {}),
      hasPluginExtras: meta.hasPluginExtras,
      skills,
    };
  },
);

const inspectGithubBundleViaApi = Effect.fn("AgentSkills.inspectGithubBundleViaApi")(function* (
  repo: {
    readonly owner: string;
    readonly repo: string;
    readonly ref?: string;
    readonly subpath?: string;
  },
  downloadAllFiles: boolean,
): Effect.fn.Return<InspectedRepoBundle, AgentSkillsError> {
  const source = `${repo.owner}/${repo.repo}`;
  const repoUrl = `https://github.com/${source}`;
  const treeRef = repo.ref ?? "HEAD";
  const treeText = yield* fetchText(
    `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/${encodeURIComponent(treeRef)}?recursive=1`,
  ).pipe(Effect.orElseSucceed(() => null));
  if (!treeText) {
    return yield* fail(
      `Could not load repository tree for ${source}. Ensure git is installed or check network access.`,
    );
  }
  const parsedTree = yield* decodeGitHubTree(treeText).pipe(Effect.orElseSucceed(() => null));
  const ref = parsedTree?.sha ?? treeRef;
  const blobs = (parsedTree?.tree ?? []).filter(
    (entry): entry is { path: string; type: "blob"; size?: number } =>
      entry.type === "blob" && typeof entry.path === "string",
  );
  const subpathPrefix = repo.subpath ? `${repo.subpath.replace(/^\/+|\/+$/gu, "")}/` : "";
  const skillMdEntries = blobs
    .filter((entry) => {
      if (entry.path !== "SKILL.md" && !entry.path.endsWith("/SKILL.md")) return false;
      if (!subpathPrefix) return true;
      return entry.path === `${subpathPrefix}SKILL.md` || entry.path.startsWith(subpathPrefix);
    })
    .toSorted(
      (a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path),
    );

  // Keep only top-level skill directories (skip nested SKILL.md inside an outer skill).
  const topDirs: string[] = [];
  for (const entry of skillMdEntries) {
    const dir = entry.path === "SKILL.md" ? "" : entry.path.slice(0, -"/SKILL.md".length);
    if (topDirs.some((top) => top === "" || dir.startsWith(`${top}/`))) continue;
    topDirs.push(dir);
    if (topDirs.length >= MAX_REPO_SKILLS) break;
  }

  let hasPluginExtras = blobs.some(
    (entry) =>
      entry.path === "plugin.json" ||
      entry.path === ".claude-plugin/plugin.json" ||
      entry.path === ".claude-plugin/marketplace.json" ||
      entry.path === ".antigravity-plugin/plugin.json" ||
      entry.path === "hooks.json" ||
      entry.path === "hooks/hooks.json",
  );
  let description = "";
  let version: string | undefined;
  for (const manifestPath of [
    ".claude-plugin/marketplace.json",
    ".claude-plugin/plugin.json",
    ".antigravity-plugin/plugin.json",
  ]) {
    if (!blobs.some((b) => b.path === manifestPath)) continue;
    const raw = yield* fetchText(
      `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${ref}/${manifestPath}`,
    ).pipe(Effect.orElseSucceed(() => null));
    if (!raw) continue;
    const parsed = yield* decodeBundleManifest(raw).pipe(Effect.orElseSucceed(() => undefined));
    if (!parsed) continue;
    hasPluginExtras = true;
    description ||= parsed.plugins?.[0]?.description?.trim() || parsed.description?.trim() || "";
    version ??= parsed.plugins?.[0]?.version?.trim() || parsed.version?.trim() || undefined;
  }

  const foundBySlug = new Map<string, DiscoveredRepoSkill>();
  for (const dir of topDirs) {
    const prefix = dir ? `${dir}/` : "";
    const siblingBlobs = blobs
      .filter(
        (entry) =>
          (prefix === "" ? entry.path === "SKILL.md" : entry.path.startsWith(prefix)) &&
          (entry.size ?? 0) <= MAX_FILE_BYTES,
      )
      .slice(0, MAX_SKILL_FILES);
    const mdPath = prefix ? `${prefix}SKILL.md` : "SKILL.md";
    const mdRaw = yield* fetchText(
      `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${ref}/${mdPath}`,
    ).pipe(Effect.orElseSucceed(() => null));
    if (!mdRaw || !isLikelySkillMarkdown(mdRaw)) continue;
    const fallbackName = dir === "" ? repo.repo : (dir.split("/").at(-1) ?? repo.repo);
    const parsed = parseSkillMarkdown(mdRaw, fallbackName);
    const slug = sanitizeSkillSlug(dir === "" ? parsed.name || repo.repo : fallbackName);
    if (!isSafeSkillSlug(slug) || foundBySlug.has(slug)) continue;

    const relativeFiles = siblingBlobs
      .map((blob) => (prefix ? blob.path.slice(prefix.length) : blob.path))
      .filter((rel) => rel.length > 0 && !rel.includes(".."));

    let files: Array<{ readonly relativePath: string; readonly content: string }> | undefined;
    if (downloadAllFiles) {
      files = [];
      for (const blob of siblingBlobs) {
        const rel = prefix ? blob.path.slice(prefix.length) : blob.path;
        if (!rel || rel.includes("..")) continue;
        const content =
          rel === "SKILL.md"
            ? mdRaw
            : yield* fetchText(
                `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${ref}/${blob.path}`,
              ).pipe(Effect.orElseSucceed(() => null));
        if (content !== null) files.push({ relativePath: rel, content });
      }
    }

    foundBySlug.set(slug, {
      ...(files ? { files } : {}),
      summary: {
        skillId: slug,
        name: parsed.name || slug,
        description: parsed.description,
        relativeDir: dir,
        files: relativeFiles,
      },
    });
  }

  const skills = [...foundBySlug.values()].toSorted((a, b) =>
    a.summary.name.localeCompare(b.summary.name),
  );
  if (skills.length === 0) {
    return yield* fail(`No SKILL.md files were found in ${source}.`);
  }

  return {
    source,
    repoUrl,
    name: source,
    description,
    ...(version ? { version } : {}),
    hasPluginExtras,
    skills,
  };
});

const readSkillSourcesStore = Effect.fn("AgentSkills.readSkillSourcesStore")(function* (
  homeDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const storePath = path.join(homeDir, ".agents", ".bud-skills-sources.json");
  const raw = yield* fs.readFileString(storePath).pipe(Effect.orElseSucceed(() => undefined));
  if (!raw) return {} as Record<string, SkillSourceRecord>;
  const decoded = yield* decodeSkillSourcesStore(raw).pipe(Effect.orElseSucceed(() => undefined));
  return decoded ? { ...decoded.skills } : ({} as Record<string, SkillSourceRecord>);
});

const writeSkillSourcesStore = Effect.fn("AgentSkills.writeSkillSourcesStore")(function* (
  homeDir: string,
  skills: Readonly<Record<string, SkillSourceRecord>>,
) {
  const path = yield* Path.Path;
  const storePath = path.join(homeDir, ".agents", ".bud-skills-sources.json");
  const contents = `${encodeSkillSourcesStore({ version: 1, skills })}\n`;
  yield* writeFileStringAtomically({ filePath: storePath, contents }).pipe(
    Effect.ignoreCause({ log: true }),
  );
});

export const handleAgentSkillsAction = Effect.fn("AgentSkills.action")(function* (
  input: AgentSkillsAction,
  options?: {
    readonly homeDir?: string;
    readonly resolveLocalRepoDir?: (source: string) => string | undefined;
  },
): Effect.fn.Return<AgentSkillsResult, AgentSkillsError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = options?.homeDir ?? NodeOS.homedir();

  const targetDir = (target: AgentSkillTargetId) => {
    const def = TARGET_DEFS.find((item) => item.id === target) ?? TARGET_DEFS[0]!;
    return path.join(homeDir, def.skillsRel);
  };

  const withInspectedSource = Effect.fn("AgentSkills.withInspectedSource")(function* <A>(
    rawSource: string,
    downloadAllFilesOnApiFallback: boolean,
    useBundle: (
      bundle: InspectedRepoBundle,
    ) => Effect.Effect<A, AgentSkillsError, FileSystem.FileSystem | Path.Path>,
  ): Effect.fn.Return<A, AgentSkillsError, FileSystem.FileSystem | Path.Path> {
    const parsed = parseSkillSource(rawSource);
    if (!parsed) {
      return yield* fail(
        `Unsupported skill source "${rawSource}". Expected a GitHub URL or owner/repo.`,
      );
    }
    if (parsed.kind !== "github") {
      return yield* fail(
        `Repository bundle import currently requires a GitHub repository URL or owner/repo (got "${rawSource}").`,
      );
    }
    const source = `${parsed.owner}/${parsed.repo}`;
    const repoUrl = `https://github.com/${source}`;

    const overrideDir = options?.resolveLocalRepoDir?.(source);
    if (overrideDir) {
      const bundle = yield* discoverRepoSkillsFromLocalDir({
        repoRoot: overrideDir,
        source,
        repoUrl,
        repoName: parsed.repo,
        ...(parsed.subpath ? { subpath: parsed.subpath } : {}),
      });
      return yield* useBundle(bundle);
    }

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const tempRoot = yield* fs
          .makeTempDirectoryScoped({ prefix: "bud-skill-repo-" })
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        const cloneDest = path.join(tempRoot, "repo");
        const cloned = yield* cloneGithubRepo({
          repoUrl,
          destDir: cloneDest,
          ...(parsed.ref ? { ref: parsed.ref } : {}),
        });
        if (cloned) {
          const bundle = yield* discoverRepoSkillsFromLocalDir({
            repoRoot: cloneDest,
            source,
            repoUrl,
            repoName: parsed.repo,
            ...(parsed.subpath ? { subpath: parsed.subpath } : {}),
          });
          return yield* useBundle(bundle);
        }
        const apiBundle = yield* inspectGithubBundleViaApi(parsed, downloadAllFilesOnApiFallback);
        return yield* useBundle(apiBundle);
      }),
    );
  });

  const syncSingleSkill = Effect.fn("AgentSkills.syncSingleSkill")(function* (
    slug: string,
    wantedTargets: ReadonlyArray<AgentSkillTargetId>,
  ) {
    let sourceDir: string | null = null;
    for (const def of TARGET_DEFS) {
      const candidate = path.join(homeDir, def.skillsRel, slug);
      const exists = yield* fs
        .exists(path.join(candidate, "SKILL.md"))
        .pipe(Effect.orElseSucceed(() => false));
      if (exists) {
        sourceDir = candidate;
        break;
      }
    }
    if (!sourceDir) return false;
    const wanted = new Set(wantedTargets);
    for (const target of wanted) {
      const dest = path.join(targetDir(target), slug);
      // Dereference symlinks so providers like Antigravity never deny reads escaping their root.
      yield* copyDirectoryDereferenced(sourceDir, dest);
    }
    for (const def of TARGET_DEFS) {
      if (wanted.has(def.id)) continue;
      const dir = path.join(homeDir, def.skillsRel, slug);
      const exists = yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
      if (exists) {
        yield* fs
          .remove(dir, { recursive: true })
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
      }
    }
    return true;
  });

  const listAll = Effect.fn("AgentSkills.list")(function* () {
    const targets: AgentSkillTargetInfo[] = [];
    const sourceRecords = yield* readSkillSourcesStore(homeDir);
    const skillMap = new Map<
      string,
      {
        name: string;
        description: string;
        targets: Set<AgentSkillTargetId>;
        primaryPath: string;
      }
    >();

    for (const def of TARGET_DEFS) {
      let detected = false;
      for (const parentRel of def.parentRels) {
        const exists = yield* fs
          .exists(path.join(homeDir, parentRel))
          .pipe(Effect.orElseSucceed(() => false));
        if (exists) {
          detected = true;
          break;
        }
      }
      const skillsPath = path.join(homeDir, def.skillsRel);
      let skillCount = 0;

      const entries = yield* fs.readDirectory(skillsPath).pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        const skillMdPath = path.join(skillsPath, entry, "SKILL.md");
        const exists = yield* fs.exists(skillMdPath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) continue;
        skillCount += 1;
        const raw = yield* fs.readFileString(skillMdPath).pipe(Effect.orElseSucceed(() => ""));
        const parsed = parseSkillMarkdown(raw, entry);
        const existing = skillMap.get(entry);
        if (existing) {
          existing.targets.add(def.id);
          if (!existing.description && parsed.description) {
            existing.description = parsed.description;
          }
        } else {
          skillMap.set(entry, {
            name: parsed.name,
            description: parsed.description,
            targets: new Set([def.id]),
            primaryPath: skillMdPath,
          });
        }
      }

      targets.push({
        id: def.id,
        label: def.label,
        directory: skillsPath,
        detected,
        skillCount,
      });
    }

    const skills: InstalledAgentSkill[] = [...skillMap.entries()]
      .map(([id, value]) => {
        const record = sourceRecords[id];
        return {
          id,
          name: value.name,
          description: value.description,
          targets: AGENT_SKILL_TARGETS.filter((t) => value.targets.has(t)),
          primaryPath: value.primaryPath,
          ...(record ? { source: record.source, sourceName: record.sourceName } : {}),
        };
      })
      .toSorted((a, b) => a.name.localeCompare(b.name));

    return { _tag: "listed" as const, targets, skills };
  });

  switch (input._tag) {
    case "list": {
      return yield* listAll();
    }
    case "read": {
      const slug = input.skillId.trim();
      if (!isSafeSkillSlug(slug)) return yield* fail("Invalid skill identifier.");
      const installedTargets: AgentSkillTargetId[] = [];
      let primaryPath: string | null = null;
      let rawContent = "";
      for (const def of TARGET_DEFS) {
        const mdPath = path.join(homeDir, def.skillsRel, slug, "SKILL.md");
        const exists = yield* fs.exists(mdPath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) continue;
        installedTargets.push(def.id);
        if (primaryPath === null) {
          primaryPath = mdPath;
          rawContent = yield* fs.readFileString(mdPath).pipe(Effect.orElseSucceed(() => ""));
        }
      }
      if (primaryPath === null) {
        return yield* fail(`Skill "${slug}" was not found.`);
      }
      const parsed = parseSkillMarkdown(rawContent, slug);
      return {
        _tag: "detail" as const,
        skill: {
          id: slug,
          name: parsed.name,
          description: parsed.description,
          instructions: parsed.instructions,
          rawContent,
          targets: installedTargets,
          primaryPath,
        },
      };
    }
    case "save": {
      const slug = input.skillId ? input.skillId.trim() : sanitizeSkillSlug(input.name);
      if (!isSafeSkillSlug(slug)) {
        return yield* fail("Skill name must contain letters or numbers.");
      }
      const targets = input.targets.length > 0 ? input.targets : (["agents"] as const);
      const markdown = formatSkillMarkdown(input.name, input.description, input.instructions);
      for (const target of targets) {
        const dir = path.join(targetDir(target), slug);
        const isSymlink = yield* fs.readLink(dir).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (isSymlink) {
          // Materialize symlinked skills before editing so external plugin sources stay untouched.
          yield* copyDirectoryDereferenced(dir, dir);
        } else {
          yield* fs
            .makeDirectory(dir, { recursive: true })
            .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        }
        yield* fs
          .writeFileString(path.join(dir, "SKILL.md"), markdown)
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
      }
      return yield* listAll();
    }
    case "remove": {
      const slug = input.skillId.trim();
      if (!isSafeSkillSlug(slug)) return yield* fail("Invalid skill identifier.");
      const targets =
        input.targets && input.targets.length > 0 ? input.targets : AGENT_SKILL_TARGETS;
      for (const target of targets) {
        const dir = path.join(targetDir(target), slug);
        const exists = yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
        if (exists) {
          yield* fs
            .remove(dir, { recursive: true })
            .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        }
      }
      if (!input.targets || input.targets.length === 0) {
        const store = yield* readSkillSourcesStore(homeDir);
        if (slug in store) {
          delete store[slug];
          yield* writeSkillSourcesStore(homeDir, store);
        }
      }
      return yield* listAll();
    }
    case "syncTargets": {
      const slug = input.skillId.trim();
      if (!isSafeSkillSlug(slug)) return yield* fail("Invalid skill identifier.");
      const synced = yield* syncSingleSkill(slug, input.targets);
      if (!synced) return yield* fail(`Skill "${slug}" was not found.`);
      return yield* listAll();
    }
    case "searchOnline": {
      const rawQuery = input.query.trim();
      const effectiveQuery = rawQuery || DEFAULT_ONLINE_QUERY;
      const limit = Math.max(1, Math.min(48, input.limit ?? 24));
      const url = `https://skills.sh/api/search?q=${encodeURIComponent(effectiveQuery)}&limit=${limit}`;
      const body = yield* fetchText(url).pipe(Effect.orElseSucceed(() => null));
      if (!body) {
        return yield* fail(
          "Could not reach the online skills registry (skills.sh). Check network connectivity.",
        );
      }
      const parsed = yield* decodeSkillsShSearch(body).pipe(Effect.orElseSucceed(() => null));
      const items: OnlineAgentSkillItem[] = [];
      const seen = new Set<string>();
      for (const row of parsed?.skills ?? []) {
        if (!row.source || !row.skillId || !row.name) continue;
        const id = row.id ?? `${row.source}/${row.skillId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        items.push({
          id,
          skillId: row.skillId,
          name: row.name,
          source: row.source,
          installs:
            typeof row.installs === "number" && Number.isFinite(row.installs)
              ? Math.round(row.installs)
              : 0,
        });
      }
      return { _tag: "online" as const, query: rawQuery, items };
    }
    case "previewOnline": {
      const resolved = yield* resolveOnlineSkill(input.source, input.skillId);
      const parsed = parseSkillMarkdown(resolved.skillMarkdown, input.skillId);
      return {
        _tag: "preview" as const,
        source: input.source,
        skillId: input.skillId,
        name: parsed.name,
        description: parsed.description,
        instructions: parsed.instructions,
        files: resolved.files.map((file) => file.relativePath),
      };
    }
    case "installOnline": {
      const slug = sanitizeSkillSlug(input.skillId);
      if (!isSafeSkillSlug(slug)) return yield* fail("Invalid skill identifier.");
      const targets = input.targets.length > 0 ? input.targets : (["agents"] as const);
      const resolved = yield* resolveOnlineSkill(input.source, input.skillId);
      for (const target of targets) {
        const destRoot = path.join(targetDir(target), slug);
        yield* fs
          .makeDirectory(destRoot, { recursive: true })
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        for (const file of resolved.files) {
          const destFile = path.join(destRoot, file.relativePath);
          yield* fs
            .makeDirectory(path.dirname(destFile), { recursive: true })
            .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
          yield* fs
            .writeFileString(destFile, file.content)
            .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        }
      }
      const source = canonicalSourceId(input.source);
      const store = yield* readSkillSourcesStore(homeDir);
      store[slug] = {
        source,
        sourceName: source,
        installedAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* writeSkillSourcesStore(homeDir, store);
      return yield* listAll();
    }
    case "inspectSource": {
      return yield* withInspectedSource(input.source, false, (bundle) =>
        Effect.succeed({
          _tag: "sourceInspected" as const,
          source: bundle.source,
          repoUrl: bundle.repoUrl,
          name: bundle.name,
          description: bundle.description,
          ...(bundle.version ? { version: bundle.version } : {}),
          hasPluginExtras: bundle.hasPluginExtras,
          skills: bundle.skills.map((item) => item.summary),
        }),
      );
    }
    case "installSource": {
      const targets = input.targets.length > 0 ? input.targets : (["agents"] as const);
      const wantedIds =
        input.skillIds && input.skillIds.length > 0
          ? new Set(input.skillIds.map((id) => sanitizeSkillSlug(id)))
          : null;
      return yield* withInspectedSource(input.source, true, (bundle) =>
        Effect.gen(function* () {
          const selected = wantedIds
            ? bundle.skills.filter((item) => wantedIds.has(item.summary.skillId))
            : bundle.skills;
          if (selected.length === 0) {
            return yield* fail(`No matching skills selected from ${bundle.source}.`);
          }
          const store = yield* readSkillSourcesStore(homeDir);
          const installedAt = DateTime.formatIso(yield* DateTime.now);
          for (const item of selected) {
            const slug = item.summary.skillId;
            if (!isSafeSkillSlug(slug)) continue;
            for (const target of targets) {
              const destRoot = path.join(targetDir(target), slug);
              if (item.localDir) {
                yield* copyDirectoryDereferenced(item.localDir, destRoot);
              } else if (item.files) {
                yield* fs
                  .makeDirectory(destRoot, { recursive: true })
                  .pipe(
                    Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })),
                  );
                for (const file of item.files) {
                  const destFile = path.join(destRoot, file.relativePath);
                  yield* fs
                    .makeDirectory(path.dirname(destFile), { recursive: true })
                    .pipe(
                      Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })),
                    );
                  yield* fs
                    .writeFileString(destFile, file.content)
                    .pipe(
                      Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })),
                    );
                }
              }
            }
            store[slug] = {
              source: bundle.source,
              sourceName: bundle.name,
              installedAt,
            };
          }
          yield* writeSkillSourcesStore(homeDir, store);
          return yield* listAll();
        }),
      );
    }
    case "syncSource": {
      const source = canonicalSourceId(input.source);
      const store = yield* readSkillSourcesStore(homeDir);
      const slugs = Object.entries(store)
        .filter(([, record]) => record.source === source)
        .map(([slug]) => slug);
      if (slugs.length === 0) {
        return yield* fail(`No installed skills found for bundle "${source}".`);
      }
      for (const slug of slugs) {
        yield* syncSingleSkill(slug, input.targets);
      }
      return yield* listAll();
    }
    case "removeSource": {
      const source = canonicalSourceId(input.source);
      const store = yield* readSkillSourcesStore(homeDir);
      const slugs = Object.entries(store)
        .filter(([, record]) => record.source === source)
        .map(([slug]) => slug);
      const targets =
        input.targets && input.targets.length > 0 ? input.targets : AGENT_SKILL_TARGETS;
      for (const slug of slugs) {
        for (const target of targets) {
          const dir = path.join(targetDir(target), slug);
          const exists = yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
          if (exists) {
            yield* fs
              .remove(dir, { recursive: true })
              .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
          }
        }
        if (!input.targets || input.targets.length === 0) {
          delete store[slug];
        }
      }
      if (!input.targets || input.targets.length === 0) {
        yield* writeSkillSourcesStore(homeDir, store);
      }
      return yield* listAll();
    }
  }
});
