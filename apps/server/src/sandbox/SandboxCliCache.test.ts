import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import { ANTIGRAVITY_CLI_MANIFEST_BASE } from "../provider/antigravityCliRelease.ts";
import * as SandboxCliCache from "./SandboxCliCache.ts";

// One regular member, `antigravity`, holding "antigravity runtime\n".
const cliTarball = Buffer.from(
  "H4sIAAAAAAACE+3RMQ7CQAwEQNe8Ik8wgYj3XIFQCiiOCxK/56CJRA9CYqZZrxsXLpc2n2q5ze0en5LdYZpe2b1n5rhf5+d+m+MuY8j4guXaSu3n4z+V9f9DXXo5HzcBAAAAAAAAAADAz3sA56lbdQAoAAA=",
  "base64",
);
const expectedBinary = "antigravity runtime\n";

const manifestFor = (input: {
  readonly version: string;
  readonly arch: "x64" | "arm64";
  readonly sha512: string;
}) => {
  const folder = input.arch === "arm64" ? "linux-arm" : "linux-x64";
  return {
    version: input.version,
    url: `https://storage.googleapis.com/antigravity-public/antigravity-cli/${input.version}-123/${folder}/cli_linux_${input.arch}.tar.gz`,
    sha512: input.sha512,
  };
};

const sha512Hex = Effect.fn("test.sha512Hex")(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest;
  return Hex.encode(yield* digest.digest(Digest.sha512, bytes).pipe(Effect.orDie));
});

const makeCacheHarness = (input: {
  readonly httpClient: HttpClient.HttpClient;
  readonly baseDir?: string;
}) =>
  Effect.gen(function* () {
    const serverConfigLayer = input.baseDir
      ? ServerConfig.layerTest(process.cwd(), input.baseDir)
      : ServerConfig.layerTest(process.cwd(), { prefix: "bud-sandbox-cli-cache-" });
    const context = yield* Layer.build(
      SandboxCliCache.layer.pipe(
        Layer.provideMerge(serverConfigLayer),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, input.httpClient)),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    );
    const cache = yield* Effect.service(SandboxCliCache.SandboxCliCache).pipe(
      Effect.provide(context),
    );
    const config = yield* Effect.service(ServerConfig.ServerConfig).pipe(Effect.provide(context));
    return { cache, stateDir: config.stateDir };
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

describe("SandboxCliCache", () => {
  it.effect(
    "downloads, verifies SHA-512, extracts into version dir, and atomically updates current symlink",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const digest = yield* sha512Hex(cliTarball);
        const manifest = manifestFor({ version: "1.5.5", arch: "arm64", sha512: digest });
        const requestedUrls: Array<string> = [];

        const httpClient = HttpClient.make((request) => {
          requestedUrls.push(request.url);
          if (request.url === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_arm64.json`) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(manifest), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            );
          }
          if (request.url === manifest.url) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(cliTarball, {
                  status: 200,
                  headers: { "content-type": "application/gzip" },
                }),
              ),
            );
          }
          return Effect.die(`Unexpected URL: ${request.url}`);
        });

        const { cache, stateDir } = yield* makeCacheHarness({ httpClient });
        const result = yield* cache.ensureAntigravityLinuxBinary({ arch: "arm64" });

        const expectedMountDir = path.join(stateDir, "sandboxes", "cli-cache");
        const expectedAntigravityDir = path.join(expectedMountDir, "antigravity");
        const expectedExecutable = path.join(expectedAntigravityDir, "1.5.5", "antigravity");
        const expectedCurrent = path.join(expectedAntigravityDir, "current");

        expect(cache.cliCacheMountDir).toBe(expectedMountDir);
        expect(cache.antigravityCacheDir).toBe(expectedAntigravityDir);
        expect(result).toEqual({
          version: "1.5.5",
          arch: "arm64",
          executablePath: expectedExecutable,
          currentLinkPath: expectedCurrent,
          cliCacheMountDir: expectedMountDir,
          antigravityCacheDir: expectedAntigravityDir,
          reused: false,
        });
        expect(requestedUrls).toEqual([
          `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_arm64.json`,
          manifest.url,
        ]);
        expect(yield* fs.readFileString(expectedExecutable)).toBe(expectedBinary);
        expect(((yield* fs.stat(expectedExecutable)).mode & 0o111) !== 0).toBe(true);
        expect(yield* fs.readLink(expectedCurrent)).toBe("1.5.5");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "rejects mismatched SHA-512 digest without activating or overwriting current symlink",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "bud-sandbox-cli-cache-bad-" }),
        );
        const rootDir = path.join(baseDir, "userdata", "sandboxes", "cli-cache", "antigravity");
        const previousDir = path.join(rootDir, "1.5.3");
        const currentLink = path.join(rootDir, "current");
        yield* fs.makeDirectory(previousDir, { recursive: true });
        yield* fs.writeFileString(path.join(previousDir, "antigravity"), "previous", {
          mode: 0o755,
        });
        yield* fs.symlink("1.5.3", currentLink);

        const badManifest = manifestFor({
          version: "1.5.6",
          arch: "x64",
          sha512: "0".repeat(128),
        });
        const httpClient = HttpClient.make((request) => {
          if (request.url === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_amd64.json`) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(badManifest), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(cliTarball, { status: 200 })),
          );
        });

        const { cache } = yield* makeCacheHarness({ httpClient, baseDir });
        const exit = yield* cache.ensureAntigravityLinuxBinary({ arch: "x64" }).pipe(Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* fs.exists(path.join(rootDir, "1.5.6"))).toBe(false);
        expect(yield* fs.readLink(currentLink)).toBe("1.5.3");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "reuses cached version without re-downloading when targetVersion is cached or matches manifest",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const digest = yield* sha512Hex(cliTarball);
        const manifest = manifestFor({ version: "1.5.5", arch: "x64", sha512: digest });
        let downloadCount = 0;
        let manifestCount = 0;

        const httpClient = HttpClient.make((request) => {
          if (request.url === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_amd64.json`) {
            manifestCount += 1;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(manifest), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            );
          }
          downloadCount += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(cliTarball, { status: 200 })),
          );
        });

        const { cache } = yield* makeCacheHarness({ httpClient });
        const first = yield* cache.ensureAntigravityLinuxBinary({ arch: "x64" });
        const second = yield* cache.ensureAntigravityLinuxBinary({ arch: "x64" });
        const third = yield* cache.ensureAntigravityLinuxBinary({
          arch: "x64",
          targetVersion: "1.5.5",
        });

        expect(first.reused).toBe(false);
        expect(second.reused).toBe(true);
        expect(third.reused).toBe(true);
        expect(downloadCount).toBe(1);
        expect(manifestCount).toBe(2);
        expect(yield* fs.readLink(path.join(first.antigravityCacheDir, "current"))).toBe("1.5.5");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "replaces incomplete version dir missing .install-complete.json and handles arch switch atomically",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const digest = yield* sha512Hex(cliTarball);
        const manifestX64 = manifestFor({ version: "1.5.5", arch: "x64", sha512: digest });
        const manifestArm64 = manifestFor({ version: "1.5.5", arch: "arm64", sha512: digest });
        let downloadCount = 0;

        const httpClient = HttpClient.make((request) => {
          if (request.url === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_amd64.json`) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(manifestX64), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            );
          }
          if (request.url === `${ANTIGRAVITY_CLI_MANIFEST_BASE}/linux_arm64.json`) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(manifestArm64), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            );
          }
          downloadCount += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(cliTarball, { status: 200 })),
          );
        });

        const { cache, stateDir } = yield* makeCacheHarness({ httpClient });
        const versionDir = path.join(stateDir, "sandboxes", "cli-cache", "antigravity", "1.5.5");
        yield* fs.makeDirectory(versionDir, { recursive: true });
        yield* fs.writeFileString(path.join(versionDir, "antigravity"), "stale", { mode: 0o755 });

        const repaired = yield* cache.ensureAntigravityLinuxBinary({
          arch: "x64",
          targetVersion: "1.5.5",
        });
        expect(repaired.reused).toBe(false);
        expect(yield* fs.readFileString(repaired.executablePath)).toBe(expectedBinary);

        const switched = yield* cache.ensureAntigravityLinuxBinary({
          arch: "arm64",
          targetVersion: "1.5.5",
        });
        expect(switched.reused).toBe(false);
        expect(switched.arch).toBe("arm64");
        expect(downloadCount).toBe(2);
        expect(yield* fs.readFileString(switched.executablePath)).toBe(expectedBinary);
        expect(((yield* fs.stat(switched.executablePath)).mode & 0o111) !== 0).toBe(true);
        const entries = yield* fs.readDirectory(switched.antigravityCacheDir);
        expect(entries.some((entry) => entry.startsWith(".backup-"))).toBe(false);
        expect(yield* fs.readLink(switched.currentLinkPath)).toBe("1.5.5");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
