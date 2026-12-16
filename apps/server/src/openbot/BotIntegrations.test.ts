// oxlint-disable effecttsgo/node-builtin-import -- Test computes HMAC-SHA256 webhook signatures with node:crypto.
import * as NodeCrypto from "node:crypto";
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
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { makeBotGitHub } from "./BotGitHub.ts";
import { type InboundExternalMessage, makeBotMessaging } from "./BotMessaging.ts";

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
                      chat: { id: -10099, title: "Local Poll Group" },
                      from: { id: 601, username: "bob" },
                      text: "polled update",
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
              return makeJsonResponse({ ok: true, team: "Acme", user: "t3bot" });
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
                  text: "<@BOT> deploy now",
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
                  chat: { id: -10042, title: "Ops Group" },
                  from: { id: 501, username: "alice" },
                  text: "check status",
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

            const waBody = new TextEncoder().encode(
              encodeJson({
                entry: [
                  {
                    changes: [
                      {
                        value: {
                          messages: [{ from: "+15550199", text: { body: "need help" } }],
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
          expect(slackMentions[0]?.text).toBe("<@BOT> deploy now");
          expect(telegramMentions).toHaveLength(2);
          expect(telegramMentions[0]?.authorName).toBe("alice");
          expect(telegramMentions[1]?.text).toBe("polled update");
          expect(inboundMessages.map((m) => `${m.platform}:${m.text}`)).toEqual([
            "slack:<@BOT> deploy now",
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
            expect(mention.text).toBe("<@bot-999> review this diagram");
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
              return makeJsonResponse({ ok: true, team: "Acme", user: "t3bot" });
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
              defaultChatId: "C100",
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "WA Att",
              token: "wa-att",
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
                  chat: { id: -100, title: "Media Group" },
                  from: { id: 8, username: "dana" },
                  caption: "photo caption",
                  photo: [
                    { file_id: "small-id", file_unique_id: "s1", file_size: 100 },
                    { file_id: "large-id", file_unique_id: "l1", file_size: 2048 },
                  ],
                },
              }),
            );
            expect(
              (yield* messaging.receiveTelegramWebhook(tg.id, tgPhotoBody, undefined)).status,
            ).toBe(200);

            // Inbound WhatsApp image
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
            expect(
              (yield* messaging.receiveWhatsAppWebhook(wa.id, waImgBody, undefined)).status,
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

          // Verify inbound attachments
          expect(inboundMessages).toHaveLength(2);
          expect(inboundMessages[0]?.platform).toBe("telegram");
          expect(inboundMessages[0]?.attachments).toEqual([
            {
              name: "photo-l1.jpg",
              mimeType: "image/jpeg",
              url: "https://api.telegram.org/file/bottg-att/photos/file_42.jpg",
              sizeBytes: 2048,
            },
          ]);
          expect(inboundMessages[0]?.text).toContain("photo caption");
          expect(inboundMessages[0]?.text).toContain("photos/file_42.jpg");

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

          let fakeNow = 1_750_000_000_000;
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

            const groupJid = "120363012345678901@g.us";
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

            // Drain 👀 reaction, "Working on it…", and ✅ completion reaction deterministically
            const firstThree = [
              yield* Queue.take(sentQueue),
              yield* Queue.take(sentQueue),
              yield* Queue.take(sentQueue),
            ];
            const reactions = firstThree
              .map((entry) =>
                typeof entry.content === "object" &&
                entry.content !== null &&
                "react" in entry.content
                  ? (entry.content as { react: { text: string } }).react.text
                  : null,
              )
              .filter((r): r is string => r !== null);
            const texts = firstThree
              .map((entry) =>
                typeof entry.content === "object" &&
                entry.content !== null &&
                "text" in entry.content
                  ? (entry.content as { text: string }).text
                  : null,
              )
              .filter((t): t is string => t !== null);
            expect(reactions).toEqual(["👀", "✅"]);
            expect(texts).toEqual(["Working on it…"]);

            yield* messaging.action({
              _tag: "update",
              id: initial.id,
              everyMessage: true,
              statusReactions: false,
              workingMessage: false,
            });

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
              image?: Buffer;
              caption?: string;
            };
            expect(Buffer.isBuffer(attSent?.image)).toBe(true);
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
});
