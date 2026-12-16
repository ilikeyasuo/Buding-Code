// oxlint-disable effecttsgo/node-builtin-import -- Drives the vendor script against throwaway git repositories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { importVendor, readVendorManifest, syncVendor } from "./openbot-vendor.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0))
    NodeFS.rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "openbot-vendor-"));
  temporaryDirectories.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]): string {
  return NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commitFiles(repo: string, files: Record<string, string>, message: string): string {
  for (const [path, text] of Object.entries(files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(repo, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(repo, path), text);
  }
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

const B_ORIGINAL = [
  'import { cut } from "./cut";',
  'import { label } from "@up/lib/label";',
  "export const first = 1;",
  "export const middle = cut + label;",
  "export const last = 3;",
  "",
].join("\n");

function upstream(): { repo: string; base: string } {
  const repo = temporaryDirectory();
  git(repo, "init", "-q");
  const base = commitFiles(
    repo,
    {
      "src/a.ts": 'import { first } from "./b";\nexport const a = first;\n',
      "src/b.ts": B_ORIGINAL,
      "src/cut.ts": "export const cut = 2;\n",
      "src/c.ts": "export const unused = true;\n",
      "lib/package.json": JSON.stringify({ exports: { "./label": "./src/label-text.ts" } }),
      "lib/src/label-text.ts": 'export const label = "x";\n',
    },
    "base",
  );
  return { repo, base };
}

function vendorDestination(): string {
  const dest = temporaryDirectory();
  NodeFS.writeFileSync(
    NodePath.join(dest, "vendor.json"),
    JSON.stringify({
      entries: ["src/a.ts"],
      cuts: ["src/cut.ts"],
      packages: { "@up/lib": "lib" },
    }),
  );
  return dest;
}

const read = (dest: string, path: string) => NodeFS.readFileSync(NodePath.join(dest, path), "utf8");

describe("openbot-vendor", () => {
  it("copies only the import closure, byte for byte, and stops at cuts", () => {
    const { repo, base } = upstream();
    const dest = vendorDestination();

    importVendor({ source: repo, sha: base, dest });

    expect(read(dest, "src/a.ts")).toBe(git(repo, "show", `${base}:src/a.ts`) + "\n");
    expect(read(dest, "src/b.ts")).toBe(B_ORIGINAL);
    expect(read(dest, "lib/src/label-text.ts")).toBe('export const label = "x";\n');
    expect(NodeFS.existsSync(NodePath.join(dest, "src/c.ts"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(dest, "src/cut.ts"))).toBe(false);
    const manifest = readVendorManifest(dest);
    expect(manifest.upstreamSha).toBe(base);
    expect(manifest.files).toEqual({
      "src/a.ts": { status: "verbatim" },
      "src/b.ts": { status: "verbatim" },
      "lib/src/label-text.ts": { status: "verbatim" },
    });
  });

  it("merges an upstream change into a locally patched file", () => {
    const { repo, base } = upstream();
    const dest = vendorDestination();
    importVendor({ source: repo, sha: base, dest });
    NodeFS.writeFileSync(
      NodePath.join(dest, "src/b.ts"),
      B_ORIGINAL.replace("export const first = 1;", "export const first = 1; // T3-PATCH: local"),
    );
    const next = commitFiles(
      repo,
      { "src/b.ts": B_ORIGINAL.replace("export const last = 3;", "export const last = 4;") },
      "upstream fix",
    );

    const report = syncVendor({ source: repo, sha: next, dest });

    expect(report.conflicts).toEqual([]);
    expect(report.merged).toEqual(["src/b.ts"]);
    expect(read(dest, "src/b.ts")).toContain("// T3-PATCH: local");
    expect(read(dest, "src/b.ts")).toContain("export const last = 4;");
    expect(readVendorManifest(dest).files["src/b.ts"]).toEqual({ status: "patched" });
    expect(readVendorManifest(dest).upstreamSha).toBe(next);
  });

  it("updates untouched files and reports conflicts with markers", () => {
    const { repo, base } = upstream();
    const dest = vendorDestination();
    importVendor({ source: repo, sha: base, dest });
    NodeFS.writeFileSync(
      NodePath.join(dest, "src/b.ts"),
      B_ORIGINAL.replace("export const last = 3;", "export const last = 30;"),
    );
    const next = commitFiles(
      repo,
      {
        "src/a.ts": 'import { first } from "./b";\nexport const a = first + 1;\n',
        "src/b.ts": B_ORIGINAL.replace("export const last = 3;", "export const last = 4;"),
      },
      "upstream change",
    );

    const report = syncVendor({ source: repo, sha: next, dest });

    expect(report.updated).toEqual(["src/a.ts"]);
    expect(read(dest, "src/a.ts")).toContain("first + 1");
    expect(report.conflicts).toEqual(["src/b.ts"]);
    expect(read(dest, "src/b.ts")).toContain("<<<<<<<");
  });

  it("copies files a new import pulls in and reports them", () => {
    const { repo, base } = upstream();
    const dest = vendorDestination();
    importVendor({ source: repo, sha: base, dest });
    const next = commitFiles(
      repo,
      {
        "src/a.ts":
          'import { first } from "./b";\nimport { d } from "./d";\nexport const a = first + d;\n',
        "src/d.ts": "export const d = 4;\n",
      },
      "new dependency",
    );

    const report = syncVendor({ source: repo, sha: next, dest });

    expect(report.added).toEqual(["src/d.ts"]);
    expect(read(dest, "src/d.ts")).toBe("export const d = 4;\n");
    expect(readVendorManifest(dest).files["src/d.ts"]).toEqual({ status: "verbatim" });
  });

  it("reports a cut whose exports changed", () => {
    const { repo, base } = upstream();
    const dest = vendorDestination();
    importVendor({ source: repo, sha: base, dest });
    const next = commitFiles(
      repo,
      { "src/cut.ts": "export const cut = 2;\nexport function more(): number { return 1; }\n" },
      "cut grows",
    );

    const report = syncVendor({ source: repo, sha: next, dest });

    expect(report.cutsChanged).toEqual(["src/cut.ts"]);
  });

  it("never overwrites a shim file that sits at a cut path", () => {
    const { repo, base } = upstream();
    const dest = vendorDestination();
    NodeFS.mkdirSync(NodePath.join(dest, "src"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dest, "src/cut.ts"), "export const cut = 99; // ours\n");

    importVendor({ source: repo, sha: base, dest });

    expect(read(dest, "src/cut.ts")).toBe("export const cut = 99; // ours\n");
    expect(readVendorManifest(dest).files["src/cut.ts"]).toEqual({ status: "shim" });
  });
});
