import * as NodeOS from "node:os";
import {
  AGENT_SKILL_TARGETS,
  AgentSkillsError,
  type AgentSkillTargetId,
  type AgentSkillTargetInfo,
  type AgentSkillsAction,
  type AgentSkillsResult,
  type InstalledAgentSkill,
  type OnlineAgentSkillItem,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

interface TargetDef {
  readonly id: AgentSkillTargetId;
  readonly label: string;
  readonly parentRel: string;
  readonly skillsRel: string;
}

const TARGET_DEFS: ReadonlyArray<TargetDef> = [
  { id: "agents", label: "Universal (.agents)", parentRel: ".agents", skillsRel: ".agents/skills" },
  { id: "claude", label: "Claude Code", parentRel: ".claude", skillsRel: ".claude/skills" },
  { id: "codex", label: "Codex", parentRel: ".codex", skillsRel: ".codex/skills" },
  { id: "cursor", label: "Cursor", parentRel: ".cursor", skillsRel: ".cursor/skills" },
  { id: "opencode", label: "OpenCode", parentRel: ".opencode", skillsRel: ".opencode/skills" },
  {
    id: "gemini",
    label: "Antigravity / Gemini",
    parentRel: ".gemini",
    skillsRel: ".gemini/skills",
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
  | { readonly kind: "github"; readonly owner: string; readonly repo: string }
  | { readonly kind: "domain"; readonly host: string; readonly pathPrefix: string };

function isLikelySkillMarkdown(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (/^<!doctype\s+html\b|^<html\b/iu.test(trimmed)) return false;
  return true;
}

function parseSkillSource(source: string): ParsedSkillSource | null {
  const raw = source.trim();
  const hadGitHubOrigin = /^https?:\/\/(?:www\.)?github\.com\//iu.test(raw);
  const cleaned = raw
    .replace(/^https?:\/\/(?:www\.)?github\.com\//iu, "")
    .replace(/^https?:\/\//iu, "")
    .replace(/\.git$/iu, "")
    .replace(/^\/+|\/+$/gu, "");
  const parts = cleaned.split("/").filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  const first = parts[0] ?? "";
  if (!hadGitHubOrigin && first.includes(".") && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/u.test(first)) {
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
  const repo = parts[1] ?? "";
  if (!/^[a-zA-Z0-9_-]+$/u.test(owner) || !/^[a-zA-Z0-9._-]+$/u.test(repo)) return null;
  return { kind: "github", owner, repo };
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

export const handleAgentSkillsAction = Effect.fn("AgentSkills.action")(function* (
  input: AgentSkillsAction,
): Effect.fn.Return<AgentSkillsResult, AgentSkillsError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = NodeOS.homedir();

  const targetDir = (target: AgentSkillTargetId) => {
    const def = TARGET_DEFS.find((item) => item.id === target) ?? TARGET_DEFS[0]!;
    return path.join(homeDir, def.skillsRel);
  };

  const listAll = Effect.fn("AgentSkills.list")(function* () {
    const targets: AgentSkillTargetInfo[] = [];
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
      const parentPath = path.join(homeDir, def.parentRel);
      const skillsPath = path.join(homeDir, def.skillsRel);
      const detected = yield* fs.exists(parentPath).pipe(Effect.orElseSucceed(() => false));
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
      .map(([id, value]) => ({
        id,
        name: value.name,
        description: value.description,
        targets: AGENT_SKILL_TARGETS.filter((t) => value.targets.has(t)),
        primaryPath: value.primaryPath,
      }))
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
        yield* fs
          .makeDirectory(dir, { recursive: true })
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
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
      return yield* listAll();
    }
    case "syncTargets": {
      const slug = input.skillId.trim();
      if (!isSafeSkillSlug(slug)) return yield* fail("Invalid skill identifier.");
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
      if (!sourceDir) return yield* fail(`Skill "${slug}" was not found.`);
      const wanted = new Set(input.targets);
      for (const target of wanted) {
        const dest = path.join(targetDir(target), slug);
        if (dest === sourceDir) continue;
        yield* fs
          .makeDirectory(path.dirname(dest), { recursive: true })
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
        yield* fs
          .copy(sourceDir, dest, { overwrite: true })
          .pipe(Effect.mapError((cause) => new AgentSkillsError({ message: String(cause) })));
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
      return yield* listAll();
    }
  }
});
