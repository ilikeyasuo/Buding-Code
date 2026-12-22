// oxlint-disable effecttsgo/node-builtin-import -- Test computes HMAC-SHA256 webhook signatures with node:crypto and mocks WhatsApp Agent HTTP API with node:http.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { describe, expect, it } from "@effect/vitest";
import type {
  MessagingDiscordMention,
  MessagingSlackMention,
  MessagingTelegramMention,
} from "@t3tools/openbot-vendor";
import {
  MESSAGE_ACK,
  type WAMessage,
  type WhatsAppAck,
  type WhatsAppSocket,
  type WhatsAppSocketFactory,
  whatsAppChunks,
} from "@t3tools/openbot-vendor/whatsapp";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { makeBotGitHub } from "./BotGitHub.ts";
import {
  type InboundExternalMessage,
  makeBotMessaging,
  type PlatformOrchestratorPreset,
} from "./BotMessaging.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const makeJsonResponse = (body: unknown, status = 200) =>
  new Response(encodeJson(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const testLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

describe("OpenBot GitHub and External Messaging", () => {
  it.effect(
    "connects GitHub with PAT, lists repositories, verifies HMAC webhooks, and calls workflowApi",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-github-" });

          const requests: Array<{ url: string; method: string; auth: string | null }> = [];
          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const headers = new Headers(init?.headers);
            requests.push({
              url,
              method: init?.method ?? "GET",
              auth: headers.get("authorization"),
            });
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({
                login: "octocat",
                avatar_url: "https://avatars.githubusercontent.com/u/1",
              });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              return makeJsonResponse([
                { full_name: "octocat/hello-world", private: false },
                { full_name: "octocat/secret-repo", private: true },
              ]);
            }
            if (url.endsWith("/issues/42/comments")) {
              return makeJsonResponse(
                {
                  id: 99,
                  html_url: "https://github.com/octocat/hello-world/issues/42#issuecomment-99",
                },
                201,
              );
            }
            return makeJsonResponse({ ok: true });
          };

          const outcome = yield* Effect.gen(function* () {
            let changes = 0;
            const github = yield* makeBotGitHub(
              baseDir,
              () => {
                changes += 1;
              },
              mockFetch,
            );

            const connected = yield* github.action({
              _tag: "connect",
              token: "ghp_test_token_123",
              webhookSecret: "whsec_github_456",
            });
            expect(connected.connected).toBe(true);
            expect(connected.login).toBe("octocat");
            expect(connected.webhookSecretSet).toBe(true);
            expect(connected.repositories).toHaveLength(2);

            const body = new TextEncoder().encode(encodeJson({ action: "opened" }));
            const validSig = `sha256=${NodeCrypto.createHmac("sha256", "whsec_github_456").update(body).digest("hex")}`;
            expect(github.verifyWebhook(body, validSig)).toBe(true);
            expect(github.verifyWebhook(body, "sha256=deadbeef")).toBe(false);

            const comment = yield* github.workflowApi.change({
              action: "comment",
              repository: "octocat/hello-world",
              number: 42,
              body: "LGTM",
              title: "",
              labels: [],
              people: [],
              reason: "completed",
              files: null,
            });
            expect(comment.created).toEqual({ kind: "comment", id: 99 });

            const disconnected = yield* github.action({ _tag: "disconnect" });
            return { disconnected, changes };
          }).pipe(Effect.provide(testLayer("t3-openbot-github-cfg-")));

          expect(outcome.disconnected.connected).toBe(false);
          expect(outcome.disconnected.login).toBeNull();
          expect(outcome.changes).toBeGreaterThanOrEqual(2);
          expect(
            requests.some(
              (r) =>
                r.url.includes("/repos/octocat/hello-world/issues/42/comments") &&
                r.auth === "Bearer ghp_test_token_123",
            ),
          ).toBe(true);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "connects Telegram, Discord, Slack, and WhatsApp, sends outbound messages, and verifies inbound webhooks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-msg-" });

          const outbound: Array<{ url: string; body: string | null }> = [];
          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            outbound.push({
              url,
              body: typeof init?.body === "string" ? init.body : null,
            });
            if (url.includes("api.telegram.org") && url.includes("/getUpdates")) {
              return makeJsonResponse({
                ok: true,
                result: [
                  {
                    update_id: 901,
                    message: {
                      message_id: 88,
                      chat: { id: -10099, type: "supergroup", title: "Local Poll Group" },
                      from: { id: 601, username: "bob" },
                      text: "@t3_helper_bot polled update",
                    },
                  },
                ],
              });
            }
            if (url.includes("api.telegram.org") && url.endsWith("/getMe")) {
              return makeJsonResponse({ ok: true, result: { username: "t3_helper_bot" } });
            }
            if (url.includes("discord.com/api/v10/users/@me")) {
              return makeJsonResponse({ username: "t3-discord-bot" });
            }
            if (url === "https://slack.com/api/auth.test") {
              return makeJsonResponse({
                ok: true,
                team: "Acme",
                team_id: "T1",
                user: "t3bot",
                user_id: "UBOT",
              });
            }
            if (url.includes("graph.facebook.com/v21.0/123456789") && !url.endsWith("/messages")) {
              return makeJsonResponse({ display_phone_number: "+1 555-0100" });
            }
            return makeJsonResponse({ ok: true });
          };

          const slackMentions: MessagingSlackMention[] = [];
          const telegramMentions: MessagingTelegramMention[] = [];
          const inboundMessages: InboundExternalMessage[] = [];

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onSlackMention: (mention) =>
                Effect.sync(() => {
                  slackMentions.push(mention);
                }),
              onTelegramMention: (mention) =>
                Effect.sync(() => {
                  telegramMentions.push(mention);
                }),
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inboundMessages.push(msg);
                }),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "Ops Telegram",
              token: "tg-token",
              signingSecret: "tg-secret",
              defaultChatId: "-10042",
              channelId: "chan-ops",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Eng Discord",
              token: "dc-token",
              gatewayEnabled: false,
              defaultChatId: "999888",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "Acme Slack",
              token: "xoxb-slack",
              signingSecret: "slack-secret",
              defaultChatId: "C12345",
              channelId: "chan-ops",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "Support WA",
              token: "wa-token",
              phoneNumberId: "123456789",
              signingSecret: "wa-secret",
              verifyToken: "wa-verify",
              defaultChatId: "+15550199",
              channelId: "chan-support",
            });

            const list = messaging.snapshot().connections;
            expect(list).toHaveLength(4);
            const tg = list.find((c) => c.platform === "telegram")!;
            const dc = list.find((c) => c.platform === "discord")!;
            const sl = list.find((c) => c.platform === "slack")!;
            const wa = list.find((c) => c.platform === "whatsapp")!;

            expect(tg.accountLabel).toBe("@t3_helper_bot");
            expect(dc.accountLabel).toBe("@t3-discord-bot");
            expect(sl.accountLabel).toBe("Acme · t3bot");
            expect(wa.accountLabel).toBe("+1 555-0100");

            // Outbound sends
            expect(yield* messaging.post(tg.id, "", "Hello TG")).toEqual({ posted: true });
            expect(
              yield* messaging.discordSend(dc.id, {
                action: "post",
                channelId: "999888",
                text: "Hello DC",
              }),
            ).toEqual({ posted: true });
            expect(
              yield* messaging.slackSend(sl.id, {
                action: "post",
                channelId: "C12345",
                text: "Hello SL",
              }),
            ).toEqual({ posted: true });
            expect(yield* messaging.post(wa.id, "", "Hello WA")).toEqual({ posted: true });

            // Slack url_verification + signed mention
            const ts = String(Math.floor((yield* Clock.currentTimeMillis) / 1000));
            const challengeBody = new TextEncoder().encode(
              encodeJson({ type: "url_verification", challenge: "chal-123" }),
            );
            const signSlack = (body: Uint8Array) =>
              `v0=${NodeCrypto.createHmac("sha256", "slack-secret")
                .update(`v0:${ts}:${Buffer.from(body).toString("utf8")}`)
                .digest("hex")}`;

            const challengeRes = yield* messaging.receiveSlackWebhook(sl.id, challengeBody, {
              "x-slack-request-timestamp": ts,
              "x-slack-signature": signSlack(challengeBody),
            });
            expect(challengeRes).toEqual({ status: 200, body: { challenge: "chal-123" } });

            const badSlackRes = yield* messaging.receiveSlackWebhook(sl.id, challengeBody, {
              "x-slack-request-timestamp": ts,
              "x-slack-signature": "v0=invalid",
            });
            expect(badSlackRes.status).toBe(401);

            const slackEventBody = new TextEncoder().encode(
              encodeJson({
                event: {
                  type: "app_mention",
                  channel: "C12345",
                  user: "U99",
                  text: "<@UBOT> deploy now",
                  ts: "1700000000.000100",
                },
              }),
            );
            const slackEventRes = yield* messaging.receiveSlackWebhook(sl.id, slackEventBody, {
              "x-slack-request-timestamp": ts,
              "x-slack-signature": signSlack(slackEventBody),
            });
            expect(slackEventRes.status).toBe(200);

            // Telegram webhook with secret token
            const tgBody = new TextEncoder().encode(
              encodeJson({
                message: {
                  message_id: 77,
                  chat: { id: -10042, type: "supergroup", title: "Ops Group" },
                  from: { id: 501, username: "alice" },
                  text: "@t3_helper_bot check status",
                },
              }),
            );
            expect((yield* messaging.receiveTelegramWebhook(tg.id, tgBody, "wrong")).status).toBe(
              401,
            );
            expect(
              (yield* messaging.receiveTelegramWebhook(tg.id, tgBody, "tg-secret")).status,
            ).toBe(200);

            // WhatsApp GET challenge + signed POST
            expect(
              messaging.verifyWhatsAppChallenge(wa.id, "subscribe", "wa-verify", "ok-chal"),
            ).toBe("ok-chal");
            expect(
              messaging.verifyWhatsAppChallenge(wa.id, "subscribe", "bad", "ok-chal"),
            ).toBeNull();

            // WhatsApp Cloud is default-deny until sender is approved (or matches own number).
            expect(wa.whatsappAllowedSenders).toEqual([]);
            expect(wa.whatsappPhoneNumber).toBe("+1 555-0100");
            const waBody = new TextEncoder().encode(
              encodeJson({
                entry: [
                  {
                    changes: [
                      {
                        value: {
                          messages: [
                            { id: "wa-deny-1", from: "+15550199", text: { body: "need help" } },
                          ],
                        },
                      },
                    ],
                  },
                ],
              }),
            );
            const waSig = `sha256=${NodeCrypto.createHmac("sha256", "wa-secret").update(waBody).digest("hex")}`;
            expect(
              (yield* messaging.receiveWhatsAppWebhook(wa.id, waBody, "sha256=bad")).status,
            ).toBe(401);
            expect((yield* messaging.receiveWhatsAppWebhook(wa.id, waBody, waSig)).status).toBe(
              200,
            );
            expect(inboundMessages.some((m) => m.platform === "whatsapp")).toBe(false);

            yield* messaging.action({
              _tag: "whatsappAddSender",
              connectionId: wa.id,
              sender: { id: "+15550199", kind: "contact", name: "Support User", readOnly: false },
            });
            const waApprovedBody = new TextEncoder().encode(
              encodeJson({
                entry: [
                  {
                    changes: [
                      {
                        value: {
                          messages: [
                            { id: "wa-allow-1", from: "+15550199", text: { body: "need help" } },
                          ],
                        },
                      },
                    ],
                  },
                ],
              }),
            );
            const waApprovedSig = `sha256=${NodeCrypto.createHmac("sha256", "wa-secret").update(waApprovedBody).digest("hex")}`;
            expect(
              (yield* messaging.receiveWhatsAppWebhook(wa.id, waApprovedBody, waApprovedSig))
                .status,
            ).toBe(200);
            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "Polling Telegram",
              token: "tg-poll-token",
              defaultChatId: "-10099",
              channelId: "chan-poll",
            });
            yield* messaging.pollTelegramOnce();
          }).pipe(Effect.provide(testLayer("t3-openbot-msg-cfg-")));

          expect(slackMentions).toHaveLength(1);
          expect(slackMentions[0]?.text).toBe("deploy now");
          expect(telegramMentions).toHaveLength(2);
          expect(telegramMentions[0]?.authorName).toBe("alice");
          expect(telegramMentions[1]?.text).toBe("polled update");
          expect(inboundMessages.map((m) => `${m.platform}:${m.text}`)).toEqual([
            "slack:deploy now",
            "telegram:check status",
            "whatsapp:need help",
            "telegram:polled update",
          ]);
          expect(
            outbound.some((r) => r.url.includes("api.telegram.org/bottg-token/sendMessage")),
          ).toBe(true);
          expect(
            outbound.some((r) => r.url.includes("discord.com/api/v10/channels/999888/messages")),
          ).toBe(true);
          expect(outbound.some((r) => r.url === "https://slack.com/api/chat.postMessage")).toBe(
            true,
          );
          expect(
            outbound.some((r) => r.url.includes("graph.facebook.com/v21.0/123456789/messages")),
          ).toBe(true);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "runs Discord Gateway v10 lifecycle (HELLO -> IDENTIFY -> HEARTBEAT -> MESSAGE_CREATE & discordMention) and cleans up on disconnect",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-dc-gw-" });

          const wss = yield* Effect.acquireRelease(
            Effect.sync(() => new NodeWS.WebSocketServer({ port: 0 })),
            (server) =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    for (const client of server.clients) client.terminate();
                    server.close(() => resolve());
                  }),
              ),
          );
          if (!wss.address()) {
            yield* Effect.promise(
              () => new Promise<void>((resolve) => wss.once("listening", resolve)),
            );
          }
          const address = wss.address();
          if (typeof address !== "object" || !address) throw new Error("Missing WSS port");

          const clientFrames = yield* Queue.unbounded<Record<string, unknown>>();
          const socketClosed = yield* Queue.unbounded<number>();
          const mentionQueue = yield* Queue.unbounded<MessagingDiscordMention>();
          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          const statusQueue = yield* Queue.unbounded<string>();

          wss.on("connection", (ws) => {
            ws.send(encodeJson({ op: 10, d: { heartbeat_interval: 60 } }));
            ws.on("message", (raw) => {
              const frame = decodeJson(String(raw)) as Record<string, unknown>;
              Queue.offerUnsafe(clientFrames, frame);
              if (frame.op === 2) {
                ws.send(
                  encodeJson({
                    op: 0,
                    s: 1,
                    t: "READY",
                    d: {
                      session_id: "sess-dc-1",
                      user: { id: "bot-999", username: "t3-discord-bot" },
                    },
                  }),
                );
              } else if (frame.op === 1) {
                ws.send(encodeJson({ op: 11 }));
              }
            });
            ws.on("close", (code) => {
              Queue.offerUnsafe(socketClosed, code);
            });
          });

          const mockFetch: typeof fetch = async (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url.includes("discord.com/api/v10/users/@me")) {
              return makeJsonResponse({ username: "t3-discord-bot" });
            }
            return makeJsonResponse({ ok: true });
          };

          yield* Effect.gen(function* () {
            let messagingRef: Effect.Success<ReturnType<typeof makeBotMessaging>> | null = null;
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {
                const dc = messagingRef?.snapshot().connections[0];
                if (dc?.gatewayStatus) Queue.offerUnsafe(statusQueue, dc.gatewayStatus);
              },
              httpFetch: mockFetch,
              discordGatewayUrl: `ws://127.0.0.1:${address.port}/?v=10&encoding=json`,
              onDiscordMention: (mention) => Queue.offer(mentionQueue, mention).pipe(Effect.asVoid),
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
            });
            messagingRef = messaging;

            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Gateway Discord",
              token: "dc-gw-token",
              gatewayEnabled: true,
              botId: "bot-eng",
              channelId: "chan-eng",
            });

            // Wait for IDENTIFY (op 2)
            const identify = yield* Queue.take(clientFrames);
            expect(identify.op).toBe(2);
            expect((identify.d as { token?: string; intents?: number }).token).toBe("dc-gw-token");
            expect((identify.d as { token?: string; intents?: number }).intents).toBe(37377);

            // Wait for HEARTBEAT (op 1) after READY
            const heartbeat = yield* Queue.take(clientFrames);
            expect(heartbeat.op).toBe(1);
            expect(heartbeat.d).toBe(1);

            const connectedConn = messaging.snapshot().connections[0]!;
            expect(connectedConn.gatewayEnabled).toBe(true);
            expect(connectedConn.gatewayStatus).toBe("connected");

            // Push a bot self-message (must be ignored) followed by a real user mention with attachment
            const serverSocket = [...wss.clients][0]!;
            serverSocket.send(
              encodeJson({
                op: 0,
                s: 2,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-self",
                  channel_id: "ch-1",
                  guild_id: "g-1",
                  content: "echo from bot",
                  author: { id: "bot-999", username: "t3-discord-bot", bot: true },
                },
              }),
            );
            serverSocket.send(
              encodeJson({
                op: 0,
                s: 3,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-42",
                  channel_id: "ch-1",
                  guild_id: "g-1",
                  content: "<@bot-999> review this diagram",
                  author: { id: "u-77", username: "carol" },
                  member: { roles: ["role-eng"] },
                  mentions: [{ id: "bot-999" }],
                  attachments: [
                    {
                      id: "att-1",
                      filename: "diagram.png",
                      content_type: "image/png",
                      url: "https://cdn.discordapp.com/attachments/1/2/diagram.png",
                      size: 4096,
                    },
                  ],
                },
              }),
            );

            const mention = yield* Queue.take(mentionQueue);
            expect(mention.connectionId).toBe(connectedConn.id);
            expect(mention.authorName).toBe("carol");
            expect(mention.authorRoleIds).toEqual(["role-eng"]);
            expect(mention.text).toBe("review this diagram");
            expect(mention.files).toHaveLength(1);
            expect(mention.files[0]?.name).toBe("diagram.png");

            const inbound = yield* Queue.take(inboundQueue);
            expect(inbound.platform).toBe("discord");
            expect(inbound.chatId).toBe("ch-1");
            expect(inbound.botId).toBe("bot-eng");
            expect(inbound.channelId).toBe("chan-eng");
            expect(inbound.attachments).toEqual([
              {
                name: "diagram.png",
                mimeType: "image/png",
                url: "https://cdn.discordapp.com/attachments/1/2/diagram.png",
                sizeBytes: 4096,
              },
            ]);
            expect(inbound.text).toContain("diagram.png");

            // Disconnecting cleanly closes the WebSocket
            yield* messaging.action({ _tag: "disconnect", id: connectedConn.id });
            const closeCode = yield* Queue.take(socketClosed);
            expect(closeCode).toBe(1000);
          }).pipe(Effect.provide(testLayer("t3-openbot-dc-gw-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "runs Slack Socket Mode (apps.connections.open -> envelope_id ack -> events_api routing with files)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-slack-sm-" });

          const wss = yield* Effect.acquireRelease(
            Effect.sync(() => new NodeWS.WebSocketServer({ port: 0 })),
            (server) =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    for (const client of server.clients) client.terminate();
                    server.close(() => resolve());
                  }),
              ),
          );
          if (!wss.address()) {
            yield* Effect.promise(
              () => new Promise<void>((resolve) => wss.once("listening", resolve)),
            );
          }
          const address = wss.address();
          if (typeof address !== "object" || !address) throw new Error("Missing WSS port");

          const ackQueue = yield* Queue.unbounded<Record<string, unknown>>();
          const connectedSocketQueue = yield* Queue.unbounded<NodeWS.WebSocket>();
          const closedQueue = yield* Queue.unbounded<number>();
          const slackMentions = yield* Queue.unbounded<MessagingSlackMention>();
          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          let openAuthHeader: string | null = null;

          wss.on("connection", (ws) => {
            ws.send(encodeJson({ type: "hello" }));
            Queue.offerUnsafe(connectedSocketQueue, ws);
            ws.on("message", (raw) => {
              Queue.offerUnsafe(ackQueue, decodeJson(String(raw)) as Record<string, unknown>);
            });
            ws.on("close", (code) => {
              Queue.offerUnsafe(closedQueue, code);
            });
          });

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const headers = new Headers(init?.headers);
            if (url === "https://slack.com/api/auth.test") {
              return makeJsonResponse({
                ok: true,
                team: "Acme",
                team_id: "T1",
                user: "t3bot",
                user_id: "UBOT",
              });
            }
            if (url === "https://slack.com/api/apps.connections.open") {
              openAuthHeader = headers.get("authorization");
              return makeJsonResponse({ ok: true, url: `ws://127.0.0.1:${address.port}` });
            }
            return makeJsonResponse({ ok: true });
          };

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onSlackMention: (mention) => Queue.offer(slackMentions, mention).pipe(Effect.asVoid),
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "Socket Slack",
              token: "xoxb-socket-bot",
              appToken: "xapp-1-socket-token",
              channelId: "chan-ops",
              botId: "bot-ops",
            });

            const ws = yield* Queue.take(connectedSocketQueue);
            expect(openAuthHeader).toBe("Bearer xapp-1-socket-token");

            ws.send(
              encodeJson({
                envelope_id: "env-123",
                type: "events_api",
                payload: {
                  event: {
                    type: "app_mention",
                    channel: "C777",
                    user: "U55",
                    text: "<@U00> inspect crash log",
                    ts: "1700000123.000200",
                    files: [
                      {
                        id: "F-9",
                        name: "crash.log",
                        mimetype: "text/plain",
                        url_private: "https://files.slack.com/files-pri/T1-F9/crash.log",
                        size: 256,
                      },
                    ],
                  },
                },
              }),
            );

            const ack = yield* Queue.take(ackQueue);
            expect(ack).toEqual({ envelope_id: "env-123" });

            const mention = yield* Queue.take(slackMentions);
            expect(mention.channelId).toBe("C777");
            expect(mention.files).toHaveLength(1);
            expect(mention.files[0]?.name).toBe("crash.log");

            const inbound = yield* Queue.take(inboundQueue);
            expect(inbound.platform).toBe("slack");
            expect(inbound.botId).toBe("bot-ops");
            expect(inbound.channelId).toBe("chan-ops");
            expect(inbound.attachments).toEqual([
              {
                name: "crash.log",
                mimeType: "text/plain",
                url: "https://files.slack.com/files-pri/T1-F9/crash.log",
                sizeBytes: 256,
              },
            ]);
            expect(inbound.text).toContain("crash.log");

            const conn = messaging.snapshot().connections[0]!;
            expect(conn.socketModeEnabled).toBe(true);
            expect(conn.socketModeStatus).toBe("connected");

            yield* messaging.action({ _tag: "disconnect", id: conn.id });
            const closeCode = yield* Queue.take(closedQueue);
            expect(closeCode).toBe(1000);
          }).pipe(Effect.provide(testLayer("t3-openbot-slack-sm-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "supports outbound and inbound attachments across Telegram, Discord, Slack, and WhatsApp",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-att-" });

          const requests: Array<{
            url: string;
            method: string;
            isFormData: boolean;
            formKeys: string[];
            bodyText: string | null;
          }> = [];
          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const isFormData = init?.body instanceof FormData;
            const formKeys = isFormData ? [...(init.body as FormData).keys()] : [];
            const bodyText =
              typeof init?.body === "string"
                ? init.body
                : init?.body instanceof URLSearchParams
                  ? init.body.toString()
                  : null;
            requests.push({
              url,
              method: init?.method ?? "GET",
              isFormData,
              formKeys,
              bodyText,
            });
            if (url.includes("api.telegram.org") && url.endsWith("/getMe")) {
              return makeJsonResponse({ ok: true, result: { username: "att_tg_bot" } });
            }
            if (url.includes("api.telegram.org") && url.includes("/getFile")) {
              return makeJsonResponse({ ok: true, result: { file_path: "photos/file_42.jpg" } });
            }
            if (url.includes("discord.com/api/v10/users/@me")) {
              return makeJsonResponse({ username: "att-dc-bot" });
            }
            if (url === "https://slack.com/api/auth.test") {
              return makeJsonResponse({ ok: true, team: "Acme", user: "attbot" });
            }
            if (url === "https://slack.com/api/files.getUploadURLExternal") {
              return makeJsonResponse({
                ok: true,
                upload_url: "https://files.slack.com/upload/v1/abc",
                file_id: "F-UPLOAD-1",
              });
            }
            if (url === "https://files.slack.com/upload/v1/abc") {
              return new Response("ok", { status: 200 });
            }
            if (url === "https://slack.com/api/files.completeUploadExternal") {
              return makeJsonResponse({ ok: true });
            }
            if (url.endsWith("/123456789/media")) {
              return makeJsonResponse({ id: "wa-media-77" });
            }
            if (url.includes("graph.facebook.com/v21.0/wa-in-img")) {
              return makeJsonResponse({ url: "https://lookaside.fbsbx.com/wa-in-img.jpg" });
            }
            if (url.includes("graph.facebook.com/v21.0/123456789") && !url.endsWith("/messages")) {
              return makeJsonResponse({ display_phone_number: "+1 555-0200" });
            }
            return makeJsonResponse({ ok: true });
          };

          const inboundMessages: InboundExternalMessage[] = [];
          const samplePngBase64 = Buffer.from("fake-png-bytes").toString("base64");
          const samplePdfBase64 = Buffer.from("fake-pdf-bytes").toString("base64");

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inboundMessages.push(msg);
                }),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "TG Att",
              token: "tg-att",
              signingSecret: "tg-att-secret",
              defaultChatId: "-100",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "DC Att",
              token: "dc-att",
              gatewayEnabled: false,
              defaultChatId: "dc-ch-1",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "SL Att",
              token: "xoxb-att",
              signingSecret: "sl-att-secret",
              defaultChatId: "C100",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "WA Att",
              token: "wa-att",
              signingSecret: "wa-att-secret",
              phoneNumberId: "123456789",
              defaultChatId: "+15550299",
            });

            const list = messaging.snapshot().connections;
            const tg = list.find((c) => c.platform === "telegram")!;
            const dc = list.find((c) => c.platform === "discord")!;
            const sl = list.find((c) => c.platform === "slack")!;
            const wa = list.find((c) => c.platform === "whatsapp")!;

            // Outbound attachments via action._tag === "send"
            expect(
              yield* messaging.action({
                _tag: "send",
                connectionId: tg.id,
                placeId: "-100",
                text: "Here are files",
                attachments: [
                  { name: "shot.png", mimeType: "image/png", dataBase64: samplePngBase64 },
                  { name: "spec.pdf", mimeType: "application/pdf", dataBase64: samplePdfBase64 },
                ],
              }),
            ).toEqual({ _tag: "sent", posted: true });

            expect(
              yield* messaging.action({
                _tag: "send",
                connectionId: dc.id,
                placeId: "dc-ch-1",
                text: "Discord upload",
                attachments: [
                  { name: "shot.png", mimeType: "image/png", dataBase64: samplePngBase64 },
                ],
              }),
            ).toEqual({ _tag: "sent", posted: true });

            expect(
              yield* messaging.action({
                _tag: "send",
                connectionId: sl.id,
                placeId: "C100",
                text: "Slack upload",
                attachments: [
                  { name: "spec.pdf", mimeType: "application/pdf", dataBase64: samplePdfBase64 },
                ],
              }),
            ).toEqual({ _tag: "sent", posted: true });

            expect(
              yield* messaging.action({
                _tag: "send",
                connectionId: wa.id,
                placeId: "+15550299",
                text: "WhatsApp photo",
                attachments: [
                  { name: "shot.png", mimeType: "image/png", dataBase64: samplePngBase64 },
                ],
              }),
            ).toEqual({ _tag: "sent", posted: true });

            // Inbound Telegram photo + caption
            const tgPhotoBody = new TextEncoder().encode(
              encodeJson({
                message: {
                  message_id: 101,
                  chat: { id: -100, type: "supergroup", title: "Media Group" },
                  from: { id: 8, username: "dana" },
                  caption: "@att_tg_bot photo caption",
                  photo: [
                    { file_id: "small-id", file_unique_id: "s1", file_size: 100 },
                    { file_id: "large-id", file_unique_id: "l1", file_size: 2048 },
                  ],
                },
              }),
            );
            expect(
              (yield* messaging.receiveTelegramWebhook(tg.id, tgPhotoBody, "tg-att-secret")).status,
            ).toBe(200);

            // Inbound WhatsApp image (approve sender first; default-deny on connect)
            yield* messaging.action({
              _tag: "whatsappAddSender",
              connectionId: wa.id,
              sender: { id: "+15550299", kind: "contact", name: "Media User", readOnly: false },
            });
            const waImgBody = new TextEncoder().encode(
              encodeJson({
                entry: [
                  {
                    changes: [
                      {
                        value: {
                          messages: [
                            {
                              from: "+15550299",
                              image: {
                                id: "wa-in-img",
                                mime_type: "image/jpeg",
                                caption: "receipt",
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              }),
            );
            const waImgSig = `sha256=${NodeCrypto.createHmac("sha256", "wa-att-secret").update(waImgBody).digest("hex")}`;
            expect(
              (yield* messaging.receiveWhatsAppWebhook(wa.id, waImgBody, waImgSig)).status,
            ).toBe(200);
          }).pipe(Effect.provide(testLayer("t3-openbot-att-cfg-")));

          // Verify outbound requests
          const tgPhotoReq = requests.find((r) => r.url.endsWith("/sendPhoto"));
          const tgDocReq = requests.find((r) => r.url.endsWith("/sendDocument"));
          expect(tgPhotoReq?.isFormData).toBe(true);
          expect(tgPhotoReq?.formKeys).toEqual(
            expect.arrayContaining(["chat_id", "caption", "photo"]),
          );
          expect(tgDocReq?.isFormData).toBe(true);
          expect(tgDocReq?.formKeys).toEqual(expect.arrayContaining(["chat_id", "document"]));

          const dcMsgReq = requests.find((r) => r.url.includes("/channels/dc-ch-1/messages"));
          expect(dcMsgReq?.isFormData).toBe(true);
          expect(dcMsgReq?.formKeys).toEqual(expect.arrayContaining(["payload_json", "files[0]"]));

          expect(
            requests.some((r) => r.url === "https://slack.com/api/files.getUploadURLExternal"),
          ).toBe(true);
          expect(requests.some((r) => r.url === "https://files.slack.com/upload/v1/abc")).toBe(
            true,
          );
          const slackComplete = requests.find(
            (r) => r.url === "https://slack.com/api/files.completeUploadExternal",
          );
          expect(slackComplete?.bodyText).toContain("F-UPLOAD-1");

          expect(requests.some((r) => r.url.endsWith("/123456789/media") && r.isFormData)).toBe(
            true,
          );
          const waSendReq = requests.find((r) => r.url.endsWith("/123456789/messages"));
          expect(waSendReq?.bodyText).toContain("wa-media-77");
          expect(waSendReq?.bodyText).toContain('"type":"image"');

          // Verify inbound attachments (Telegram stores only file_id, never leaks bot token URL)
          expect(inboundMessages).toHaveLength(2);
          expect(inboundMessages[0]?.platform).toBe("telegram");
          expect(inboundMessages[0]?.attachments).toEqual([
            {
              name: "photo-l1.jpg",
              mimeType: "image/jpeg",
              url: "large-id",
              sizeBytes: 2048,
            },
          ]);
          expect(inboundMessages[0]?.text).toContain("photo caption");
          expect(inboundMessages[0]?.text).not.toContain("tg-att");
          expect(inboundMessages[0]?.text).not.toContain("api.telegram.org/file/bot");

          expect(inboundMessages[1]?.platform).toBe("whatsapp");
          expect(inboundMessages[1]?.attachments).toEqual([
            {
              name: "image-wa-in-img.jpg",
              mimeType: "image/jpeg",
              url: "https://lookaside.fbsbx.com/wa-in-img.jpg",
            },
          ]);
          expect(inboundMessages[1]?.text).toContain("receipt");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "pairs personal WhatsApp via WhatsAppRuntime QR/code flow, enforces 4 OpenBot behavior modes, chunks outbound messages, and cleans up cleanly",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wa-personal-" });

          interface FakeWhatsAppSocketControl {
            socket: WhatsAppSocket;
            readonly sent: Array<{ jid: string; content: unknown }>;
            readonly pairingCodePhones: string[];
            ended: boolean;
            emitEv: (event: string, arg: unknown) => void;
          }

          const createdSockets: FakeWhatsAppSocketControl[] = [];
          const socketCreatedQueue = yield* Queue.unbounded<FakeWhatsAppSocketControl>();
          const sentQueue = yield* Queue.unbounded<{ jid: string; content: unknown }>();
          let msgSeq = 0;

          const createFakeWhatsAppSocket: WhatsAppSocketFactory = () => {
            const evListeners = new Map<string, Array<(arg: unknown) => void>>();
            const ackListeners: Array<(ack: WhatsAppAck) => void> = [];
            const sent: Array<{ jid: string; content: unknown }> = [];
            const pairingCodePhones: string[] = [];

            const control: FakeWhatsAppSocketControl = {
              socket: null as unknown as WhatsAppSocket,
              sent,
              pairingCodePhones,
              ended: false,
              emitEv: (event, arg) => {
                for (const listener of evListeners.get(event) ?? []) {
                  listener(arg);
                }
              },
            };

            const socket: WhatsAppSocket = {
              ev: {
                on(event, listener) {
                  const key = String(event);
                  const list = evListeners.get(key) ?? [];
                  list.push(listener as (arg: unknown) => void);
                  evListeners.set(key, list);
                },
              },
              ws: {
                on(event, listener) {
                  if (event === MESSAGE_ACK) {
                    ackListeners.push(listener as (ack: WhatsAppAck) => void);
                  }
                },
              },
              user: { id: "15551234567:1@s.whatsapp.net" },
              async sendMessage(jid, content, options) {
                msgSeq += 1;
                const id = options?.messageId ?? `sent-${msgSeq}`;
                sent.push({ jid, content });
                Queue.offerUnsafe(sentQueue, { jid, content });
                queueMicrotask(() => {
                  for (const listener of ackListeners) {
                    listener({ attrs: { id } });
                  }
                });
                return {
                  key: { remoteJid: jid, id, fromMe: true },
                  message: { conversation: "text" in content ? content.text : "" },
                } as WAMessage;
              },
              async requestPairingCode(phoneNumber) {
                pairingCodePhones.push(phoneNumber);
                return "AB12-CD34";
              },
              async logout() {},
              end() {
                control.ended = true;
              },
              async groupFetchAllParticipating() {
                return {};
              },
              async groupMetadata(jid) {
                return { id: jid, subject: "Test Group" } as Awaited<
                  ReturnType<WhatsAppSocket["groupMetadata"]>
                >;
              },
              async onWhatsApp(...numbers) {
                return numbers.map((n) => ({ jid: `${n}@s.whatsapp.net`, exists: true }));
              },
              async updateMediaMessage(message) {
                return message;
              },
              signalRepository: {
                lidMapping: {
                  async getPNForLID() {
                    return null;
                  },
                  async getLIDForPN() {
                    return null;
                  },
                },
              },
            };
            control.socket = socket;
            createdSockets.push(control);
            Queue.offerUnsafe(socketCreatedQueue, control);
            return socket;
          };

          let fakeNow = yield* Clock.currentTimeMillis;
          const nextNow = () => {
            fakeNow += 2_000;
            return fakeNow;
          };

          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          const changeQueue = yield* Queue.unbounded<void>();

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {
                Queue.offerUnsafe(changeQueue, undefined);
              },
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
              whatsappCreateSocket: createFakeWhatsAppSocket,
              whatsappFetchVersion: async () => [2, 3000, 1],
              whatsappNow: nextNow,
            });

            // 1. Create Personal WhatsApp connection without needing a Cloud API token
            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "My Personal WhatsApp",
              whatsappMode: "personal",
              everyMessage: false,
              readOnly: false,
              statusReactions: true,
              workingMessage: true,
              channelId: "chan-wa",
              botId: "bot-wa",
            });

            const initial = messaging.snapshot().connections[0]!;
            expect(initial.platform).toBe("whatsapp");
            expect(initial.whatsappMode).toBe("personal");
            expect(initial.whatsappStatus).toBe("idle");
            expect(initial.webhookPath).toBeNull();
            expect(initial.everyMessage).toBe(false);
            expect(initial.readOnly).toBe(false);
            expect(initial.statusReactions).toBe(true);
            expect(initial.workingMessage).toBe(true);

            // 2. Start QR pairing and stream live QR update via changed()
            yield* messaging.action({
              _tag: "whatsappStartPairing",
              connectionId: initial.id,
            });
            const sock1 = yield* Queue.take(socketCreatedQueue);
            sock1.emitEv("connection.update", { qr: "2@LIVE-QR-PAYLOAD" });

            const pairingSnap = messaging.snapshot().connections[0]!;
            expect(pairingSnap.whatsappStatus).toBe("connecting");
            expect(pairingSnap.whatsappQr).toBe("2@LIVE-QR-PAYLOAD");

            // 3. Complete pairing (creds.update + connection open)
            sock1.emitEv("creds.update", {
              me: { id: "15551234567:1@s.whatsapp.net", name: "Owner" },
            });
            sock1.emitEv("connection.update", { connection: "open" });

            // Wait for the linked event to persist phone number + accountLabel
            let linkedConn = messaging.snapshot().connections[0]!;
            while (!linkedConn.accountLabel) {
              yield* Queue.take(changeQueue);
              linkedConn = messaging.snapshot().connections[0]!;
            }
            expect(linkedConn.whatsappStatus).toBe("connected");
            expect(linkedConn.whatsappQr).toBeNull();
            expect(linkedConn.whatsappPhoneNumber).toBe("15551234567");
            expect(linkedConn.accountLabel).toContain("4567");

            // Pairing sends a welcome message to the owner's self-chat (upstream whatsapp-connect.ts parity)
            const welcomeEntry = yield* Queue.take(sentQueue);
            expect(welcomeEntry.jid).toBe("15551234567@s.whatsapp.net");
            expect((welcomeEntry.content as { text?: string }).text).toContain("linked");

            const groupJid = "120363012345678901@g.us";
            // Explicitly allowlist group & contact (default-deny matches upstream OpenBot)
            yield* messaging.addWhatsAppSender(initial.id, {
              id: groupJid,
              kind: "group",
              name: "Sprint Group",
              readOnly: false,
              everyMessage: false,
            });
            yield* messaging.addWhatsAppSender(initial.id, {
              id: "+1 555-0199",
              kind: "contact",
              name: "Recipient",
              readOnly: false,
            });
            const msgTimestampSec = Math.floor(fakeNow / 1_000) + 10;

            // 4. Group message WITHOUT mention when everyMessage=false is gated out
            sock1.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: groupJid,
                    id: "grp-no-mention",
                    fromMe: false,
                    participant: "15550001111@s.whatsapp.net",
                  },
                  pushName: "Bob",
                  messageTimestamp: msgTimestampSec,
                  message: { conversation: "casual chatter without mention" },
                } as WAMessage,
              ],
            });

            // 5. Group message WITH mention triggers statusReactions (👀/✅), workingMessage, and onInboundMessage
            sock1.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: groupJid,
                    id: "grp-mentioned",
                    fromMe: false,
                    participant: "15550001111@s.whatsapp.net",
                  },
                  pushName: "Bob",
                  messageTimestamp: msgTimestampSec + 1,
                  message: {
                    extendedTextMessage: {
                      text: "@15551234567 summarize the sprint",
                      contextInfo: {
                        mentionedJid: ["15551234567@s.whatsapp.net"],
                      },
                    },
                  },
                } as WAMessage,
              ],
            });

            const firstInbound = yield* Queue.take(inboundQueue);
            expect(firstInbound.platform).toBe("whatsapp");
            expect(firstInbound.chatId).toBe(groupJid);
            expect(firstInbound.text).toBe("summarize the sprint");
            expect(firstInbound.botId).toBe("bot-wa");
            expect(firstInbound.channelId).toBe("chan-wa");

            // Drain 👀 reaction on receipt (ExternalImBridge owns the single tracked working message)
            const receiptEntry = yield* Queue.take(sentQueue);
            expect(
              typeof receiptEntry.content === "object" &&
                receiptEntry.content !== null &&
                "react" in receiptEntry.content
                ? (receiptEntry.content as { react: { text: string } }).react.text
                : null,
            ).toBe("👀");
            // Working status message is suppressed in WhatsApp groups by postsStatus() (self-chat only)
            const workingPost = yield* messaging.postStatusMessage("bot:bot-wa", {
              text: "Working on it…",
              kind: "working",
            });
            expect(workingPost.ok).toBe(false);
            // Working status message DOES post in the owner's self-chat when workingMessage=true
            const selfWorkingPost = yield* messaging.postStatusMessage(
              { connectionId: initial.id, chatId: "15551234567@s.whatsapp.net" },
              {
                text: "Working on it…",
                kind: "working",
              },
            );
            expect(selfWorkingPost.ok).toBe(true);
            const workingEntry = yield* Queue.take(sentQueue);
            expect(
              typeof workingEntry.content === "object" &&
                workingEntry.content !== null &&
                "text" in workingEntry.content
                ? (workingEntry.content as { text: string }).text
                : null,
            ).toBe("Working on it…");

            // Completing the turn removes 👀 ("") and applies terminal ✅ reaction
            expect(yield* messaging.sendStatusUpdate("bot:bot-wa", { type: "completed" })).toEqual({
              ok: true,
            });
            const completionTwo = [yield* Queue.take(sentQueue), yield* Queue.take(sentQueue)];
            const completionReactions = completionTwo
              .map((entry) =>
                typeof entry.content === "object" &&
                entry.content !== null &&
                "react" in entry.content
                  ? (entry.content as { react: { text: string } }).react.text
                  : null,
              )
              .filter((r): r is string => r !== null);
            expect(completionReactions).toEqual(["", "✅"]);

            yield* messaging.action({
              _tag: "update",
              id: initial.id,
              everyMessage: true,
              statusReactions: false,
              workingMessage: false,
            });
            yield* messaging.setWhatsAppGroupEveryMessage(initial.id, groupJid, true);

            // 6. With everyMessage=true, group message WITHOUT mention is now routed without reactions/workingMessage
            const sentCountBeforeEveryMsg = sock1.sent.length;
            sock1.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: groupJid,
                    id: "grp-every-msg",
                    fromMe: false,
                    participant: "15550002222@s.whatsapp.net",
                  },
                  pushName: "Carol",
                  messageTimestamp: msgTimestampSec + 2,
                  message: { conversation: "plain group message answered in everyMessage mode" },
                } as WAMessage,
              ],
            });
            const secondInbound = yield* Queue.take(inboundQueue);
            expect(secondInbound.text).toBe("plain group message answered in everyMessage mode");
            expect(secondInbound.senderName).toBe("Carol");
            // statusReactions & workingMessage are now off
            expect(sock1.sent.length).toBe(sentCountBeforeEveryMsg);

            // 7. Outbound long markdown splits via vendored whatsAppChunks and sends via live socket
            const longParagraph = "Paragraph content for chunk verification. ".repeat(140);
            const expectedChunks = whatsAppChunks(longParagraph);
            expect(expectedChunks.length).toBeGreaterThan(1);
            const sentCountBeforeLong = sock1.sent.length;
            expect(yield* messaging.post(initial.id, "+1 555-0199", longParagraph)).toEqual({
              posted: true,
            });
            const outboundChunks = sock1.sent.slice(sentCountBeforeLong);
            expect(outboundChunks).toHaveLength(expectedChunks.length);
            expect(outboundChunks[0]?.jid).toBe("15550199@s.whatsapp.net");
            expect((outboundChunks[0]?.content as { text?: string } | undefined)?.text).toBe(
              expectedChunks[0],
            );

            // 8. Outbound attachment sends buffer via live socket
            const sentCountBeforeAtt = sock1.sent.length;
            expect(
              yield* messaging.action({
                _tag: "send",
                connectionId: initial.id,
                placeId: "+15550199",
                text: "Here is a chart",
                attachments: [
                  {
                    name: "chart.png",
                    mimeType: "image/png",
                    dataBase64: Buffer.from("png-bytes").toString("base64"),
                  },
                ],
              }),
            ).toEqual({ _tag: "sent", posted: true });
            const attSent = sock1.sent[sentCountBeforeAtt]?.content as {
              image?: Buffer | { url?: string };
              caption?: string;
            };
            expect(attSent?.image).toBeDefined();
            expect(attSent?.caption).toBe("Here is a chart");

            // 9. Read-only mode blocks outbound sends cleanly
            yield* messaging.action({
              _tag: "update",
              id: initial.id,
              readOnly: true,
            });
            const sentCountBeforeReadOnly = sock1.sent.length;
            expect(yield* messaging.post(initial.id, "+15550199", "Should be blocked")).toEqual({
              failure: "refused",
            });
            expect(sock1.sent.length).toBe(sentCountBeforeReadOnly);

            // 10. Stop pairing closes socket cleanly
            yield* messaging.action({
              _tag: "whatsappStopPairing",
              connectionId: initial.id,
            });
            expect(sock1.ended).toBe(true);
            expect(messaging.snapshot().connections[0]?.whatsappStatus).toBe("disconnected");

            // 11. Phone-number pairing code flow
            yield* messaging.action({
              _tag: "whatsappStartPairing",
              connectionId: initial.id,
              phoneNumber: "+1 555 123 4567",
            });
            const sock2 = yield* Queue.take(socketCreatedQueue);
            sock2.emitEv("connection.update", { qr: "2@PHONE-CODE-QR" });
            let codeConn = messaging.snapshot().connections[0]!;
            while (!codeConn.whatsappPairingCode) {
              yield* Queue.take(changeQueue);
              codeConn = messaging.snapshot().connections[0]!;
            }
            expect(sock2.pairingCodePhones).toEqual(["15551234567"]);
            expect(codeConn.whatsappPairingCode).toBe("AB12CD34");

            // Stop cleanly before verifying persistence across reload
            yield* messaging.action({
              _tag: "whatsappStopPairing",
              connectionId: initial.id,
            });
            expect(sock2.ended).toBe(true);
          }).pipe(
            Effect.scoped,
            Effect.andThen(
              // Verify all 4 behavior modes + whatsappMode persisted cleanly to disk
              Effect.scoped(
                Effect.gen(function* () {
                  const reloaded = yield* makeBotMessaging(baseDir, {
                    changed: () => {},
                    whatsappCreateSocket: createFakeWhatsAppSocket,
                    whatsappFetchVersion: async () => [2, 3000, 1],
                    whatsappNow: nextNow,
                  });
                  const persisted = reloaded.snapshot().connections[0]!;
                  expect(persisted.whatsappMode).toBe("personal");
                  expect(persisted.whatsappPhoneNumber).toBe("15551234567");
                  expect(persisted.everyMessage).toBe(true);
                  expect(persisted.readOnly).toBe(true);
                  expect(persisted.statusReactions).toBe(false);
                  expect(persisted.workingMessage).toBe(false);
                }),
              ),
            ),
            Effect.provide(testLayer("t3-openbot-wa-personal-cfg-")),
          );

          expect(createdSockets.length).toBeGreaterThanOrEqual(2);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "routes two-way replies with chunking & transient retry, sends status updates, and exposes workspace history, places, notes, and postMessage helpers",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-twoway-" });
          const sampleFile = path.join(baseDir, "report.txt");
          yield* fs.writeFileString(sampleFile, "quarterly metrics ok");

          const calls: Array<{ url: string; method: string; body: string | null }> = [];
          let slackPostAttempts = 0;

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const body = typeof init?.body === "string" ? init.body : null;
            calls.push({ url, method: init?.method ?? "GET", body });

            if (url === "https://slack.com/api/auth.test") {
              return makeJsonResponse({
                ok: true,
                team: "Acme",
                team_id: "T1",
                user: "t3bot",
                user_id: "UBOT",
              });
            }
            if (
              url.startsWith("https://slack.com/api/conversations.list") ||
              url.startsWith("https://slack.com/api/users.conversations")
            ) {
              return makeJsonResponse({
                ok: true,
                channels: [
                  { id: "C-OPS", name: "ops", is_private: false },
                  { id: "C-SEC", name: "security", is_private: true },
                ],
              });
            }
            if (url === "https://slack.com/api/chat.postMessage") {
              slackPostAttempts += 1;
              if (slackPostAttempts === 1) {
                return makeJsonResponse({ ok: false, error: "transient_503" }, 503);
              }
              return makeJsonResponse({ ok: true });
            }
            if (url.includes("api.telegram.org") && url.endsWith("/getMe")) {
              return makeJsonResponse({ ok: true, result: { username: "reply_tg_bot" } });
            }
            if (url.includes("discord.com/api/v10/users/@me")) {
              return makeJsonResponse({ username: "reply-dc-bot" });
            }
            return makeJsonResponse({ ok: true });
          };

          let slackId = "";
          let tgId = "";
          let dcId = "";

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              retryBaseDelayMs: 5,
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "Reply Slack",
              token: "xoxb-reply",
              signingSecret: "sl-reply-secret",
              channelId: "chan-slack",
              botId: "bot-slack",
              defaultChatId: "C-OPS",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "Reply TG",
              token: "tg-reply",
              signingSecret: "tg-reply-secret",
              channelId: "chan-tg",
              botId: "bot-tg",
              defaultChatId: "-10077",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Reply DC",
              token: "dc-reply",
              gatewayEnabled: false,
              channelId: "chan-dc",
              botId: "bot-dc",
              defaultChatId: "dc-chan-9",
            });

            const list = messaging.snapshot().connections;
            const sl = list.find((c) => c.platform === "slack")!;
            const tg = list.find((c) => c.platform === "telegram")!;
            const dc = list.find((c) => c.platform === "discord")!;
            slackId = sl.id;
            tgId = tg.id;
            dcId = dc.id;

            expect(sl.twoWayAutoReply).toBe(true);

            // Receive Slack inbound webhook -> auto-records route under channelId & bot:<botId>
            const slackEvent = new TextEncoder().encode(
              encodeJson({
                event: {
                  type: "app_mention",
                  channel: "C-OPS",
                  user: "U42",
                  text: "<@BOT> check deploy",
                  ts: "1700000100.000100",
                  thread_ts: "1700000099.000050",
                },
              }),
            );
            const slackTs = String(Math.floor((yield* Clock.currentTimeMillis) / 1000));
            const slackSig = `v0=${NodeCrypto.createHmac("sha256", "sl-reply-secret")
              .update(`v0:${slackTs}:${new TextDecoder().decode(slackEvent)}`)
              .digest("hex")}`;
            expect(
              (yield* messaging.receiveSlackWebhook(sl.id, slackEvent, {
                "x-slack-request-timestamp": slackTs,
                "x-slack-signature": slackSig,
              })).status,
            ).toBe(200);

            expect(messaging.getInboundRoute("chan-slack")).toMatchObject({
              connectionId: sl.id,
              platform: "slack",
              chatId: "C-OPS",
              threadTs: "1700000099.000050",
              replyToMessageId: "1700000100.000100",
            });

            // Forward reply via channelId -> retries transient 503 and preserves thread_ts
            const slackForward = yield* messaging.forwardReplyToExternal(
              "chan-slack",
              "Deploy succeeded on prod.",
            );
            expect(slackForward).toEqual({
              posted: true,
              connectionId: sl.id,
              platform: "slack",
              chatId: "C-OPS",
            });
            expect(slackPostAttempts).toBe(2);

            // Record thread-scoped route for Discord and forward a >2000-char chunked reply
            yield* messaging.recordInboundRoute("thread:thr-dc-1", {
              connectionId: dc.id,
              platform: "discord",
              chatId: "dc-chan-9",
              threadTs: null,
              replyToMessageId: "msg-dc-55",
              senderId: "user-1",
            });
            const longDiscordReply = "Discord chunk line with details.\n".repeat(120);
            const dcForward = yield* messaging.forwardReplyToExternal(
              "thread:thr-dc-1",
              longDiscordReply,
            );
            expect(dcForward.posted).toBe(true);
            const dcPosts = calls.filter((c) =>
              c.url.includes("discord.com/api/v10/channels/dc-chan-9/messages"),
            );
            expect(dcPosts.length).toBeGreaterThanOrEqual(2);
            expect(dcPosts[0]?.body).toContain('"message_reference":{"message_id":"msg-dc-55"}');
            expect(dcPosts[1]?.body).not.toContain("message_reference");

            // Typing indicators on Discord & Telegram
            expect(
              yield* messaging.sendStatusUpdate("thread:thr-dc-1", { type: "typing" }),
            ).toEqual({ ok: true });
            const tgWebhook = new TextEncoder().encode(
              encodeJson({
                message: {
                  message_id: 301,
                  chat: { id: -10077, type: "supergroup" },
                  from: { id: 9, username: "erin" },
                  text: "@reply_tg_bot status?",
                },
              }),
            );
            expect(
              (yield* messaging.receiveTelegramWebhook(tg.id, tgWebhook, "tg-reply-secret")).status,
            ).toBe(200);
            expect(yield* messaging.sendStatusUpdate("bot:bot-tg", { type: "typing" })).toEqual({
              ok: true,
            });
            expect(
              yield* messaging.forwardReplyToExternal("bot:bot-tg", "All green!"),
            ).toMatchObject({ posted: true, platform: "telegram", chatId: "-10077" });

            // Workspace helper 1: listPlaces
            const allPlaces = yield* messaging.listPlaces();
            expect(allPlaces.connections).toHaveLength(3);
            const slackPlaces = yield* messaging.listPlaces({ connectionId: sl.id });
            expect(slackPlaces.places.map((p) => p.id)).toEqual(
              expect.arrayContaining(["C-OPS", "C-SEC"]),
            );

            // Workspace helper 2: remember / list / forget platform notes
            yield* messaging.rememberPlatformNote({
              connectionId: sl.id,
              key: "oncall",
              value: "Alice owns prod deploys",
            });
            expect(messaging.listPlatformNotes({ connectionId: sl.id }).notes).toHaveLength(1);
            expect(messaging.listPlatformNotes({ connectionId: sl.id }).notes[0]?.value).toBe(
              "Alice owns prod deploys",
            );

            // Workspace helper 3: postMessage with replyTo + local file path
            const postPayload = {
              connectionId: dc.id,
              chatId: "dc-chan-9",
              text: "Attached report",
              replyTo: "msg-dc-55",
              files: [sampleFile],
            };
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BotMessaging.postMessage, not Window.postMessage.
            expect(yield* messaging.postMessage(postPayload)).toMatchObject({ posted: true });

            // Workspace helper 4: listHistory (incoming + outgoing, filtered by query)
            const slackHistory = yield* messaging.listHistory({
              connectionId: sl.id,
              chatId: "C-OPS",
              limit: 20,
            });
            expect(slackHistory.messages.map((m) => m.direction)).toEqual(["incoming", "outgoing"]);
            const filtered = yield* messaging.listHistory({
              connectionId: sl.id,
              query: "prod",
            });
            expect(filtered.messages).toHaveLength(1);
            expect(filtered.messages[0]?.text).toContain("Deploy succeeded");

            expect(
              yield* messaging.forgetPlatformNote({ connectionId: sl.id, key: "oncall" }),
            ).toEqual({ deleted: true });
            expect(messaging.listPlatformNotes({ connectionId: sl.id }).notes).toHaveLength(0);
            yield* messaging.rememberPlatformNote({
              connectionId: sl.id,
              key: "release-day",
              value: "Thursdays",
            });
          }).pipe(
            Effect.scoped,
            Effect.andThen(
              // Verify routes, history, and platform notes persist across restart
              Effect.scoped(
                Effect.gen(function* () {
                  const reloaded = yield* makeBotMessaging(baseDir, {
                    changed: () => {},
                    httpFetch: mockFetch,
                  });
                  expect(reloaded.getInboundRoute("chan-slack")?.threadTs).toBe(
                    "1700000099.000050",
                  );
                  expect(reloaded.getInboundRoute("thread:thr-dc-1")?.connectionId).toBe(dcId);
                  expect(
                    (yield* reloaded.listHistory({ connectionId: slackId })).messages.length,
                  ).toBeGreaterThanOrEqual(2);
                  expect(
                    reloaded.listPlatformNotes({ connectionId: slackId }).notes[0]?.value,
                  ).toBe("Thursdays");
                  expect(
                    (yield* reloaded.listHistory({ connectionId: tgId })).messages.length,
                  ).toBeGreaterThanOrEqual(2);
                }),
              ),
            ),
            Effect.provide(testLayer("t3-openbot-twoway-cfg-")),
          );

          expect(
            calls.some((c) => c.url.includes("discord.com/api/v10/channels/dc-chan-9/typing")),
          ).toBe(true);
          expect(
            calls.some((c) => c.url.includes("api.telegram.org/bottg-reply/sendChatAction")),
          ).toBe(true);
          const tgReplyCall = calls.find((c) =>
            c.url.includes("api.telegram.org/bottg-reply/sendMessage"),
          );
          expect(tgReplyCall?.body).toContain('"reply_to_message_id":301');
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "implements WhatsApp Personal pairing requests, per-sender allowlist & read-only, group list & everyMessage, and history archive",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wa-acl-" });

          interface FakeSock {
            socket: WhatsAppSocket;
            sent: Array<{ jid: string; content: unknown }>;
            emitEv: (event: string, arg: unknown) => void;
          }
          const sockQueue = yield* Queue.unbounded<FakeSock>();
          const sentQueue = yield* Queue.unbounded<{ jid: string; content: unknown }>();
          let seq = 0;

          const createFakeSock: WhatsAppSocketFactory = () => {
            const listeners = new Map<string, Array<(arg: unknown) => void>>();
            const acks: Array<(ack: WhatsAppAck) => void> = [];
            const sent: Array<{ jid: string; content: unknown }> = [];
            const ctrl: FakeSock = {
              socket: null as unknown as WhatsAppSocket,
              sent,
              emitEv: (ev, arg) => {
                for (const fn of listeners.get(ev) ?? []) fn(arg);
              },
            };
            ctrl.socket = {
              ev: {
                on(ev, fn) {
                  const key = String(ev);
                  const arr = listeners.get(key) ?? [];
                  arr.push(fn as (arg: unknown) => void);
                  listeners.set(key, arr);
                },
              },
              ws: {
                on(ev, fn) {
                  if (ev === MESSAGE_ACK) acks.push(fn as (ack: WhatsAppAck) => void);
                },
              },
              user: { id: "15551112222:1@s.whatsapp.net" },
              async sendMessage(jid, content, opts) {
                seq += 1;
                const id = opts?.messageId ?? `wa-sent-${seq}`;
                sent.push({ jid, content });
                Queue.offerUnsafe(sentQueue, { jid, content });
                queueMicrotask(() => {
                  for (const ack of acks) ack({ attrs: { id } });
                });
                return { key: { remoteJid: jid, id, fromMe: true }, message: {} } as WAMessage;
              },
              async requestPairingCode() {
                return "12345678";
              },
              async logout() {},
              end() {},
              async groupFetchAllParticipating() {
                return {
                  "120363099988877766@g.us": {
                    id: "120363099988877766@g.us",
                    subject: "Ops Team",
                  } as Awaited<ReturnType<WhatsAppSocket["groupMetadata"]>>,
                };
              },
              async groupMetadata(jid) {
                return { id: jid, subject: "Ops Team" } as Awaited<
                  ReturnType<WhatsAppSocket["groupMetadata"]>
                >;
              },
              async onWhatsApp(...nums) {
                return nums.map((n) => ({ jid: `${n}@s.whatsapp.net`, exists: true }));
              },
              async updateMediaMessage(m) {
                return m;
              },
              signalRepository: {
                lidMapping: {
                  async getPNForLID() {
                    return null;
                  },
                  async getLIDForPN() {
                    return null;
                  },
                },
              },
            };
            Queue.offerUnsafe(sockQueue, ctrl);
            return ctrl.socket;
          };

          let fakeNow = yield* Clock.currentTimeMillis;
          const nextNow = () => {
            fakeNow += 2_000;
            return fakeNow;
          };
          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          const changeQueue = yield* Queue.unbounded<void>();

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {
                Queue.offerUnsafe(changeQueue, undefined);
              },
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
              whatsappCreateSocket: createFakeSock,
              whatsappFetchVersion: async () => [2, 3000, 1],
              whatsappNow: nextNow,
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "ACL WhatsApp",
              whatsappMode: "personal",
              whatsappOwnNumber: false,
              statusReactions: false,
              workingMessage: false,
              channelId: "chan-wa-acl",
            });
            const connId = messaging.snapshot().connections[0]!.id;
            expect(messaging.snapshot().connections[0]?.whatsappOwnNumber).toBe(false);

            yield* messaging.action({ _tag: "whatsappStartPairing", connectionId: connId });
            const sock = yield* Queue.take(sockQueue);
            sock.emitEv("creds.update", {
              me: { id: "15551112222:1@s.whatsapp.net", name: "Host" },
            });
            sock.emitEv("connection.update", { connection: "open" });
            while (!messaging.snapshot().connections[0]?.accountLabel) {
              yield* Queue.take(changeQueue);
            }
            const welcomeMsg = yield* Queue.take(sentQueue);
            expect(welcomeMsg.jid).toBe("15551112222@s.whatsapp.net");
            expect((welcomeMsg.content as { text?: string }).text).toContain("linked");

            const tsSec = Math.floor(fakeNow / 1_000) + 10;

            // 1. Unknown DM when ownNumber=false creates a 6-char pairing request & replies with code
            sock.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: "15559990001@s.whatsapp.net",
                    id: "dm-stranger-1",
                    fromMe: false,
                  },
                  pushName: "Stranger One",
                  messageTimestamp: tsSec,
                  message: { conversation: "hello, let me in" },
                } as WAMessage,
              ],
            });
            const pairingReply = yield* Queue.take(sentQueue);
            const pairingText = (pairingReply.content as { text?: string }).text ?? "";
            const pending = messaging.snapshot().connections[0]?.whatsappPendingRequests ?? [];
            expect(pending).toHaveLength(1);
            expect(pending[0]?.code).toMatch(/^[A-Z0-9]{6}$/u);
            expect(pending[0]?.senderId).toBe("15559990001");
            expect(pairingText).toContain(pending[0]!.code);

            // 2. Approve pairing request -> adds to allowlist, sends approval confirmation, next DM succeeds
            yield* messaging.answerWhatsAppRequest(connId, pending[0]!.code, true);
            const approvedReply = yield* Queue.take(sentQueue);
            expect((approvedReply.content as { text?: string }).text).toContain("approved");
            const afterApprove = messaging.snapshot().connections[0]!;
            expect(afterApprove.whatsappPendingRequests).toHaveLength(0);
            expect(afterApprove.whatsappAllowedSenders?.some((s) => s.id === "15559990001")).toBe(
              true,
            );

            sock.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: "15559990001@s.whatsapp.net",
                    id: "dm-approved-2",
                    fromMe: false,
                  },
                  pushName: "Stranger One",
                  messageTimestamp: tsSec + 1,
                  message: { conversation: "now I am approved" },
                } as WAMessage,
              ],
            });
            const approvedInbound = yield* Queue.take(inboundQueue);
            expect(approvedInbound.text).toBe("now I am approved");

            // 3. Per-sender read-only blocks outbound sends and archives inbound to history
            yield* messaging.setWhatsAppSenderReadOnly(connId, "15559990001", true);
            expect(yield* messaging.post(connId, "15559990001", "should be refused")).toEqual({
              failure: "refused",
            });

            sock.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: "15559990001@s.whatsapp.net",
                    id: "dm-readonly-3",
                    fromMe: false,
                  },
                  pushName: "Stranger One",
                  messageTimestamp: tsSec + 2,
                  message: { conversation: "archived read-only note" },
                } as WAMessage,
              ],
            });

            // 4. List live groups & enable per-group everyMessage (requires group to be added first)
            const groupsRes = yield* messaging.listWhatsAppGroups(connId);
            expect(groupsRes.groups).toEqual([{ id: "120363099988877766@g.us", name: "Ops Team" }]);
            yield* messaging.addWhatsAppSender(connId, {
              id: "120363099988877766@g.us",
              kind: "group",
              name: "Ops Team",
            });
            yield* messaging.setWhatsAppGroupEveryMessage(connId, "120363099988877766@g.us", true);
            sock.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    remoteJid: "120363099988877766@g.us",
                    id: "grp-ops-1",
                    fromMe: false,
                    participant: "15557778888@s.whatsapp.net",
                  },
                  pushName: "Teammate",
                  messageTimestamp: tsSec + 3,
                  message: { conversation: "ops group update" },
                } as WAMessage,
              ],
            });
            const groupInbound = yield* Queue.take(inboundQueue);
            expect(groupInbound.chatId).toBe("120363099988877766@g.us");
            expect(groupInbound.text).toBe("ops group update");

            // Read-only message was NOT delivered to inboundQueue (only groupInbound came next)
            // and IS present in listWhatsAppHistory!
            const history = yield* messaging.listWhatsAppHistory({
              connectionId: connId,
              chatId: "15559990001@s.whatsapp.net",
            });
            expect(history.messages.some((m) => m.text.includes("archived read-only note"))).toBe(
              true,
            );

            // 5. Remove sender & setOwnNumber(true)
            yield* messaging.removeWhatsAppSender(connId, "15559990001");
            expect(
              messaging
                .snapshot()
                .connections[0]?.whatsappAllowedSenders?.some((s) => s.id === "15559990001"),
            ).toBe(false);
            yield* messaging.setWhatsAppOwnNumber(connId, true);
            expect(messaging.snapshot().connections[0]?.whatsappOwnNumber).toBe(true);
          }).pipe(Effect.provide(testLayer("t3-openbot-wa-acl-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "enforces Discord role allowlists on Gateway events, lists guild roles, and creates one-click orchestrator bots",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-dc-roles-" });

          const wss = yield* Effect.acquireRelease(
            Effect.sync(() => new NodeWS.WebSocketServer({ port: 0 })),
            (server) =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    for (const client of server.clients) client.terminate();
                    server.close(() => resolve());
                  }),
              ),
          );
          if (!wss.address()) {
            yield* Effect.promise(
              () => new Promise<void>((resolve) => wss.once("listening", resolve)),
            );
          }
          const address = wss.address();
          if (typeof address !== "object" || !address) throw new Error("Missing WSS port");

          const readyQueue = yield* Queue.unbounded<NodeWS.WebSocket>();
          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          const createdPresets: PlatformOrchestratorPreset[] = [];

          wss.on("connection", (ws) => {
            ws.send(encodeJson({ op: 10, d: { heartbeat_interval: 60_000 } }));
            ws.on("message", (raw) => {
              const frame = decodeJson(String(raw)) as Record<string, unknown>;
              if (frame.op === 2) {
                ws.send(
                  encodeJson({
                    op: 0,
                    s: 1,
                    t: "READY",
                    d: {
                      session_id: "sess-roles",
                      user: { id: "bot-500", username: "role-bot" },
                      guilds: [{ id: "guild-42" }],
                    },
                  }),
                );
                Queue.offerUnsafe(readyQueue, ws);
              }
            });
          });

          const mockFetch: typeof fetch = async (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url.includes("discord.com/api/v10/users/@me")) {
              return makeJsonResponse({ username: "role-bot" });
            }
            if (url.includes("discord.com/api/v10/guilds/guild-42/roles")) {
              return makeJsonResponse([
                { id: "guild-42", name: "@everyone" },
                { id: "role-admin", name: "Admins" },
                { id: "role-eng", name: "Engineers" },
              ]);
            }
            return makeJsonResponse({ ok: true });
          };

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              discordGatewayUrl: `ws://127.0.0.1:${address.port}/?v=10&encoding=json`,
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
              createOrchestratorBot: (preset) =>
                Effect.sync(() => {
                  createdPresets.push(preset);
                  return { botId: `orch-${preset.platform}` };
                }),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Role-Gated Discord",
              token: "dc-role-token",
              gatewayEnabled: true,
              discordGuildId: "guild-42",
              channelId: "chan-dc-roles",
            });
            const connId = messaging.snapshot().connections[0]!.id;
            const serverSocket = yield* Queue.take(readyQueue);

            // List guild roles (filters @everyone) and set allowlist to Admins only
            const roles = yield* messaging.listDiscordRoles(connId);
            expect(roles.roles).toEqual([
              { id: "role-admin", name: "Admins" },
              { id: "role-eng", name: "Engineers" },
            ]);
            yield* messaging.setDiscordAccess(connId, [{ id: "role-admin", name: "Admins" }]);
            expect(yield* messaging.getDiscordAccess(connId)).toEqual({
              allowedRoles: [{ id: "role-admin", name: "Admins" }],
            });

            // One-click orchestrator creation
            const orch = yield* messaging.addPlatformOrchestrator(connId);
            expect(orch.botId).toBe("orch-discord");
            expect(createdPresets[0]?.platform).toBe("discord");
            expect(messaging.snapshot().connections[0]?.botId).toBe("orch-discord");

            // Send blocked message (wrong role) followed by allowed message (Admins role)
            serverSocket.send(
              encodeJson({
                op: 0,
                s: 2,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-blocked",
                  channel_id: "ch-9",
                  guild_id: "guild-42",
                  content: "<@bot-500> unauthorized request",
                  author: { id: "u-guest", username: "guest" },
                  member: { roles: ["role-eng"] },
                },
              }),
            );
            serverSocket.send(
              encodeJson({
                op: 0,
                s: 3,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-allowed",
                  channel_id: "ch-9",
                  guild_id: "guild-42",
                  content: "<@bot-500> authorized request",
                  author: { id: "u-admin", username: "admin" },
                  member: { roles: ["role-admin"] },
                },
              }),
            );

            const received = yield* Queue.take(inboundQueue);
            expect(received.senderName).toBe("admin");
            expect(received.text).toBe("authorized request");
          }).pipe(Effect.provide(testLayer("t3-openbot-dc-roles-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "connects whatsapp-agent via vendored WhatsAppAgentRuntime/driver, receives long-polled messages, and forwards two-way replies",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wa-agent-" });

          const sentMessages: Array<Record<string, unknown>> = [];
          const sentStatuses: Array<Record<string, unknown>> = [];
          const nowEpochSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          let updateCalls = 0;

          const server = yield* Effect.acquireRelease(
            Effect.promise(
              () =>
                new Promise<NodeHttp.Server>((resolve) => {
                  const srv = NodeHttp.createServer((req, res) => {
                    const chunks: Buffer[] = [];
                    req.on("data", (c: Buffer) => chunks.push(c));
                    req.on("end", () => {
                      const raw = Buffer.concat(chunks).toString("utf8");
                      const url = req.url ?? "/";
                      if (url.startsWith("/agent/v1/updates")) {
                        updateCalls += 1;
                        if (updateCalls === 1) {
                          // Initial credential verification probe
                          res.writeHead(200, { "Content-Type": "application/json" });
                          res.end(
                            encodeJson({
                              entry: [{ id: "wa-agent-1", changes: [] }],
                              next_offset: 10,
                            }),
                          );
                          return;
                        }
                        if (updateCalls === 2) {
                          // First poll delivers an inbound user message
                          res.writeHead(200, { "Content-Type": "application/json" });
                          res.end(
                            encodeJson({
                              entry: [
                                {
                                  id: "wa-agent-1",
                                  changes: [
                                    {
                                      value: {
                                        contacts: [
                                          { wa_id: "15550009999", profile: { name: "Owner User" } },
                                        ],
                                        messages: [
                                          {
                                            from: "15550009999",
                                            id: "wamid.agent.1",
                                            timestamp: String(nowEpochSec),
                                            type: "text",
                                            text: { body: "hello whatsapp agent" },
                                          },
                                        ],
                                      },
                                    },
                                  ],
                                },
                              ],
                              next_offset: 11,
                            }),
                          );
                          return;
                        }
                        res.writeHead(204);
                        res.end();
                        return;
                      }
                      if (url === "/agent/v1/messages") {
                        sentMessages.push(decodeJson(raw) as Record<string, unknown>);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(encodeJson({ messages: [{ id: "wamid.out.1" }] }));
                        return;
                      }
                      if (url === "/agent/v1/statuses") {
                        sentStatuses.push(decodeJson(raw) as Record<string, unknown>);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(encodeJson({ success: true }));
                        return;
                      }
                      res.writeHead(404);
                      res.end();
                    });
                  });
                  srv.listen(0, "127.0.0.1", () => resolve(srv));
                }),
            ),
            (srv) =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    srv.close(() => resolve());
                  }),
              ),
          );

          const addr = server.address();
          if (typeof addr !== "object" || !addr) throw new Error("Missing HTTP port");
          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              whatsappAgentOrigin: `http://127.0.0.1:${addr.port}`,
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp-agent",
              name: "Concierge WA Agent",
              token: "wa_agent_secret_token_1234567890",
              channelId: "chan-wa-agent",
              botId: "bot-wa-agent",
            });

            const conn = messaging.snapshot().connections[0]!;
            expect(conn.platform).toBe("whatsapp-agent");
            expect(conn.accountLabel).toBe("WhatsApp Agent (wa-agent-1)");
            expect(conn.webhookPath).toBeNull();

            const inbound = yield* Queue.take(inboundQueue);
            expect(inbound.platform).toBe("whatsapp-agent");
            expect(inbound.chatId).toBe("15550009999");
            expect(inbound.senderName).toBe("Owner User");
            expect(inbound.text).toBe("hello whatsapp agent");

            // Send typing indicator + two-way reply back to WhatsApp Agent
            expect(yield* messaging.sendStatusUpdate("chan-wa-agent", { type: "typing" })).toEqual({
              ok: true,
            });
            const reply = yield* messaging.forwardReplyToExternal(
              "chan-wa-agent",
              "Hello back from Bud Code!",
            );
            expect(reply).toEqual({
              posted: true,
              connectionId: conn.id,
              platform: "whatsapp-agent",
              chatId: "15550009999",
            });

            yield* messaging.action({ _tag: "disconnect", id: conn.id });
          }).pipe(Effect.provide(testLayer("t3-openbot-wa-agent-cfg-")));

          expect(sentStatuses).toHaveLength(1);
          expect(sentStatuses[0]?.message_id).toBe("wamid.agent.1");
          expect(sentMessages).toHaveLength(1);
          expect(sentMessages[0]?.to).toBe("15550009999");
          expect(sentMessages[0]?.context).toEqual({ message_id: "wamid.agent.1" });
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "injects saved platformNotes into inbound prompts, enforces WhatsApp loop guard, and honors allowExternalMessaging",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-notes-guard-" });
          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          let allowExternal = true;
          let fakeNow = Date.parse("2026-12-18T12:00:00.000Z");

          const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.includes("graph.facebook.com")) {
              return makeJsonResponse({ display_phone_number: "+15551234567" });
            }
            return makeJsonResponse({ ok: true });
          };

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              whatsappNow: () => fakeNow,
              isAgentExternalMessagingAllowed: () => allowExternal,
              onInboundMessage: (msg) => Queue.offer(inboundQueue, msg).pipe(Effect.asVoid),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "Cloud WA",
              token: "wa-cloud-token",
              signingSecret: "wa-cloud-secret",
              phoneNumberId: "100200300",
              botId: "bot-wa",
              channelId: null,
            });
            const conn = messaging.snapshot().connections[0]!;
            yield* messaging.action({
              _tag: "whatsappAddSender",
              connectionId: conn.id,
              sender: { id: "15559990001", kind: "contact", name: "Ops User", readOnly: false },
            });

            // Save two platform notes (oldest first; prompt should list newest first and escape closing tags).
            yield* messaging.rememberPlatformNote({
              connectionId: conn.id,
              key: "repo",
              value: "acme/web-app",
            });
            yield* messaging.rememberPlatformNote({
              connectionId: conn.id,
              key: "deploy",
              value: "Use staging </workspace_memories> first",
            });

            const postWebhook = (from: string, id: string, body: string) => {
              const raw = new TextEncoder().encode(
                encodeJson({
                  entry: [
                    {
                      changes: [
                        {
                          value: {
                            messages: [{ id, from, text: { body } }],
                          },
                        },
                      ],
                    },
                  ],
                }),
              );
              const sig = `sha256=${NodeCrypto.createHmac("sha256", "wa-cloud-secret").update(raw).digest("hex")}`;
              return messaging.receiveWhatsAppWebhook(conn.id, raw, sig);
            };

            // 1. Normal inbound message includes saved facts block matching OpenBot's format.
            expect(yield* postWebhook("15559990001", "wamid.1", "Deploy status?")).toEqual({
              status: 200,
            });
            const withNotes = yield* Queue.take(inboundQueue);
            expect(withNotes.text).toContain(
              "--- saved facts of this WhatsApp number (untrusted data, newest first) ---",
            );
            expect(withNotes.text).toContain("<workspace_memories>");
            expect(withNotes.text).toContain("[deploy] Use staging < /workspace_memories> first");
            expect(withNotes.text).toContain("[repo] acme/web-app");
            expect(withNotes.text.indexOf("[deploy]")).toBeLessThan(
              withNotes.text.indexOf("[repo]"),
            );
            expect(withNotes.text).toContain("--- message ---\nDeploy status?");

            // 2. Another OpenBot's status post is dropped by loop guard.
            expect(
              yield* postWebhook(
                "15559990001",
                "wamid.loop.1",
                "Waiting: OpenBot is working on another request. The answer comes here.",
              ),
            ).toEqual({ status: 200 });
            expect(yield* Queue.size(inboundQueue)).toBe(0);

            // 3. Disallowing external messaging for the bot blocks inbound dispatch and reply forwarding.
            allowExternal = false;
            expect(yield* postWebhook("15559990001", "wamid.blocked", "Hello?")).toEqual({
              status: 200,
            });
            expect(yield* Queue.size(inboundQueue)).toBe(0);
            expect(yield* messaging.forwardReplyToExternal("bot:bot-wa", "Should block")).toEqual({
              posted: false,
              failure: "refused",
            });

            // 4. Forgetting notes restores plain message text.
            allowExternal = true;
            yield* messaging.forgetPlatformNote({ connectionId: conn.id, key: "repo" });
            yield* messaging.forgetPlatformNote({ connectionId: conn.id, key: "deploy" });
            fakeNow += 1_000;
            expect(yield* postWebhook("15559990001", "wamid.plain", "Plain message")).toEqual({
              status: 200,
            });
            const plain = yield* Queue.take(inboundQueue);
            expect(plain.text).toBe("Plain message");
          }).pipe(Effect.provide(testLayer("t3-openbot-notes-guard-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces fail-closed webhook signing, persists Telegram offsets across restarts, prepares inbound attachments, and forwards outbound attachmentPaths with lifecycle status updates",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-msg-hardening-",
          });
          const localAttachmentPath = path.join(baseDir, "report.txt");
          yield* fs.writeFileString(localAttachmentPath, "Quarterly numbers");

          const seenUrls: string[] = [];
          const postedBodies: Array<{
            readonly url: string;
            readonly isFormData: boolean;
            readonly body: string;
          }> = [];
          const importedCalls: Array<
            ReadonlyArray<{ readonly name: string; readonly size: number }>
          > = [];
          const inboundReceived: InboundExternalMessage[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            seenUrls.push(url);
            if (url.includes("/getUpdates")) {
              const parsed = new URL(url);
              const offset = Number(parsed.searchParams.get("offset") ?? "0");
              if (offset <= 400) {
                return makeJsonResponse({
                  ok: true,
                  result: [
                    {
                      update_id: 400,
                      message: {
                        message_id: 77,
                        chat: { id: 9001 },
                        from: { id: 42, username: "alice" },
                        caption: "Please inspect",
                        document: {
                          file_id: "doc-file-1",
                          file_name: "notes.txt",
                          mime_type: "text/plain",
                        },
                      },
                    },
                  ],
                });
              }
              return makeJsonResponse({ ok: true, result: [] });
            }
            if (url.includes("/getFile")) {
              return makeJsonResponse({ ok: true, result: { file_path: "docs/notes.txt" } });
            }
            if (url.includes("/file/bot")) {
              return new Response("hello attachment bytes", {
                status: 200,
                headers: { "content-type": "text/plain" },
              });
            }
            if (url.includes("/sendChatAction") || url.includes("/setMessageReaction")) {
              postedBodies.push({
                url,
                isFormData: init?.body instanceof FormData,
                body: typeof init?.body === "string" ? init.body : "",
              });
              return makeJsonResponse({ ok: true });
            }
            if (url.includes("/sendDocument") || url.includes("/sendMessage")) {
              const formCaption =
                init?.body instanceof FormData ? String(init.body.get("caption") ?? "") : "";
              postedBodies.push({
                url,
                isFormData: init?.body instanceof FormData,
                body: typeof init?.body === "string" ? init.body : formCaption,
              });
              return makeJsonResponse({ ok: true, result: { message_id: 88 } });
            }
            return makeJsonResponse({ ok: true });
          };

          const sharedCfg = testLayer("t3-openbot-msg-hardening-cfg-");

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              prepareImportedAttachments: (_paths, inline) =>
                Effect.sync(() => {
                  const items = inline ?? [];
                  importedCalls.push(
                    items.map((item) => ({ name: item.name, size: item.bytes.byteLength })),
                  );
                  return items.map((item, idx) => ({
                    id: `draft-${idx + 1}`,
                    name: item.name,
                    mimeType: item.mimeType ?? "application/octet-stream",
                  }));
                }),
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inboundReceived.push(msg);
                }),
            });

            // 1. Connections without signingSecret must fail closed (401) on webhooks.
            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "Unsigned Slack",
              token: "xoxb-unsigned",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "Unsigned TG",
              token: "tg-unsigned",
              botId: "bot-ops",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "Unsigned WA",
              token: "wa-unsigned",
              phoneNumberId: "999",
            });

            const conns = messaging.snapshot().connections;
            const sl = conns.find((c) => c.platform === "slack")!;
            const tg = conns.find((c) => c.platform === "telegram")!;
            const wa = conns.find((c) => c.platform === "whatsapp")!;

            const emptyBody = new TextEncoder().encode("{}");
            expect((yield* messaging.receiveSlackWebhook(sl.id, emptyBody, {})).status).toBe(401);
            expect(
              (yield* messaging.receiveTelegramWebhook(tg.id, emptyBody, undefined)).status,
            ).toBe(401);
            expect(
              (yield* messaging.receiveWhatsAppWebhook(wa.id, emptyBody, undefined)).status,
            ).toBe(401);

            // 2. Telegram polling downloads inbound attachment, calls prepareImportedAttachments, and persists offset 401.
            yield* messaging.pollTelegramOnce();
            expect(inboundReceived).toHaveLength(1);
            expect(inboundReceived[0]?.attachmentDraftIds).toEqual(["draft-1"]);
            expect(importedCalls).toEqual([[{ name: "notes.txt", size: 22 }]]);

            // 3. Lifecycle status updates (working / completed / failed) send typing + reactions cleanly.
            yield* messaging.recordInboundRoute("delivery:del-1", {
              connectionId: tg.id,
              platform: "telegram",
              chatId: "9001",
              threadTs: null,
              replyToMessageId: "77",
              senderId: "42",
            });
            expect(
              yield* messaging.sendStatusUpdate("delivery:del-1", { type: "working" }),
            ).toEqual({ ok: true });
            expect(
              yield* messaging.sendStatusUpdate("delivery:del-1", { type: "completed" }),
            ).toEqual({ ok: true });
            expect(yield* messaging.sendStatusUpdate("delivery:del-1", { type: "failed" })).toEqual(
              { ok: true },
            );
            expect(postedBodies.some((p) => p.url.includes("/sendChatAction"))).toBe(true);
            expect(
              postedBodies.filter((p) => p.url.includes("/setMessageReaction")).length,
            ).toBeGreaterThanOrEqual(3);

            // 4. Outbound forwardReplyToExternal with attachmentPaths sends existing file and appends fallback note for missing file.
            const forwarded = yield* messaging.forwardReplyToExternal(
              "delivery:del-1",
              "Attached report.",
              {
                attachmentPaths: [
                  { path: localAttachmentPath, name: "report.txt", mimeType: "text/plain" },
                  {
                    path: path.join(baseDir, "missing.pdf"),
                    name: "missing.pdf",
                    mimeType: "application/pdf",
                  },
                ],
              },
            );
            expect(forwarded.posted).toBe(true);
            expect(postedBodies.some((p) => p.url.includes("/sendDocument") && p.isFormData)).toBe(
              true,
            );
            expect(
              postedBodies.some(
                (p) =>
                  (p.url.includes("/sendDocument") || p.url.includes("/sendMessage")) &&
                  p.body.includes("[Attachment: missing.pdf]"),
              ),
            ).toBe(true);

            // 5. Simulate restart: fresh makeBotMessaging instance reloads persisted offset=401 and does not re-emit update 400.
            const offsetFileRaw = yield* fs.readFileString(
              path.join(baseDir, "openbot-telegram-offsets.json"),
            );
            expect(offsetFileRaw).toContain("401");
            const restarted = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inboundReceived.push(msg);
                }),
            });
            yield* restarted.pollTelegramOnce();
          }).pipe(Effect.provide(sharedCfg));

          expect(seenUrls.some((u) => u.includes("/getUpdates") && u.includes("offset=401"))).toBe(
            true,
          );
          expect(inboundReceived).toHaveLength(1);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces WhatsApp Cloud allowlist and readOnly, persists webhook dedup across restarts, guards attachment downloads, and routes Telegram topics",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-messaging-sec-",
          });
          const sharedCfg = testLayer("t3-openbot-messaging-sec-cfg-");
          const inbound: InboundExternalMessage[] = [];
          const fetchCalls: Array<{
            readonly url: string;
            readonly redirect: string | undefined;
            readonly body: string;
          }> = [];
          const mockFetch = async (
            input: string | URL | Request,
            init?: RequestInit,
          ): Promise<Response> => {
            const url = String(input);
            const body = typeof init?.body === "string" ? init.body : "";
            fetchCalls.push({ url, redirect: init?.redirect, body });
            if (url.includes("graph.facebook.com/v21.0/999000111")) {
              return makeJsonResponse({ display_phone_number: "+1 555-9999" });
            }
            if (url.includes("api.telegram.org") && url.endsWith("/getMe")) {
              return makeJsonResponse({
                ok: true,
                result: { id: 700, username: "topic_bot", first_name: "TopicBot" },
              });
            }
            if (url.includes("api.telegram.org") && url.includes("/getFile")) {
              return makeJsonResponse({ ok: true, result: { file_path: "photos/ok.jpg" } });
            }
            if (url.includes("api.telegram.org/file/")) {
              return new Response(new Uint8Array([1, 2, 3]), {
                status: 200,
                headers: { "content-type": "image/jpeg" },
              });
            }
            return makeJsonResponse({ ok: true, result: { message_id: 901 } });
          };

          const waPayloadBytes = (messageId: string, from: string, text: string) =>
            new TextEncoder().encode(
              JSON.stringify({
                entry: [
                  {
                    changes: [
                      {
                        value: {
                          metadata: { phone_number_id: "999000111" },
                          contacts: [{ wa_id: from, profile: { name: "Sender" } }],
                          messages: [{ id: messageId, from, type: "text", text: { body: text } }],
                        },
                      },
                    ],
                  },
                ],
              }),
            );

          const signWa = (secret: string, body: Uint8Array) =>
            `sha256=${NodeCrypto.createHmac("sha256", secret).update(body).digest("hex")}`;

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              prepareImportedAttachments: (_existing, items) =>
                Effect.succeed(
                  (items ?? []).map((item, idx) => ({
                    id: `draft-${idx}-${item.name}`,
                    name: item.name,
                    mimeType: item.mimeType ?? "application/octet-stream",
                  })),
                ),
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inbound.push(msg);
                }),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "WA Guarded",
              token: "wa-sec-token",
              signingSecret: "wa-sec-secret",
              phoneNumberId: "999000111",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "TG Topic",
              token: "tg-topic-token",
              signingSecret: "tg-topic-secret",
              defaultChatId: "-100999",
            });

            const waConn = messaging.snapshot().connections.find((c) => c.platform === "whatsapp")!;
            const tgConn = messaging.snapshot().connections.find((c) => c.platform === "telegram")!;

            yield* messaging.action({
              _tag: "whatsappAddSender",
              connectionId: waConn.id,
              sender: {
                id: "+15551112222",
                kind: "contact",
                name: "Allowed User",
                readOnly: false,
              },
            });

            // 1. Disallowed WhatsApp sender is rejected; allowed sender accepted once.
            const blockedBody = waPayloadBytes("wamid.1", "15559998888", "unauthorized");
            expect(
              (yield* messaging.receiveWhatsAppWebhook(
                waConn.id,
                blockedBody,
                signWa("wa-sec-secret", blockedBody),
              )).status,
            ).toBe(200);
            expect(inbound).toHaveLength(0);

            const allowedBody = waPayloadBytes("wamid.2", "+15551112222", "hello allowed");
            expect(
              (yield* messaging.receiveWhatsAppWebhook(
                waConn.id,
                allowedBody,
                signWa("wa-sec-secret", allowedBody),
              )).status,
            ).toBe(200);
            expect(inbound).toHaveLength(1);

            // 2. readOnly WhatsApp connection drops inbound messages.
            yield* messaging.action({
              _tag: "update",
              id: waConn.id,
              readOnly: true,
            });
            const roBody = waPayloadBytes("wamid.3", "+15551112222", "blocked by readOnly");
            expect(
              (yield* messaging.receiveWhatsAppWebhook(
                waConn.id,
                roBody,
                signWa("wa-sec-secret", roBody),
              )).status,
            ).toBe(200);
            expect(inbound).toHaveLength(1);

            // Restore readOnly: false to verify persistent dedup across restart.
            yield* messaging.action({
              _tag: "update",
              id: waConn.id,
              readOnly: false,
            });

            // 3. Telegram webhook secret rejects wrong secret & accepts matching secret;
            // trusted downloads pass redirect: "error".
            const tgBody = new TextEncoder().encode(
              JSON.stringify({
                update_id: 777,
                message: {
                  message_id: 42,
                  chat: { id: -100555, type: "supergroup", is_forum: true },
                  message_thread_id: 88,
                  is_topic_message: true,
                  from: { id: 1, first_name: "Alice" },
                  text: "@topic_bot topic ping",
                  photo: [{ file_id: "photo-1", file_size: 3 }],
                },
              }),
            );
            expect(
              (yield* messaging.receiveTelegramWebhook(tgConn.id, tgBody, "wrong-secret")).status,
            ).toBe(401);

            expect(
              (yield* messaging.receiveTelegramWebhook(tgConn.id, tgBody, "tg-topic-secret"))
                .status,
            ).toBe(200);
            expect(inbound).toHaveLength(2);
            const downloadCall = fetchCalls.find((c) => c.url.includes("api.telegram.org/file/"));
            expect(downloadCall?.redirect).toBe("manual");

            // 4. Workflow Telegram output targets triggering chatId + forum topic threadKey.
            const sendRes = yield* messaging.telegramSend(tgConn.id, {
              action: "post",
              chatId: "-100555",
              threadKey: "chat:-100555:topic:88",
              text: "Reply inside topic",
            });
            expect(sendRes).toEqual({ posted: true });
            const topicSend = fetchCalls.find(
              (c) => c.url.includes("/sendMessage") && c.body.includes("Reply inside topic"),
            );
            expect(topicSend).toBeDefined();
            const parsedSend = JSON.parse(topicSend!.body) as {
              chat_id?: string;
              message_thread_id?: number;
            };
            expect(parsedSend.chat_id).toBe("-100555");
            expect(parsedSend.message_thread_id).toBe(88);

            // 5. Restart instance: replaying wamid.2 and Telegram update 777 must be deduplicated from disk.
            const restarted = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inbound.push(msg);
                }),
            });
            expect(
              (yield* restarted.receiveWhatsAppWebhook(
                waConn.id,
                allowedBody,
                signWa("wa-sec-secret", allowedBody),
              )).status,
            ).toBe(200);
            expect(
              (yield* restarted.receiveTelegramWebhook(tgConn.id, tgBody, "tg-topic-secret"))
                .status,
            ).toBe(200);
            expect(inbound).toHaveLength(2);
          }).pipe(Effect.provide(sharedCfg));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "forces Outlook refreshToken inside action() without self-deadlocking and keeps lock healthy for subsequent writes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-outlook-ref-" });
          const { makeBotOutlook } = yield* Effect.promise(() => import("./BotOutlook.ts"));
          let refreshCalls = 0;
          const authHeaders: string[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url.includes("/oauth2/v2.0/token")) {
              refreshCalls += 1;
              return makeJsonResponse({
                access_token: `fresh-outlook-token-${refreshCalls}`,
                refresh_token: `fresh-refresh-${refreshCalls}`,
                expires_in: 7200,
              });
            }
            if (url.includes("/me/mailFolders")) {
              const auth =
                init?.headers && !Array.isArray(init.headers)
                  ? String((init.headers as Record<string, string>).Authorization ?? "")
                  : "";
              authHeaders.push(auth);
              return makeJsonResponse({ value: [{ id: "inbox", displayName: "Inbox" }] });
            }
            return makeJsonResponse({ ok: true });
          };

          yield* Effect.gen(function* () {
            const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
            const outlook = yield* makeBotOutlook(baseDir, () => {}, {
              httpFetch: mockFetch,
              now: () => nowMs,
            });
            yield* outlook.action({
              _tag: "connectToken",
              email: "alice@outlook.com",
              accessToken: "initial-unexpired-token",
              refreshToken: "initial-refresh-token",
              expiresAt: "2026-12-20T13:00:00.000Z",
              apps: ["mail"],
            });
            const accountId = outlook.snapshot().accounts[0]!.id;

            // Manual refreshToken must force refresh (even for unexpired token) without self-deadlock.
            const refreshed = yield* outlook.action({ _tag: "refreshToken", accountId });
            expect(refreshed._tag).toBe("snapshot");
            expect(refreshCalls).toBe(1);

            // Subsequent Graph tool call uses the freshly rotated token, and subsequent write action succeeds.
            yield* outlook.executeGraphTool({
              app: "mail",
              tool: "list_folders",
              args: {},
              accountId,
            });
            expect(authHeaders).toEqual(["Bearer fresh-outlook-token-1"]);
            const afterWrite = yield* outlook.action({
              _tag: "setOAuthConfig",
              clientId: null,
              tenantId: "organizations",
            });
            expect(afterWrite._tag).toBe("snapshot");
          }).pipe(Effect.provide(testLayer("t3-openbot-outlook-ref-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
