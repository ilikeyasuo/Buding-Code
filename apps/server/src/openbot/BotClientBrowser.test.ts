import * as NodeEvents from "node:events";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSessionId,
  OPENBOT_LOCAL_MEMBER_ID,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { HttpRouter, type HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";
import type { BrowserContext } from "playwright-core";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { ServerBrowserContexts } from "../preview/ServerBrowserContexts.ts";
import {
  OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH,
  OPENBOT_CLIENT_BROWSER_POLL_PATH,
  OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
  OPENBOT_CLIENT_BROWSER_RESULT_PATH,
  OPENBOT_CLIENT_BROWSER_TOKEN_PATH,
} from "./BotClientBrowser.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot } from "./OpenBotChannels.testkit.ts";
import { layerBotWebhookRoute } from "./webhookRoute.ts";

const makeFakeEnvironmentAuth = (tokens: Readonly<Record<string, ReadonlyArray<string>>>) =>
  Layer.succeed(
    EnvironmentAuth.EnvironmentAuth,
    EnvironmentAuth.EnvironmentAuth.of({
      authenticateHttpRequest: (request: HttpServerRequest.HttpServerRequest) => {
        const auth = request.headers["authorization"] ?? "";
        const match = /^Bearer\s+(\S+)$/iu.exec(auth);
        const token = match?.[1];
        const scopes = token ? tokens[token] : undefined;
        if (!scopes) {
          return Effect.fail(
            new EnvironmentAuth.ServerAuthSessionCredentialValidationError({
              cause: new Error("Invalid bearer token"),
            }),
          );
        }
        return Effect.succeed({
          sessionId: AuthSessionId.make("sess-test"),
          subject: "owner-test",
          method: "bearer-access-token" as const,
          scopes: [...scopes] as never,
        });
      },
    } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
  );

describe("BotClientBrowser HTTP bridge & Wave 1 startup hooks", () => {
  it.live(
    "enforces auth, mints extension tokens, and completes full register -> MCP command -> poll -> result -> disconnect round-trip",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-client-browser-http-" });
        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const authLayer = makeFakeEnvironmentAuth({
            "owner-write-token": [AuthAccessWriteScope],
            "viewer-read-token": [AuthAccessReadScope],
          });
          const { handler, dispose } = HttpRouter.toWebHandler(
            layerBotWebhookRoute.pipe(
              Layer.provide(Layer.succeed(OpenBotChannels, channels)),
              Layer.provide(authLayer),
              Layer.provide(NodeServices.layer),
            ),
            { disableLogger: true },
          );
          yield* Effect.addFinalizer(() => Effect.promise(dispose));

          const postJson = async (
            path: string,
            body: unknown,
            authorization?: string,
          ): Promise<{ readonly status: number; readonly json: unknown }> => {
            const headers: Record<string, string> = {
              "content-type": "application/json",
            };
            if (authorization !== undefined) {
              headers["authorization"] = authorization;
            }
            const response = await handler(
              new Request(`http://127.0.0.1:3773${path}`, {
                method: "POST",
                headers,
                body: JSON.stringify(body),
              }),
            );
            const text = await response.text();
            return {
              status: response.status,
              json: text.length > 0 ? (JSON.parse(text) as unknown) : null,
            };
          };

          // 1. Unauthenticated requests are rejected with 401 across all endpoints.
          for (const path of [
            OPENBOT_CLIENT_BROWSER_TOKEN_PATH,
            OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
            OPENBOT_CLIENT_BROWSER_POLL_PATH,
            OPENBOT_CLIENT_BROWSER_RESULT_PATH,
            OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH,
          ]) {
            const unauth = yield* Effect.promise(() => postJson(path, { sessionId: "ext-1" }));
            expect(unauth.status).toBe(401);
          }

          // 2. Read-only session without write scope is rejected with 403.
          const readOnlyTokenAttempt = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_TOKEN_PATH,
              { label: "Chrome" },
              "Bearer viewer-read-token",
            ),
          );
          expect(readOnlyTokenAttempt.status).toBe(403);
          const readOnlyRegister = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
              { sessionId: "ext-1", sharing: true, tabs: [] },
              "Bearer viewer-read-token",
            ),
          );
          expect(readOnlyRegister.status).toBe(403);

          // 3. Mint a dedicated extension connection token using write-scoped session auth.
          const minted = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_TOKEN_PATH,
              { label: "Work Chrome" },
              "Bearer owner-write-token",
            ),
          );
          expect(minted.status).toBe(200);
          const issued = minted.json as {
            readonly tokenId: string;
            readonly token: string;
            readonly label: string;
            readonly memberId: string;
          };
          expect(issued.token).toMatch(/^obcb_[0-9a-f]{64}$/u);
          expect(issued.label).toBe("Work Chrome");
          expect(issued.memberId).toBe(OPENBOT_LOCAL_MEMBER_ID);
          const extAuth = `Bearer ${issued.token}`;

          // Extension tokens cannot mint additional extension tokens.
          const selfMint = yield* Effect.promise(() =>
            postJson(OPENBOT_CLIENT_BROWSER_TOKEN_PATH, { label: "Nested" }, extAuth),
          );
          expect(selfMint.status).toBe(401);

          // 4. Register Chrome session & shared tabs using the minted extension token.
          const registered = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
              {
                sessionId: "ext-session-1",
                sharing: true,
                tabs: [
                  {
                    id: "101",
                    title: "Example Docs",
                    url: "https://example.com/docs",
                    active: true,
                  },
                ],
              },
              extAuth,
            ),
          );
          expect(registered.status).toBe(200);
          const sharedTabs = channels.clientBrowser.sharedTabs();
          expect(sharedTabs).toHaveLength(1);
          const compositeTabId = sharedTabs[0]!.id;
          expect(compositeTabId).toContain(":101");

          const resolved = channels.clientBrowser.resolveTabTarget(compositeTabId);
          expect(resolved).not.toBeNull();
          expect(resolved?.rawTabId).toBe("101");

          // 5. Start long-poll before the MCP command arrives; verify it wakes immediately on enqueue.
          const longPollFiber = yield* Effect.forkChild(
            Effect.promise(() =>
              postJson(
                OPENBOT_CLIENT_BROWSER_POLL_PATH,
                { sessionId: "ext-session-1", waitMs: 5_000 },
                extAuth,
              ),
            ),
          );
          yield* Effect.yieldNow;

          const mcpCommandFiber = yield* Effect.forkChild(
            channels.clientBrowser.requestCommand({
              sessionId: resolved!.session.sessionId,
              agentId: designBot.id,
              agentName: designBot.name,
              command: { kind: "snapshot", tabId: resolved!.rawTabId },
            }),
          );

          const polled = yield* Fiber.join(longPollFiber);
          expect(polled.status).toBe(200);
          const pollBody = polled.json as {
            readonly commands: ReadonlyArray<{
              readonly requestId: string;
              readonly command: { readonly kind: string; readonly tabId: string };
            }>;
          };
          expect(pollBody.commands).toHaveLength(1);
          const pendingReqId = pollBody.commands[0]!.requestId;
          expect(pollBody.commands[0]!.command).toEqual({ kind: "snapshot", tabId: "101" });

          // Polling with excludeRequestIds skips already-claimed in-flight command.
          const excludedPoll = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_POLL_PATH,
              {
                sessionId: "ext-session-1",
                waitMs: 0,
                excludeRequestIds: [pendingReqId],
              },
              extAuth,
            ),
          );
          expect(excludedPoll.status).toBe(200);
          expect((excludedPoll.json as { readonly commands: unknown[] }).commands).toHaveLength(0);

          // 6. Submit command result (including screenshot data) via HTTP /result -> MCP Deferred resolves!
          const submitted = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_RESULT_PATH,
              {
                requestId: pendingReqId,
                sessionId: "ext-session-1",
                ok: true,
                result: {
                  text: 'Title: Example Docs\n[e1] button "Deploy"',
                  image: "aGVsbG8=",
                  tab: {
                    id: "101",
                    title: "Example Docs",
                    url: "https://example.com/docs",
                    active: true,
                  },
                },
              },
              extAuth,
            ),
          );
          expect(submitted.status).toBe(200);

          const commandResult = yield* Fiber.join(mcpCommandFiber);
          expect(commandResult.text).toContain('[e1] button "Deploy"');
          expect(commandResult.image).toBe("aGVsbG8=");
          expect(commandResult.tab?.id).toBe("101");

          // OpenBot canonical null fields in result ({ text, image: null, tab: null }) and run_script/open_tab/press_key (CT-4, CT-10)
          const runScriptFiber = yield* Effect.forkChild(
            channels.clientBrowser.requestCommand({
              sessionId: "ext-session-1",
              memberId: OPENBOT_LOCAL_MEMBER_ID,
              agentId: designBot.id,
              agentName: designBot.name,
              command: {
                kind: "run_script",
                tabId: "101",
                steps: [
                  { action: "click", target: { ref: "e1" } },
                  { action: "press_key", key: "Enter" },
                ],
                finalSnapshot: true,
              },
            }),
          );
          const polled2 = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_POLL_PATH,
              { sessionId: "ext-session-1", waitMs: 500 },
              extAuth,
            ),
          );
          expect(polled2.status).toBe(200);
          const polled2Json = polled2.json as {
            commands: Array<{ requestId: string; command: { kind: string } }>;
          };
          expect(polled2Json.commands[0]?.command.kind).toBe("run_script");
          const nullSubmitted = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_RESULT_PATH,
              {
                requestId: polled2Json.commands[0]!.requestId,
                sessionId: "ext-session-1",
                ok: true,
                result: { text: "script ok", image: null, tab: null },
              },
              extAuth,
            ),
          );
          expect(nullSubmitted.status).toBe(200);
          const runScriptResult = yield* Fiber.join(runScriptFiber);
          expect(runScriptResult.text).toBe("script ok");
          expect(runScriptResult.image).toBeNull();
          expect(runScriptResult.tab).toBeNull();

          // Submitting a duplicate/unknown requestId returns 404.
          const unknownResult = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_RESULT_PATH,
              {
                requestId: pendingReqId,
                sessionId: "ext-session-1",
                ok: true,
                result: { text: "late" },
              },
              extAuth,
            ),
          );
          expect(unknownResult.status).toBe(404);

          // 7. Disconnect cleanly unregisters the session.
          const disconnected = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH,
              { sessionId: "ext-session-1" },
              extAuth,
            ),
          );
          expect(disconnected.status).toBe(200);
          expect(channels.clientBrowser.sharedTabs()).toHaveLength(0);

          // 8. Revoking the token immediately rejects subsequent requests with 401.
          expect(channels.clientBrowser.revokeConnectionToken(issued.tokenId)).toBe(true);
          const afterRevoke = yield* Effect.promise(() =>
            postJson(
              OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
              { sessionId: "ext-session-1", sharing: true, tabs: [] },
              extAuth,
            ),
          );
          expect(afterRevoke.status).toBe(401);
        }).pipe(Effect.provide(channelsAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "wires BotFollowUps.getChatGuidance into DM turn context and BotBrowserProfiles proxy resolver into ServerBrowserContexts at startup",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wave1-hooks-" });
        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);

          // 1. Follow-up chatGuidance injection into DM turn context (and excluded in channel turns)
          yield* channels.followUps.action({
            _tag: "createItem",
            agentId: designBot.id,
            topic: "commitment",
            title: "Send updated Q4 design deck",
            reason: "Promised to send the revised deck before Friday",
            evidence: "I will send the updated Q4 design deck by Friday",
          });

          const dmBlocks = yield* channels.buildTurnContext({
            threadKey: "dm-thread-followups",
            agentId: designBot.id,
            inChannel: false,
            messageText: "Any update on the design deck?",
          });
          expect(dmBlocks.some((block) => block.includes("Open follow-up context"))).toBe(true);
          expect(dmBlocks.some((block) => block.includes("Send updated Q4 design deck"))).toBe(
            true,
          );

          // Subsequent DM turn still receives follow-up guidance even after initial context was sent.
          const dmTurn2Blocks = yield* channels.buildTurnContext({
            threadKey: "dm-thread-followups",
            agentId: designBot.id,
            inChannel: false,
            messageText: "Let's wrap up the deck.",
          });
          expect(dmTurn2Blocks.some((block) => block.includes("Open follow-up context"))).toBe(
            true,
          );

          // Channel turns do not inject private DM follow-up guidance.
          const channelBlocks = yield* channels.buildTurnContext({
            threadKey: "channel-thread-followups",
            agentId: designBot.id,
            inChannel: true,
          });
          expect(channelBlocks.some((block) => block.includes("Open follow-up context"))).toBe(
            false,
          );

          // 2. Browser profile proxy resolver is registered in ServerBrowserContexts on startup
          //    and resolves both raw profile IDs and partition/display names.
          const createdProfile = yield* channels.browserProfiles.action({
            _tag: "createProfile",
            name: "Staging Proxy Profile",
            hue: 180,
          });
          expect(createdProfile._tag).toBe("profile");
          if (createdProfile._tag !== "profile") return;

          const savedProxy = yield* channels.browserProfiles.action({
            _tag: "saveProxy",
            address: "http://proxy-user:proxy-pass@proxy.staging.test:8080",
          });
          expect(savedProxy._tag).toBe("proxy");
          if (savedProxy._tag !== "proxy") return;

          yield* channels.browserProfiles.action({
            _tag: "assignProfileProxy",
            profileId: createdProfile.profile.id,
            proxyId: savedProxy.proxy.id,
          });

          const launchCalls: Array<{ readonly dir: string; readonly proxy: unknown }> = [];
          const pool = new ServerBrowserContexts({
            profilesDir: `${baseDir}/pw-profiles`,
            executable: async () => "/fake/chromium",
            env: {},
            chrome: { version: "136.0.0.0", platform: "darwin" },
            browserType: {
              launch: async () => {
                throw new Error("unexpected shared launch");
              },
              launchPersistentContext: async (dir, opts) => {
                launchCalls.push({ dir, proxy: opts?.proxy });
                const events = new NodeEvents.EventEmitter();
                return {
                  on: (event: string, listener: () => void) => events.on(event, listener),
                  pages: () => [],
                  close: async () => {
                    events.emit("close");
                  },
                } as unknown as BrowserContext;
              },
            },
            fs: {
              mkdir: async () => undefined,
              rm: async () => undefined,
            },
          });

          // Direct profile ID resolution
          yield* Effect.promise(() => pool.contextFor(createdProfile.profile.id));
          // Partition string resolution via OpenBotChannels startup resolver
          yield* Effect.promise(() => pool.contextFor(createdProfile.profile.partition));
          expect(launchCalls).toHaveLength(2);
          for (const call of launchCalls) {
            expect(call.proxy).toEqual({
              server: "http://proxy.staging.test:8080",
              username: "proxy-user",
              password: "proxy-pass",
            });
          }
          yield* Effect.promise(() => pool.close());
        }).pipe(Effect.provide(channelsAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists extension tokens across restarts and supports issueToken/listTokens/revokeToken actions + evaluate/list_tabs commands",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-client-browser-persist-",
        });

        let issuedToken = "";
        let issuedTokenId = "";

        // First boot: issue token via RPC action and verify evaluate / list_tabs commands round-trip.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const issuedRes = yield* channels.clientBrowser.action({
              _tag: "issueToken",
              label: "Persistent Chrome",
            });
            expect(issuedRes._tag).toBe("issuedToken");
            if (issuedRes._tag !== "issuedToken") return;
            issuedToken = issuedRes.token.token;
            issuedTokenId = issuedRes.token.tokenId;
            expect(issuedRes.tokens).toHaveLength(1);

            const listedRes = yield* channels.clientBrowser.action({ _tag: "listTokens" });
            expect(listedRes._tag).toBe("tokens");
            if (listedRes._tag === "tokens") {
              expect(listedRes.tokens.map((t) => t.tokenId)).toEqual([issuedTokenId]);
            }

            // Register a session and test evaluate + list_tabs commands
            yield* channels.clientBrowser.action({
              _tag: "setPresence",
              sessionId: "sess-eval",
              sharing: true,
              tabs: [{ id: "7", title: "App", url: "https://app.test" }],
            });
            const evalFiber = yield* Effect.forkChild(
              channels.clientBrowser.requestCommand({
                sessionId: "sess-eval",
                agentId: designBot.id,
                agentName: designBot.name,
                command: { kind: "evaluate", tabId: "7", expression: "document.title" },
              }),
            );
            yield* Effect.yieldNow;
            const polledEval = yield* channels.clientBrowser.action({
              _tag: "pollPendingCommands",
              sessionId: "sess-eval",
            });
            expect(polledEval._tag).toBe("pendingCommands");
            if (polledEval._tag === "pendingCommands") {
              expect(polledEval.commands[0]?.command).toEqual({
                kind: "evaluate",
                tabId: "7",
                expression: "document.title",
              });
              yield* channels.clientBrowser.action({
                _tag: "submitCommandResult",
                requestId: polledEval.commands[0]!.requestId,
                sessionId: "sess-eval",
                ok: true,
                result: { text: "App" },
              });
            }
            const evalResult = yield* Fiber.join(evalFiber);
            expect(evalResult.text).toBe("App");

            const listTabsFiber = yield* Effect.forkChild(
              channels.clientBrowser.requestCommand({
                sessionId: "sess-eval",
                agentId: designBot.id,
                agentName: designBot.name,
                command: { kind: "list_tabs" },
              }),
            );
            yield* Effect.yieldNow;
            const polledTabs = yield* channels.clientBrowser.action({
              _tag: "pollPendingCommands",
              sessionId: "sess-eval",
            });
            if (polledTabs._tag === "pendingCommands") {
              expect(polledTabs.commands[0]?.command).toEqual({ kind: "list_tabs" });
              yield* channels.clientBrowser.action({
                _tag: "submitCommandResult",
                requestId: polledTabs.commands[0]!.requestId,
                sessionId: "sess-eval",
                ok: true,
                result: { text: "7\tApp\thttps://app.test" },
              });
            }
            const listTabsResult = yield* Fiber.join(listTabsFiber);
            expect(listTabsResult.text).toContain("https://app.test");
          }).pipe(Effect.provide(channelsAt(baseDir))),
        );

        // Second boot against the same stateDir: previously issued token must still verify!
        yield* Effect.scoped(
          Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const verified = yield* channels.clientBrowser.verifyConnectionToken(issuedToken);
            expect(verified).not.toBeNull();
            expect(verified?.tokenId).toBe(issuedTokenId);
            expect(verified?.label).toBe("Persistent Chrome");

            const revoked = yield* channels.clientBrowser.action({
              _tag: "revokeToken",
              tokenId: issuedTokenId,
            });
            expect(revoked._tag).toBe("tokenRevoked");
            if (revoked._tag === "tokenRevoked") {
              expect(revoked.revoked).toBe(true);
              expect(revoked.tokens).toHaveLength(0);
            }
          }).pipe(Effect.provide(channelsAt(baseDir))),
        );

        // Third boot: revoked token stays gone.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            expect(yield* channels.clientBrowser.verifyConnectionToken(issuedToken)).toBeNull();
          }).pipe(Effect.provide(channelsAt(baseDir))),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
