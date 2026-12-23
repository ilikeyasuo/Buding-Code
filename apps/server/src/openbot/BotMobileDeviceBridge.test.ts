// oxlint-disable effecttsgo/node-builtin-import -- Local HTTP listener and bash subprocess for install script verification.
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";

import {
  makeBotMobileDeviceBridge,
  OPENBOT_MOBILE_BRIDGE_REDEEM_PATH,
} from "./BotMobileDeviceBridge.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotMobileDeviceBridge install script & redemption", () => {
  it.effect(
    "renders a valid bash install script with HTTPS/TLS flags, Node check, systemd setup, and safe quoting",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mobile-install-syntax-" });
          const bridge = yield* makeBotMobileDeviceBridge(() => {}, {
            stateDir: dir,
            installBaseUrl: "https://hub.example.ts.net",
          });

          const script = bridge.renderInstallScript();
          expect(script).toContain("#!/usr/bin/env bash");
          expect(script).toContain("set -euo pipefail");
          expect(script).toContain("--proto '=https' --proto-redir '=https' --tlsv1.2");
          expect(script).toContain("Node.js 22 or newer is required");
          expect(script).toContain("openbot-server.service");
          expect(script).toContain("OpenBot is connected to your account.");
          expect(script).toContain(
            `REDEEM_URL='https://hub.example.ts.net${OPENBOT_MOBILE_BRIDGE_REDEEM_PATH}'`,
          );

          const scriptPath = path.join(dir, "install.sh");
          yield* fs.writeFileString(scriptPath, script);
          const check = yield* Effect.promise(() => execFileAsync("bash", ["-n", scriptPath]));
          expect(check.stderr).toBe("");
          yield* bridge.close();
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "redeems a one-time token end-to-end against /redeem, writes enrollment config, and refuses re-enrollment",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mobile-install-e2e-" });
          const configDir = path.join(dir, "enrolled");

          const receivedBodies: Array<Record<string, unknown>> = [];
          const bridge = yield* makeBotMobileDeviceBridge(() => {}, {
            stateDir: dir,
          });
          const redeemQueue = yield* Queue.unbounded<{
            readonly token: string;
            readonly respond: (outcome: { readonly valid: boolean }) => void;
          }>();
          yield* Effect.forever(
            Effect.gen(function* () {
              const req = yield* Queue.take(redeemQueue);
              const outcome = yield* bridge.consumeInstallToken(req.token);
              req.respond(outcome);
            }),
          ).pipe(Effect.forkScoped);

          const server = yield* Effect.acquireRelease(
            Effect.promise(
              () =>
                new Promise<{ readonly origin: string; readonly close: () => Promise<void> }>(
                  (resolve) => {
                    const srv = NodeHttp.createServer((req, res) => {
                      let raw = "";
                      req.on("data", (chunk) => {
                        raw += String(chunk);
                      });
                      req.on("end", () => {
                        if (
                          req.url === OPENBOT_MOBILE_BRIDGE_REDEEM_PATH &&
                          req.method === "POST"
                        ) {
                          const parsed = JSON.parse(raw) as Record<string, unknown>;
                          receivedBodies.push(parsed);
                          Queue.offerUnsafe(redeemQueue, {
                            token: String(parsed.token ?? ""),
                            respond: (outcome) => {
                              res.writeHead(outcome.valid ? 200 : 401, {
                                "content-type": "application/json",
                              });
                              res.end(JSON.stringify(outcome));
                            },
                          });
                          return;
                        }
                        res.writeHead(404);
                        res.end();
                      });
                    });
                    srv.listen(0, "127.0.0.1", () => {
                      const addr = srv.address() as NodeNet.AddressInfo;
                      resolve({
                        origin: `http://127.0.0.1:${addr.port}`,
                        close: () =>
                          new Promise<void>((done) => {
                            srv.close(() => done());
                          }),
                      });
                    });
                  },
                ),
            ),
            (srv) => Effect.promise(() => srv.close()),
          );

          const issued = yield* bridge.createServerInstallCommand({
            name: "prod-vps-1",
            installBaseUrl: server.origin,
          });
          const tokenMatch = /--token\s+(\S+)/u.exec(issued.command);
          expect(tokenMatch?.[1]).toBeTruthy();
          const rawToken = tokenMatch![1]!;

          const scriptPath = path.join(dir, "install.sh");
          yield* fs.writeFileString(scriptPath, bridge.renderInstallScript(server.origin));

          const runResult = yield* Effect.promise(() =>
            execFileAsync(
              "bash",
              [scriptPath, "--name", "prod-vps-1", "--config-dir", configDir, "--no-service"],
              {
                env: {
                  ...process.env,
                  OPENBOT_CLAIM: rawToken,
                  OPENBOT_SKIP_NPM_INSTALL: "1",
                },
              },
            ),
          );
          expect(runResult.stdout).toContain("OpenBot is connected to your account.");
          expect(receivedBodies).toHaveLength(1);
          expect(receivedBodies[0]).toEqual({ token: rawToken, hostName: "prod-vps-1" });

          const enrollmentRaw = yield* fs.readFileString(
            path.join(configDir, "server-enrollment.json"),
          );
          const enrollment = JSON.parse(enrollmentRaw) as Record<string, unknown>;
          expect(enrollment.hubOrigin).toBe(server.origin);
          expect(enrollment.hostName).toBe("prod-vps-1");

          // Running again without --force refuses because server is already enrolled
          const secondRun = yield* Effect.tryPromise({
            try: () =>
              execFileAsync(
                "bash",
                [scriptPath, "--token", "unused-token", "--config-dir", configDir, "--no-service"],
                {
                  env: {
                    ...process.env,
                    OPENBOT_SKIP_NPM_INSTALL: "1",
                  },
                },
              ),
            catch: (cause) => String(cause),
          }).pipe(Effect.result);
          expect(secondRun._tag).toBe("Failure");

          // Running with --force and an already-used token fails cleanly on HTTP 401
          const replayRun = yield* Effect.tryPromise({
            try: () =>
              execFileAsync(
                "bash",
                [
                  scriptPath,
                  "--token",
                  rawToken,
                  "--config-dir",
                  configDir,
                  "--no-service",
                  "--force",
                ],
                {
                  env: {
                    ...process.env,
                    OPENBOT_SKIP_NPM_INSTALL: "1",
                  },
                },
              ),
            catch: (cause) => String(cause),
          }).pipe(Effect.result);
          expect(replayRun._tag).toBe("Failure");

          yield* bridge.close();
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
