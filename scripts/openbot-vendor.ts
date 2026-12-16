// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A git-driven copy tool, run with plain node.
/**
 * Keeps `packages/openbot-vendor` byte-identical to OpenBot so its fixes keep merging in: `sync`
 * three-way merges each file so `T3-PATCH` edits survive. Imports stop at `cuts`, OpenBot runtime
 * modules that T3 replaces with its own file at the same path.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

type FileStatus = "verbatim" | "patched" | "shim";

export interface VendorManifest {
  upstreamSha?: string | undefined;
  entries: string[];
  cuts: string[];
  /** Package name → its folder in the OpenBot repo; subpaths resolve through its `exports`. */
  packages: Record<string, string>;
  files: Record<string, { status: FileStatus }>;
}

export interface SyncReport {
  updated: string[];
  merged: string[];
  conflicts: string[];
  added: string[];
  removed: string[];
  cutsChanged: string[];
}

const MANIFEST = "vendor.json";
const SOURCE_EXTENSIONS = [".ts", ".tsx", "/index.ts", ""];
const IMPORT_PATTERN = /(?:\bfrom|\bimport)\s*\(?\s*"([^"]+)"/g;

export function readVendorManifest(dest: string): VendorManifest {
  const manifest = JSON.parse(
    NodeFS.readFileSync(NodePath.join(dest, MANIFEST), "utf8"),
  ) as Partial<VendorManifest>;
  return {
    upstreamSha: manifest.upstreamSha,
    entries: manifest.entries ?? [],
    cuts: manifest.cuts ?? [],
    packages: manifest.packages ?? {},
    files: manifest.files ?? {},
  };
}

function writeManifest(dest: string, manifest: VendorManifest): void {
  const files = Object.fromEntries(
    Object.entries(manifest.files).toSorted(([left], [right]) => left.localeCompare(right)),
  );
  NodeFS.writeFileSync(
    NodePath.join(dest, MANIFEST),
    `${JSON.stringify({ ...manifest, files }, null, 2)}\n`,
  );
}

class Upstream {
  readonly #source: string;
  readonly #sha: string;
  readonly #paths: ReadonlySet<string>;

  constructor(source: string, sha: string) {
    this.#source = source;
    this.#sha = this.#git("rev-parse", `${sha}^{commit}`);
    this.#paths = new Set(this.#git("ls-tree", "-r", "--name-only", this.#sha).split("\n"));
  }

  get sha(): string {
    return this.#sha;
  }

  has(path: string): boolean {
    return this.#paths.has(path);
  }

  read(path: string): string {
    return NodeChildProcess.execFileSync("git", ["show", `${this.#sha}:${path}`], {
      cwd: this.#source,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  #git(...args: string[]): string {
    return NodeChildProcess.execFileSync("git", args, {
      cwd: this.#source,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  }
}

function resolveFile(upstream: Upstream, base: string): string | undefined {
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = `${base}${extension}`;
    if (upstream.has(candidate)) return candidate;
  }
  return undefined;
}

function resolvePackage(
  upstream: Upstream,
  packages: Record<string, string>,
  specifier: string,
): string | undefined {
  const name = Object.keys(packages)
    .filter((key) => specifier == key || specifier.startsWith(`${key}/`))
    .toSorted((left, right) => right.length - left.length)[0];
  if (name == undefined) return undefined;
  const folder = packages[name]!;
  const subpath = `.${specifier.slice(name.length)}`;
  const manifestPath = `${folder}/package.json`;
  const exports = upstream.has(manifestPath)
    ? (JSON.parse(upstream.read(manifestPath)) as { exports?: Record<string, unknown> }).exports
    : undefined;
  const target = exports?.[subpath];
  if (typeof target == "string") return resolveFile(upstream, NodePath.posix.join(folder, target));
  return resolveFile(upstream, NodePath.posix.join(folder, "src", subpath));
}

function importsOf(text: string): string[] {
  return [...text.matchAll(IMPORT_PATTERN)].map((match) => match[1]!);
}

/** The files reachable from the entries, stopping at cuts. */
function closure(upstream: Upstream, manifest: VendorManifest): string[] {
  const cuts = new Set(manifest.cuts);
  const seen = new Set<string>();
  const pending = [...manifest.entries];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (seen.has(path) || cuts.has(path)) continue;
    if (!upstream.has(path)) throw new Error(`${path} is not in OpenBot at ${upstream.sha}`);
    seen.add(path);
    for (const specifier of importsOf(upstream.read(path))) {
      const target = specifier.startsWith(".")
        ? resolveFile(upstream, NodePath.posix.join(NodePath.posix.dirname(path), specifier))
        : resolvePackage(upstream, manifest.packages, specifier);
      if (target != undefined) pending.push(target);
    }
  }
  return [...seen].toSorted();
}

function writeFile(dest: string, path: string, text: string): void {
  const target = NodePath.join(dest, path);
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
  NodeFS.writeFileSync(target, text);
}

function readLocal(dest: string, path: string): string | undefined {
  const target = NodePath.join(dest, path);
  return NodeFS.existsSync(target) ? NodeFS.readFileSync(target, "utf8") : undefined;
}

function shimStatuses(dest: string, manifest: VendorManifest): VendorManifest["files"] {
  return Object.fromEntries(
    manifest.cuts
      .filter((path) => readLocal(dest, path) != undefined)
      .map((path) => [path, { status: "shim" as const }]),
  );
}

export function importVendor(input: { source: string; sha: string; dest: string }): void {
  const manifest = readVendorManifest(input.dest);
  const upstream = new Upstream(input.source, input.sha);
  const files: VendorManifest["files"] = shimStatuses(input.dest, manifest);
  for (const path of closure(upstream, manifest)) {
    writeFile(input.dest, path, upstream.read(path));
    files[path] = { status: "verbatim" };
  }
  writeManifest(input.dest, { ...manifest, upstreamSha: upstream.sha, files });
}

function mergeFile(
  ours: string,
  base: string,
  theirs: string,
): { text: string; conflicted: boolean } {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "openbot-merge-"));
  const paths = ["ours", "base", "theirs"].map((name) => NodePath.join(directory, name));
  [ours, base, theirs].forEach((text, index) => NodeFS.writeFileSync(paths[index]!, text));
  const result = NodeChildProcess.spawnSync(
    "git",
    ["merge-file", "-p", "-L", "T3", "-L", "base", "-L", "OpenBot", ...paths],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  NodeFS.rmSync(directory, { recursive: true, force: true });
  if (result.status == null || result.status < 0) throw new Error(result.stderr);
  return { text: result.stdout, conflicted: result.status > 0 };
}

const exportLines = (text: string) =>
  new Set(text.split("\n").filter((line) => line.startsWith("export ")));

function exportsChanged(before: string | undefined, after: string | undefined): boolean {
  if (before == undefined || after == undefined) return before != after;
  const left = exportLines(before);
  const right = exportLines(after);
  return left.size != right.size || [...left].some((line) => !right.has(line));
}

export function syncVendor(input: { source: string; sha: string; dest: string }): SyncReport {
  const manifest = readVendorManifest(input.dest);
  if (manifest.upstreamSha == undefined) throw new Error("Run `import` before `sync`.");
  const previous = new Upstream(input.source, manifest.upstreamSha);
  const next = new Upstream(input.source, input.sha);
  const report: SyncReport = {
    updated: [],
    merged: [],
    conflicts: [],
    added: [],
    removed: [],
    cutsChanged: [],
  };
  const files: VendorManifest["files"] = shimStatuses(input.dest, manifest);
  const paths = closure(next, manifest);
  for (const path of paths) {
    const theirs = next.read(path);
    const known = manifest.files[path] != undefined && previous.has(path);
    const ours = readLocal(input.dest, path);
    if (!known || ours == undefined) {
      writeFile(input.dest, path, theirs);
      files[path] = { status: "verbatim" };
      report.added.push(path);
      continue;
    }
    const base = previous.read(path);
    if (ours == theirs) {
      files[path] = { status: "verbatim" };
      continue;
    }
    if (ours == base) {
      writeFile(input.dest, path, theirs);
      files[path] = { status: "verbatim" };
      report.updated.push(path);
      continue;
    }
    if (base == theirs) {
      files[path] = { status: "patched" };
      continue;
    }
    const merge = mergeFile(ours, base, theirs);
    writeFile(input.dest, path, merge.text);
    files[path] = { status: merge.text == theirs ? "verbatim" : "patched" };
    (merge.conflicted ? report.conflicts : report.merged).push(path);
  }
  const kept = new Set(paths);
  for (const [path, entry] of Object.entries(manifest.files)) {
    if (entry.status == "shim" || kept.has(path)) continue;
    NodeFS.rmSync(NodePath.join(input.dest, path), { force: true });
    report.removed.push(path);
  }
  for (const cut of manifest.cuts) {
    const before = previous.has(cut) ? previous.read(cut) : undefined;
    const after = next.has(cut) ? next.read(cut) : undefined;
    if (exportsChanged(before, after)) report.cutsChanged.push(cut);
  }
  writeManifest(input.dest, { ...manifest, upstreamSha: next.sha, files });
  return report;
}

function argument(args: string[], name: string, fallback?: string): string {
  const index = args.indexOf(`--${name}`);
  const value = index >= 0 ? args[index + 1] : fallback;
  if (value == undefined) throw new Error(`--${name} is required`);
  return value;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  const input = {
    source: NodePath.resolve(argument(args, "source", "../openbot")),
    sha: argument(args, "sha", "upstream/main"),
    dest: NodePath.resolve(argument(args, "dest", "packages/openbot-vendor")),
  };
  const rebuild = () =>
    NodeChildProcess.execFileSync("vp", ["pack"], { cwd: input.dest, stdio: "inherit" });
  if (command == "import") {
    importVendor(input);
    rebuild();
    console.log(`Imported OpenBot ${readVendorManifest(input.dest).upstreamSha}.`);
  } else if (command == "sync") {
    const report = syncVendor(input);
    rebuild();
    for (const [kind, paths] of Object.entries(report))
      for (const path of paths) console.log(`${kind}: ${path}`);
    const attention = report.conflicts.length + report.cutsChanged.length;
    console.log(
      attention == 0
        ? `Synced to ${readVendorManifest(input.dest).upstreamSha}.`
        : `Synced with ${report.conflicts.length} conflict(s) and ${report.cutsChanged.length} changed cut(s) to resolve.`,
    );
    process.exitCode = attention == 0 ? 0 : 1;
  } else {
    console.error(
      "Usage: node scripts/openbot-vendor.ts <import|sync> [--source] [--sha] [--dest]",
    );
    process.exitCode = 2;
  }
}
