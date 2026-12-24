import * as NodeEvents from "node:events";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthAccessReadScope, AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import {
  CLIENT_BROWSER_LIMITS,
  type OpenBotClientBrowserCommand,
  type OpenBotClientBrowserPendingCommand,
} from "@t3tools/contracts/openbotClientBrowser";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";
import type { BrowserContext } from "playwright-core";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { ServerBrowserContexts } from "../preview/ServerBrowserContexts.ts";
import {
  CLIENT_BROWSER_FAILURE_GUIDANCE,
  OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH,
  OPENBOT_CLIENT_BROWSER_POLL_PATH,
  OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
  OPENBOT_CLIENT_BROWSER_RESULT_PATH,
  OPENBOT_CLIENT_BROWSER_TOKEN_PATH,
  clientBrowserMemberHash,
  makeBotClientBrowser,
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
    "persists extension tokens across restarts, rejects unsupported evaluate command, and supports issueToken/listTokens/revokeToken + list_tabs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-client-browser-persist-",
        });

        let issuedToken = "";
        let issuedTokenId = "";

        // First boot: issue token via RPC action, verify evaluate is refused and list_tabs round-trips.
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

            yield* channels.clientBrowser.action({
              _tag: "setPresence",
              sessionId: "sess-eval",
              sharing: true,
              tabs: [{ id: "7", title: "App", url: "https://app.test" }],
            });

            // evaluate is explicitly refused on shared Chrome tabs
            const evalErr = yield* channels.clientBrowser
              .requestCommand({
                sessionId: "sess-eval",
                agentId: designBot.id,
                agentName: designBot.name,
                command: {
                  kind: "evaluate",
                  tabId: "7",
                  expression: "document.title",
                } as unknown as OpenBotClientBrowserCommand,
              })
              .pipe(Effect.flip);
            expect(evalErr.reason).toBe("refused");
            expect(evalErr.message).toContain("evaluate is not supported");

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

  it.effect(
    "enforces SHA-256 memberHash, scheduled expiry timers, reconnect replay, member-filtered pendingCount, CLIENT_BROWSER_LIMITS, redacted failures, auto-snapshot, and runScript",
    () =>
      Effect.gen(function* () {
        let changeCount = 0;
        const hub = yield* makeBotClientBrowser(() => {
          changeCount += 1;
        });
        yield* Effect.addFinalizer(() => hub.close());

        // 1. SHA-256 memberHash and strict parts[0] enforcement in resolveTabTarget
        const expectedAliceHash = yield* Effect.promise(async () => {
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode("member-alice"),
          );
          return Buffer.from(digest).toString("hex").slice(0, 8);
        });
        expect(clientBrowserMemberHash("member-alice")).toBe(expectedAliceHash);

        yield* hub.action({
          _tag: "setPresence",
          sessionId: "sess-alice",
          memberId: "member-alice",
          sharing: true,
          tabs: [{ id: "tab42", title: "Docs", url: "https://docs.example.test", active: true }],
        });
        yield* hub.action({
          _tag: "setPresence",
          sessionId: "sess-bob",
          memberId: "member-bob",
          sharing: true,
          tabs: [{ id: "tab99", title: "Mail", url: "https://mail.example.test", active: true }],
        });

        const aliceTabs = hub.sharedTabs("member-alice");
        expect(aliceTabs).toHaveLength(1);
        expect(aliceTabs[0]!.id.startsWith(`chrome:${expectedAliceHash}:`)).toBe(true);
        expect(hub.resolveTabTarget(aliceTabs[0]!.id, "member-alice")?.rawTabId).toBe("tab42");
        // Tampered memberHash prefix MUST be rejected even when chromeKey matches
        const tamperedId = aliceTabs[0]!.id.replace(expectedAliceHash, "deadbeef");
        expect(hub.resolveTabTarget(tamperedId, "member-alice")).toBeNull();

        // 2. Push delivery reconnect replay queue + filtered pendingCount + 200-char agentName
        const delivered: OpenBotClientBrowserPendingCommand[] = [];
        let acceptPush = false;
        const unsubscribe = hub.subscribe((_memberId, _sessionId, command) => {
          if (!acceptPush) return false;
          delivered.push(command);
          return true;
        });

        yield* hub.action({ _tag: "connectionLost", sessionId: "sess-alice" });
        const longAgentName = "A".repeat(240);
        const queuedFiber = yield* Effect.forkChild(
          hub.requestCommand({
            memberId: "member-alice",
            sessionId: "sess-alice",
            agentId: "bot-1",
            agentName: longAgentName,
            command: { kind: "snapshot", tabId: "tab42" },
          }),
        );
        yield* Effect.yieldNow;
        expect(delivered).toHaveLength(0);
        expect(hub.snapshot("member-alice").pendingCount).toBe(1);
        expect(hub.snapshot("member-bob").pendingCount).toBe(0);

        // Reconnect replays undelivered command immediately
        acceptPush = true;
        yield* hub.action({
          _tag: "connectionBack",
          sessionId: "sess-alice",
          memberId: "member-alice",
        });
        expect(delivered).toHaveLength(1);
        expect(delivered[0]!.agentName.length).toBe(CLIENT_BROWSER_LIMITS.agentName);

        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: delivered[0]!.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: true,
          result: { text: "replayed ok", image: null, tab: null },
        });
        expect((yield* Fiber.join(queuedFiber)).text).toBe("replayed ok");

        // 3. Per-code guidance + secret redaction on failures
        const failFiber = yield* Effect.forkChild(
          hub.requestCommand({
            memberId: "member-alice",
            sessionId: "sess-alice",
            agentId: "bot-1",
            agentName: "Agent",
            command: { kind: "click", tabId: "tab42", target: { ref: "e1" } },
          }),
        );
        yield* Effect.yieldNow;
        const failedReq = delivered.at(-1)!;
        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: failedReq.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: false,
          code: "failed",
          error: "Auth failed with token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
        });
        const failErr = yield* Fiber.join(failFiber).pipe(Effect.flip);
        expect(failErr.message).toContain(CLIENT_BROWSER_FAILURE_GUIDANCE.failed);
        expect(failErr.message).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz");

        // 4. executeWithAutoSnapshot + runScript helpers
        const autoSnapFiber = yield* Effect.forkChild(
          hub.executeWithAutoSnapshot({
            memberId: "member-alice",
            sessionId: "sess-alice",
            agentId: "bot-1",
            agentName: "Agent",
            command: { kind: "navigate", tabId: "tab42", url: "https://docs.example.test/next" },
          }),
        );
        yield* Effect.yieldNow;
        const navReq = delivered.at(-1)!;
        expect(navReq.command).toEqual({
          kind: "navigate",
          tabId: "tab42",
          url: "https://docs.example.test/next",
        });
        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: navReq.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: true,
          result: {
            text: "navigated",
            tab: { id: "tab42", title: "Next", url: "https://docs.example.test/next" },
          },
        });
        yield* Effect.yieldNow;
        const snapReq = delivered.at(-1)!;
        expect(snapReq.command).toEqual({ kind: "snapshot", tabId: "tab42" });
        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: snapReq.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: true,
          result: { text: "Next snapshot body" },
        });
        const autoSnapRes = yield* Fiber.join(autoSnapFiber);
        expect(autoSnapRes.snapshot?.text).toBe("Next snapshot body");

        const scriptFiber = yield* Effect.forkChild(
          hub.runScript({
            memberId: "member-alice",
            sessionId: "sess-alice",
            agentId: "bot-1",
            agentName: "Agent",
            tabId: "tab42",
            steps: [
              { action: "click", target: { ref: "e1" } },
              { action: "press", key: "Enter" },
            ],
            finalSnapshot: true,
          }),
        );
        yield* Effect.yieldNow;
        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: delivered.at(-1)!.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: true,
          result: { text: "clicked" },
        });
        yield* Effect.yieldNow;
        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: delivered.at(-1)!.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: true,
          result: { text: "pressed" },
        });
        yield* Effect.yieldNow;
        yield* hub.action({
          _tag: "submitCommandResult",
          requestId: delivered.at(-1)!.requestId,
          sessionId: "sess-alice",
          memberId: "member-alice",
          ok: true,
          result: { text: "final script snapshot" },
        });
        const scriptOut = yield* Fiber.join(scriptFiber);
        expect(scriptOut.status).toBe("completed");
        expect(scriptOut.steps).toBe(2);
        expect(scriptOut.snapshot?.text).toBe("final script snapshot");

        // 5. CLIENT_BROWSER_LIMITS validation rejects >50 tabs
        const tooManyTabs = Array.from({ length: CLIENT_BROWSER_LIMITS.tabs + 1 }, (_, i) => ({
          id: `t${i}`,
          title: `Tab ${i}`,
          url: "https://example.test",
        }));
        const tooManyErr = yield* hub
          .action({
            _tag: "setPresence",
            sessionId: "sess-overflow",
            memberId: "member-alice",
            sharing: true,
            tabs: tooManyTabs,
          })
          .pipe(Effect.flip);
        expect(tooManyErr.reason).toBe("refused");

        // 6. Scheduled background reconnectMs (10s) and presenceMs (75s) expiry timers emit changed() and reject pending commands with not-shared
        acceptPush = false;
        yield* hub.action({ _tag: "connectionLost", sessionId: "sess-alice" });
        const expiringReconnectFiber = yield* Effect.forkChild(
          hub.requestCommand({
            memberId: "member-alice",
            sessionId: "sess-alice",
            agentId: "bot-1",
            agentName: "Agent",
            command: { kind: "snapshot", tabId: "tab42" },
          }),
        );
        yield* Effect.yieldNow;
        const changesBeforeReconnectExpire = changeCount;
        yield* TestClock.adjust(Duration.millis(10_000));
        const reconnectExpiredErr = yield* Fiber.join(expiringReconnectFiber).pipe(Effect.flip);
        expect(reconnectExpiredErr.reason).toBe("not-found");
        expect(reconnectExpiredErr.message).toBe(CLIENT_BROWSER_FAILURE_GUIDANCE["not-shared"]);
        expect(changeCount).toBeGreaterThan(changesBeforeReconnectExpire);
        expect(hub.snapshot("member-alice").sessions).toHaveLength(0);

        // sess-bob expires automatically after presenceMs (75_000ms)
        expect(hub.snapshot("member-bob").sessions).toHaveLength(1);
        const changesBeforePresenceExpire = changeCount;
        yield* TestClock.adjust(Duration.millis(75_000));
        expect(hub.snapshot("member-bob").sessions).toHaveLength(0);
        expect(changeCount).toBeGreaterThan(changesBeforePresenceExpire);

        unsubscribe();
      }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto)),
  );
});
