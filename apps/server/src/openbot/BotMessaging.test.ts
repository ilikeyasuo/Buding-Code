// oxlint-disable effecttsgo/node-builtin-import -- Tests verify HMAC signatures with node:crypto and mock WhatsApp Agent HTTP API with node:http.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { describe, expect, it } from "@effect/vitest";
import {
  MESSAGE_ACK,
  type WAMessage,
  type WhatsAppAck,
  type WhatsAppSocket,
  type WhatsAppSocketFactory,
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
import {
  type ExternalInteractiveAction,
  type InboundExternalMessage,
  makeBotMessaging,
  normalizeDiscordEmbeds,
  redactPostText,
  slackMrkdwn,
  telegramHtml,
} from "./BotMessaging.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const makeJsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(encodeJson(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

const testLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

describe("BotMessaging upstream OpenBot parity", () => {
  it("renders Slack mrkdwn, Telegram HTML, Discord embeds, and redacts secrets", () => {
    expect(
      slackMrkdwn("# Heading\n- **bold** *italic* ~~strike~~ [Docs](https://example.com)\n`code`"),
    ).toBe("*Heading*\n• *bold* _italic_ ~strike~ <https://example.com|Docs>\n`code`");
    expect(slackMrkdwn("Ping <@U12345>", true)).toBe("Ping <@U12345>");

    expect(
      telegramHtml(
        "# Title\n> quote\n- **bold** *italic* [Link](https://example.com)\n```ts\nconst a = 1 < 2;\n```",
      ),
    ).toBe(
      '<b>Title</b>\n<blockquote>quote</blockquote>\n• <b>bold</b> <i>italic</i> <a href="https://example.com">Link</a>\n<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>',
    );

    const redacted = redactPostText(
      "Authorization: Bearer supersecret123456 key=sk-ant-api03-abcdefghijkl url=https://user:pass123@example.com hook=https://hooks.slack.com/services/T0/B0/XYZ",
    );
    expect(redacted).not.toContain("supersecret123456");
    expect(redacted).not.toContain("sk-ant-api03-abcdefghijkl");
    expect(redacted).not.toContain("pass123");
    expect(redacted).not.toContain("T0/B0/XYZ");

    const embeds = normalizeDiscordEmbeds(
      Array.from({ length: 12 }, (_, idx) => ({
        title: `Card ${idx} sk-ant-secretvalue123456`,
        description: "x".repeat(700),
      })),
    );
    expect(embeds.length).toBeLessThanOrEqual(10);
    expect(embeds[0]?.title).not.toContain("sk-ant-secretvalue123456");
    const totalChars = embeds.reduce(
      (sum, e) => sum + (e.title?.length ?? 0) + (e.description?.length ?? 0),
      0,
    );
    expect(totalChars).toBeLessThanOrEqual(6_000);
  });

  it.effect(
    "enforces Slack inbound filtering, display name resolution, mrkdwn/unfurl/DM open, block_actions, 429 retry, and history fetch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-slack-" });

          const requests: Array<{ url: string; body: string | null }> = [];
          let postAttempts = 0;
          const rateLimitWaits: number[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const body = typeof init?.body === "string" ? init.body : null;
            requests.push({ url, body });

            if (url === "https://slack.com/api/auth.test") {
              return makeJsonResponse({
                ok: true,
                team: "Acme",
                team_id: "T1",
                user: "openbot",
                user_id: "UBOT1",
                bot_id: "BBOT1",
              });
            }
            if (url.startsWith("https://slack.com/api/users.info?user=U100")) {
              return makeJsonResponse({
                ok: true,
                user: { profile: { display_name: "Alice Smith" } },
              });
            }
            if (url.startsWith("https://slack.com/api/users.info?user=U200")) {
              return makeJsonResponse({
                ok: true,
                user: { real_name: "Bob Jones" },
              });
            }
            if (url === "https://slack.com/api/conversations.open") {
              return makeJsonResponse({ ok: true, channel: { id: "D_OPENED_1" } });
            }
            if (url === "https://slack.com/api/chat.postMessage") {
              postAttempts += 1;
              if (postAttempts === 1) {
                return makeJsonResponse({ ok: false, error: "ratelimited" }, 429, {
                  "Retry-After": "2",
                });
              }
              return makeJsonResponse({ ok: true, ts: "1700000999.000100" });
            }
            if (url === "https://slack.com/api/files.getUploadURLExternal") {
              return makeJsonResponse({
                ok: true,
                upload_url: "https://files.slack.com/upload/v1/file1",
                file_id: "F1",
              });
            }
            if (url === "https://files.slack.com/upload/v1/file1") {
              return new Response("ok", { status: 200 });
            }
            if (url.startsWith("https://slack.com/api/conversations.replies")) {
              return makeJsonResponse({
                ok: true,
                messages: [
                  { ts: "1700000001.000100", user: "U100", text: "<@UBOT1> check <#C99|ops>" },
                  { ts: "1700000002.000100", user: "UBOT1", text: "On it" },
                ],
              });
            }
            return makeJsonResponse({ ok: true });
          };

          const inbound: InboundExternalMessage[] = [];
          const actions: ExternalInteractiveAction[] = [];

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              rateLimitDelayMs: (ms) =>
                Effect.sync(() => {
                  rateLimitWaits.push(ms);
                }),
              onInboundMessage: (m) =>
                Effect.sync(() => {
                  inbound.push(m);
                }),
              onInteractiveAction: (a) =>
                Effect.sync(() => {
                  actions.push(a);
                }),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "Slack Parity",
              token: "xoxb-parity",
              signingSecret: "slack-sec",
              channelId: "chan-sl",
            });
            const conn = messaging.snapshot().connections[0]!;
            const ts = String(Math.floor((yield* Clock.currentTimeMillis) / 1000));
            const sendSigned = (raw: string, contentType = "application/json") => {
              const bytes = new TextEncoder().encode(raw);
              const sig = `v0=${NodeCrypto.createHmac("sha256", "slack-sec")
                .update(`v0:${ts}:${raw}`)
                .digest("hex")}`;
              return messaging.receiveSlackWebhook(conn.id, bytes, {
                "content-type": contentType,
                "x-slack-request-timestamp": ts,
                "x-slack-signature": sig,
              });
            };

            // 1. Unmentioned top-level channel chatter and non-file_share subtypes are ignored
            yield* sendSigned(
              encodeJson({
                event_id: "ev-chatter",
                event: {
                  type: "message",
                  channel: "C10",
                  user: "U100",
                  text: "random channel chatter",
                  ts: "1700000000.000100",
                },
              }),
            );
            yield* sendSigned(
              encodeJson({
                event_id: "ev-changed",
                event: {
                  type: "message",
                  subtype: "message_changed",
                  channel: "D10",
                  channel_type: "im",
                  user: "U100",
                  text: "edited",
                  ts: "1700000000.000200",
                },
              }),
            );
            expect(inbound).toHaveLength(0);

            // 2. Explicit app_mention strips <@UBOT1>, parses <#C|name> & <url|label>, resolves users.info
            yield* sendSigned(
              encodeJson({
                event_id: "ev-mention",
                event: {
                  type: "app_mention",
                  channel: "C10",
                  user: "U100",
                  text: "<@UBOT1> ask <@U200> about <#C99|ops> <https://example.com|Runbook>",
                  ts: "1700000010.000100",
                },
              }),
            );
            expect(inbound).toHaveLength(1);
            expect(inbound[0]?.senderName).toBe("Alice Smith");
            expect(inbound[0]?.text).toBe(
              "ask @Bob Jones about #ops Runbook (https://example.com)",
            );
            expect(messaging.isBoundThread(conn.id, "C10", "1700000010.000100")).toBe(true);

            // 3. Bound thread follow-up triggers, unless it starts with @someoneElse
            yield* sendSigned(
              encodeJson({
                event_id: "ev-other-lead",
                event: {
                  type: "message",
                  channel: "C10",
                  user: "U100",
                  text: "<@U200> can you check this instead?",
                  ts: "1700000011.000100",
                  thread_ts: "1700000010.000100",
                },
              }),
            );
            expect(inbound).toHaveLength(1);

            yield* sendSigned(
              encodeJson({
                event_id: "ev-thread-followup",
                event: {
                  type: "message",
                  channel: "C10",
                  user: "U100",
                  text: "also check metrics",
                  ts: "1700000012.000100",
                  thread_ts: "1700000010.000100",
                },
              }),
            );
            expect(inbound).toHaveLength(2);
            expect(inbound[1]?.text).toBe("also check metrics");

            // 4. Outbound to U-target calls conversations.open, retries 429 Retry-After, renders mrkdwn, unfurl=false
            const dmRes = yield* messaging.post(
              conn.id,
              "U100",
              "**Done** [link](https://example.com)",
            );
            expect(dmRes).toEqual({ posted: true });
            expect(rateLimitWaits).toEqual([2_000]);
            expect(requests.some((r) => r.url === "https://slack.com/api/conversations.open")).toBe(
              true,
            );
            const postReq = requests.findLast(
              (r) => r.url === "https://slack.com/api/chat.postMessage",
            );
            const parsedPost = decodeJson(postReq!.body!) as Record<string, unknown>;
            expect(parsedPost.channel).toBe("D_OPENED_1");
            expect(parsedPost.text).toBe("*Done* <https://example.com|link>");
            expect(parsedPost.unfurl_links).toBe(false);
            expect(parsedPost.unfurl_media).toBe(false);

            // 5. Attachment upload preserves thread_ts
            yield* messaging.forwardReplyToExternal("chan-sl", "Uploading log", {
              attachments: [
                {
                  name: "app.log",
                  mimeType: "text/plain",
                  dataBase64: Buffer.from("log data").toString("base64"),
                },
              ],
            });
            const completeReq = requests.find(
              (r) => r.url === "https://slack.com/api/files.completeUploadExternal",
            );
            expect(completeReq?.body).toContain('"thread_ts":"1700000010.000100"');

            // 6. Status message with Block Kit buttons, chat.update, chat.postEphemeral, reaction lifecycle
            const postedStatus = yield* messaging.postStatusMessage("chan-sl", {
              text: "Approve deployment?",
              buttons: [
                { action: "accept", label: "Approve", token: "tok-1", style: "primary" },
                { action: "decline", label: "Deny", token: "tok-1", style: "danger" },
              ],
            });
            expect(postedStatus).toEqual({ ok: true, messageId: "1700000999.000100" });
            expect(
              yield* messaging.editStatusMessage("chan-sl", "1700000999.000100", {
                text: "Approved!",
              }),
            ).toEqual({ ok: true, messageId: "1700000999.000100" });
            expect(
              yield* messaging.postPrivateReply("chan-sl", "U100", "Only you can see this"),
            ).toEqual({ ok: true });
            expect(yield* messaging.sendStatusUpdate("chan-sl", { type: "working" })).toEqual({
              ok: true,
            });
            expect(yield* messaging.sendStatusUpdate("chan-sl", { type: "completed" })).toEqual({
              ok: true,
            });
            expect(requests.some((r) => r.url === "https://slack.com/api/reactions.remove")).toBe(
              true,
            );
            expect(requests.some((r) => r.url === "https://slack.com/api/chat.update")).toBe(true);
            expect(requests.some((r) => r.url === "https://slack.com/api/chat.postEphemeral")).toBe(
              true,
            );

            // 7. Form-encoded Slack block_actions interactivity payload
            const blockPayload = new URLSearchParams({
              payload: encodeJson({
                type: "block_actions",
                team: { id: "T1" },
                user: { id: "U100" },
                channel: { id: "C10" },
                message: { ts: "1700000999.000100", thread_ts: "1700000010.000100" },
                actions: [{ action_id: "openbot_accept", value: "tok-1" }],
              }),
            }).toString();
            const blockRes = yield* sendSigned(blockPayload, "application/x-www-form-urlencoded");
            expect(blockRes.status).toBe(200);
            expect(actions).toHaveLength(1);
            expect(actions[0]).toMatchObject({
              type: "approval",
              decision: "accept",
              token: "tok-1",
              actorId: "U100",
            });

            // 8. Remote Slack thread history fetch
            const history = yield* messaging.fetchSlackHistory({
              connectionId: conn.id,
              channelId: "C10",
              threadTs: "1700000010.000100",
            });
            expect(history.messages).toHaveLength(2);
            expect(history.messages[0]?.authorName).toBe("Alice Smith");
            expect(history.messages[0]?.text).toBe("check #ops");
          }).pipe(Effect.provide(testLayer("t3-msg-slack-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "enforces Discord guild @mention/reply-chain gating, multi-guild support, embeds, attachment reference, INTERACTION_CREATE, 429 retry, and history fetch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-discord-" });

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
          const addr = wss.address();
          if (typeof addr !== "object" || !addr) throw new Error("Missing port");

          const readySocket = yield* Queue.unbounded<NodeWS.WebSocket>();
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
                      session_id: "sess-1",
                      user: { id: "bot-777", username: "openbot-dc" },
                      guilds: [
                        { id: "g-1", name: "Guild One" },
                        { id: "g-2", name: "Guild Two" },
                      ],
                    },
                  }),
                );
                Queue.offerUnsafe(readySocket, ws);
              }
            });
          });

          const calls: Array<{
            url: string;
            method: string;
            body: string | null;
            formPayload: string | null;
          }> = [];
          let msgPostCount = 0;
          const rateLimitWaits: number[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const formPayload =
              init?.body instanceof FormData ? String(init.body.get("payload_json") ?? "") : null;
            calls.push({
              url,
              method: init?.method ?? "GET",
              body: typeof init?.body === "string" ? init.body : null,
              formPayload,
            });
            if (url.includes("/users/@me")) {
              return makeJsonResponse({ id: "bot-777", username: "openbot-dc" });
            }
            if (url.includes("/guilds/g-1/channels")) {
              return makeJsonResponse([{ id: "ch-g1", name: "general", type: 0 }]);
            }
            if (url.includes("/guilds/g-2/channels")) {
              return makeJsonResponse([{ id: "ch-g2", name: "alerts", type: 0 }]);
            }
            if (url.includes("/channels/ch-g1/messages") && (init?.method ?? "GET") === "GET") {
              return makeJsonResponse([
                {
                  id: "200",
                  content: "reply text",
                  author: { id: "u-1", username: "alice" },
                  message_reference: { message_id: "100" },
                  timestamp: "2026-12-20T10:01:00.000Z",
                },
                {
                  id: "100",
                  content: "<@bot-777> root question",
                  author: { id: "u-1", username: "alice" },
                  timestamp: "2026-12-20T10:00:00.000Z",
                },
              ]);
            }
            if (url.includes("/channels/ch-g1/messages") && init?.method === "POST") {
              msgPostCount += 1;
              if (msgPostCount === 1) {
                return makeJsonResponse({ retry_after: 1.5 }, 429);
              }
              return makeJsonResponse({ id: `bot-msg-${msgPostCount}` });
            }
            return makeJsonResponse({ ok: true });
          };

          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          const actionQueue = yield* Queue.unbounded<ExternalInteractiveAction>();
          const changeQueue = yield* Queue.unbounded<void>();

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {
                Queue.offerUnsafe(changeQueue, undefined);
              },
              httpFetch: mockFetch,
              discordGatewayUrl: `ws://127.0.0.1:${addr.port}/?v=10&encoding=json`,
              rateLimitDelayMs: (ms) =>
                Effect.sync(() => {
                  rateLimitWaits.push(ms);
                }),
              onInboundMessage: (m) => Queue.offer(inboundQueue, m).pipe(Effect.asVoid),
              onInteractiveAction: (a) => Queue.offer(actionQueue, a).pipe(Effect.asVoid),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Discord Multi-Guild",
              token: "dc-tok",
              gatewayEnabled: true,
              channelId: "chan-dc",
            });
            const conn = messaging.snapshot().connections[0]!;
            const ws = yield* Queue.take(readySocket);
            while (messaging.snapshot().connections[0]?.gatewayStatus !== "connected") {
              yield* Queue.take(changeQueue);
            }

            // Multi-guild discovery & places
            expect(messaging.listDiscordGuilds(conn.id)).toHaveLength(2);
            const places = yield* messaging.listPlaces({ connectionId: conn.id });
            expect(places.places.map((p) => p.id)).toEqual(
              expect.arrayContaining(["ch-g1", "ch-g2"]),
            );

            // 1. Unmentioned guild chatter is ignored
            ws.send(
              encodeJson({
                op: 0,
                s: 2,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-noise",
                  channel_id: "ch-g1",
                  guild_id: "g-1",
                  content: "just chatting in guild",
                  author: { id: "u-1", username: "alice" },
                },
              }),
            );

            // 2. Reply to bot message without @mention IS triggered + embeds & member nickname parsed
            ws.send(
              encodeJson({
                op: 0,
                s: 3,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-reply",
                  channel_id: "ch-g1",
                  guild_id: "g-1",
                  content: "follow up question",
                  author: { id: "u-1", username: "alice" },
                  member: { nick: "Alice (Lead)", roles: [] },
                  referenced_message: {
                    id: "bot-prev-1",
                    content: "previous bot answer",
                    author: { id: "bot-777", username: "openbot-dc", bot: true },
                  },
                  embeds: [{ title: "Alert", description: "CPU 95%" }],
                },
              }),
            );
            const replyInbound = yield* Queue.take(inboundQueue);
            expect(replyInbound.senderName).toBe("Alice (Lead)");
            expect(replyInbound.text).toContain("follow up question");
            expect(replyInbound.text).toContain("CPU 95%");
            expect(replyInbound.replyTo?.text).toBe("previous bot answer");

            // 3. DM without mention IS triggered
            ws.send(
              encodeJson({
                op: 0,
                s: 4,
                t: "MESSAGE_CREATE",
                d: {
                  id: "m-dm",
                  channel_id: "dm-1",
                  content: "private help",
                  author: { id: "u-2", username: "bob" },
                },
              }),
            );
            const dmInbound = yield* Queue.take(inboundQueue);
            expect(dmInbound.chatId).toBe("dm-1");
            expect(dmInbound.text).toBe("private help");

            // 4. Outbound embeds + 429 retry_after + attachment with message_reference
            const embedRes = yield* messaging.post(
              conn.id,
              "ch-g1",
              "Summary",
              [],
              [{ title: "Status", description: "All systems operational" }],
            );
            expect(embedRes).toEqual({ posted: true });
            expect(rateLimitWaits).toEqual([1_500]);
            const embedCall = calls.findLast(
              (c) => c.url.includes("/channels/ch-g1/messages") && c.body !== null,
            );
            expect(embedCall?.body).toContain('"embeds":[{"title":"Status"');

            const attRes = yield* messaging.forwardReplyToExternal("chan-dc", "With file", {
              chatId: "ch-g1",
              replyToMessageId: "m-reply",
              attachments: [
                {
                  name: "out.txt",
                  mimeType: "text/plain",
                  dataBase64: Buffer.from("hello").toString("base64"),
                },
              ],
            });
            expect(attRes.posted).toBe(true);
            const attCall = calls.find((c) => c.formPayload !== null);
            expect(attCall?.formPayload).toContain('"message_reference":{"message_id":"m-reply"}');

            // 5. INTERACTION_CREATE button callback + ACK
            ws.send(
              encodeJson({
                op: 0,
                s: 5,
                t: "INTERACTION_CREATE",
                d: {
                  id: "inter-1",
                  token: "inter-tok-1",
                  type: 3,
                  channel_id: "ch-g1",
                  message: { id: "bot-msg-2" },
                  member: { user: { id: "u-1" } },
                  data: { custom_id: "openbot:stop:stop-tok-9" },
                },
              }),
            );
            const stopAction = yield* Queue.take(actionQueue);
            expect(stopAction).toMatchObject({
              type: "stop",
              token: "stop-tok-9",
              actorId: "u-1",
            });
            expect(
              calls.some((c) => c.url.includes("/interactions/inter-1/inter-tok-1/callback")),
            ).toBe(true);

            // 6. Remote Discord history fetch (thread chain)
            const hist = yield* messaging.fetchDiscordHistory({
              connectionId: conn.id,
              channelId: "ch-g1",
              threadKey: "100",
            });
            expect(hist.messages.map((m) => m.id)).toEqual(["100", "200"]);
            expect(hist.messages[0]?.text).toBe("root question");

            yield* messaging.action({ _tag: "disconnect", id: conn.id });
          }).pipe(Effect.provide(testLayer("t3-msg-discord-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces Telegram bot/start/group filtering, 7 media types, HTML fallback, callback_query, my_chat_member/migration, long-polling, and 429 retry",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-telegram-" });

          const calls: Array<{ url: string; body: string | null; formKeys: string[] }> = [];
          let sendAttempts = 0;
          const rateLimitWaits: number[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const formKeys = init?.body instanceof FormData ? [...init.body.keys()] : [];
            const body = typeof init?.body === "string" ? init.body : null;
            calls.push({ url, body, formKeys });

            if (url.endsWith("/getMe")) {
              return makeJsonResponse({
                ok: true,
                result: { id: 999, username: "openbot_tg", first_name: "OpenBot" },
              });
            }
            if (url.includes("/getFile")) {
              const fileId = new URL(url).searchParams.get("file_id") ?? "f";
              return makeJsonResponse({ ok: true, result: { file_path: `media/${fileId}` } });
            }
            if (url.includes("/getUpdates")) {
              return makeJsonResponse({ ok: true, result: [] });
            }
            if (url.endsWith("/sendMessage")) {
              sendAttempts += 1;
              if (sendAttempts === 1) {
                return makeJsonResponse(
                  { ok: false, error_code: 429, parameters: { retry_after: 3 } },
                  429,
                );
              }
              if (sendAttempts === 2 && body?.includes('"parse_mode":"HTML"')) {
                return makeJsonResponse(
                  { ok: false, error_code: 400, description: "Bad Request: can't parse entities" },
                  400,
                );
              }
              return makeJsonResponse({ ok: true, result: { message_id: 500 + sendAttempts } });
            }
            return makeJsonResponse({ ok: true, result: { message_id: 600 } });
          };

          const inbound: InboundExternalMessage[] = [];
          const actions: ExternalInteractiveAction[] = [];

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              rateLimitDelayMs: (ms) =>
                Effect.sync(() => {
                  rateLimitWaits.push(ms);
                }),
              onInboundMessage: (m) =>
                Effect.sync(() => {
                  inbound.push(m);
                }),
              onInteractiveAction: (a) =>
                Effect.sync(() => {
                  actions.push(a);
                }),
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "TG Parity",
              token: "tg-tok",
              signingSecret: "tg-sec",
              defaultChatId: "-1001",
              channelId: "chan-tg",
            });
            const conn = messaging.snapshot().connections[0]!;
            const deliver = (update: Record<string, unknown>) =>
              messaging.receiveTelegramWebhook(
                conn.id,
                new TextEncoder().encode(encodeJson(update)),
                "tg-sec",
              );

            // 1. Ignore from.is_bot, /start, and unmentioned group chatter
            yield* deliver({
              update_id: 1,
              message: {
                message_id: 1,
                chat: { id: 55, type: "private" },
                from: { id: 88, is_bot: true, username: "otherbot" },
                text: "bot spam",
              },
            });
            yield* deliver({
              update_id: 2,
              message: {
                message_id: 2,
                chat: { id: 55, type: "private" },
                from: { id: 77, username: "user1" },
                text: "/start bindcode123",
              },
            });
            yield* deliver({
              update_id: 3,
              message: {
                message_id: 3,
                chat: { id: -1001, type: "supergroup" },
                from: { id: 77, username: "user1" },
                text: "unmentioned group message",
              },
            });
            expect(inbound).toHaveLength(0);

            // 2. Group /cmd@bot mention + all 7 media types parsed
            yield* deliver({
              update_id: 4,
              message: {
                message_id: 4,
                chat: { id: -1001, type: "supergroup", is_forum: true },
                message_thread_id: 12,
                is_topic_message: true,
                from: { id: 77, username: "user1" },
                caption: "/summarize@openbot_tg these media",
                caption_entities: [{ type: "bot_command", offset: 0, length: 21 }],
                photo: [{ file_id: "ph1", file_unique_id: "phu1", file_size: 10 }],
                document: { file_id: "doc1", file_name: "a.pdf", mime_type: "application/pdf" },
                video: { file_id: "vid1", mime_type: "video/mp4" },
                audio: { file_id: "aud1", mime_type: "audio/mpeg" },
                voice: { file_id: "voi1", mime_type: "audio/ogg" },
                animation: { file_id: "ani1", mime_type: "video/mp4" },
                video_note: { file_id: "vn1" },
              },
            });
            expect(inbound).toHaveLength(1);
            expect(inbound[0]?.text).toContain("/summarize these media");
            expect(inbound[0]?.attachments).toHaveLength(7);

            // 3. Bound topic follow-up triggers without @mention
            yield* deliver({
              update_id: 5,
              message: {
                message_id: 5,
                chat: { id: -1001, type: "supergroup", is_forum: true },
                message_thread_id: 12,
                is_topic_message: true,
                from: { id: 77, username: "user1" },
                text: "follow-up in bound topic",
              },
            });
            expect(inbound).toHaveLength(2);
            expect(inbound[1]?.text).toBe("follow-up in bound topic");

            // 4. Outbound HTML + 429 retry_after + automatic plain-text fallback on parse error
            const postRes = yield* messaging.post(conn.id, "-1001", "**Hello** _world_");
            expect(postRes).toEqual({ posted: true });
            expect(rateLimitWaits).toEqual([3_000]);
            const sendCalls = calls.filter((c) => c.url.endsWith("/sendMessage"));
            expect(sendCalls[1]?.body).toContain('"parse_mode":"HTML"');
            expect(sendCalls[1]?.body).toContain('"link_preview_options":{"is_disabled":true}');
            expect(sendCalls[2]?.body).not.toContain('"parse_mode"');

            // 5. Attachment send passes reply_to_message_id and message_thread_id
            yield* messaging.forwardReplyToExternal("chan-tg", "Attached", {
              attachments: [
                {
                  name: "pic.png",
                  mimeType: "image/png",
                  dataBase64: Buffer.from("png").toString("base64"),
                },
              ],
            });
            const photoCall = calls.find((c) => c.url.endsWith("/sendPhoto"));
            expect(photoCall?.formKeys).toEqual(
              expect.arrayContaining(["chat_id", "reply_to_message_id", "message_thread_id"]),
            );

            // 6. callback_query triggers onInteractiveAction & answerCallbackQuery
            yield* deliver({
              update_id: 6,
              callback_query: {
                id: "cbq-1",
                from: { id: 77, first_name: "Alice" },
                message: { message_id: 501, chat: { id: -1001, type: "supergroup" } },
                data: "d:approve-tok-7",
              },
            });
            expect(actions).toHaveLength(1);
            expect(actions[0]).toMatchObject({
              type: "approval",
              decision: "decline",
              token: "approve-tok-7",
            });
            expect(calls.some((c) => c.url.endsWith("/answerCallbackQuery"))).toBe(true);

            // 7. migrate_to_chat_id updates defaultChatId and my_chat_member marks kicked error
            yield* deliver({
              update_id: 7,
              message: {
                message_id: 7,
                chat: { id: -1001, type: "group" },
                migrate_to_chat_id: -1002222,
              },
            });
            expect(messaging.snapshot().connections[0]?.defaultChatId).toBe("-1002222");

            yield* deliver({
              update_id: 8,
              my_chat_member: {
                chat: { id: -1002222, type: "supergroup" },
                new_chat_member: { user: { id: 999 }, status: "kicked" },
              },
            });
            expect(messaging.snapshot().connections[0]?.error).toContain("kicked");

            // 8. Long-polling timeoutSeconds parameter
            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "TG Long Poll",
              token: "tg-poll",
            });
            yield* messaging.pollTelegramOnce({ timeoutSeconds: 30 });
            expect(
              calls.some((c) => c.url.includes("/getUpdates?") && c.url.includes("timeout=30")),
            ).toBe(true);
          }).pipe(Effect.provide(testLayer("t3-msg-telegram-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "wires WhatsApp Agent mediaId downloads, video/audio+caption uploads, action callback, and enforces WHATSAPP_AGENT_LIMIT=5",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-wa-agent-" });

          const uploadedPayloads: Array<Record<string, unknown>> = [];
          const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
          let pollStep = 0;
          let menuReceived = false;
          let approvalDelivered = false;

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
                        const auth = req.headers.authorization ?? "";
                        if (!auth.includes("tok-primary")) {
                          res.writeHead(200, { "Content-Type": "application/json" });
                          res.end(
                            encodeJson({ entry: [{ id: "ag", changes: [] }], next_offset: 1 }),
                          );
                          return;
                        }
                        pollStep += 1;
                        if (pollStep === 1) {
                          res.writeHead(200, { "Content-Type": "application/json" });
                          res.end(
                            encodeJson({ entry: [{ id: "ag-1", changes: [] }], next_offset: 1 }),
                          );
                          return;
                        }
                        if (pollStep === 2) {
                          res.writeHead(200, { "Content-Type": "application/json" });
                          res.end(
                            encodeJson({
                              entry: [
                                {
                                  id: "ag-1",
                                  changes: [
                                    {
                                      value: {
                                        contacts: [
                                          { wa_id: "15551110000", profile: { name: "Ada" } },
                                        ],
                                        messages: [
                                          {
                                            from: "15551110000",
                                            id: "wamid.img.1",
                                            timestamp: String(nowSec),
                                            type: "image",
                                            image: {
                                              id: "media-id-42",
                                              mime_type: "image/png",
                                              caption: "check screenshot",
                                            },
                                          },
                                        ],
                                      },
                                    },
                                  ],
                                },
                              ],
                              next_offset: 2,
                            }),
                          );
                          return;
                        }
                        if (menuReceived && !approvalDelivered) {
                          approvalDelivered = true;
                          res.writeHead(200, { "Content-Type": "application/json" });
                          res.end(
                            encodeJson({
                              entry: [
                                {
                                  id: "ag-1",
                                  changes: [
                                    {
                                      value: {
                                        messages: [
                                          {
                                            from: "15551110000",
                                            id: "wamid.act.2",
                                            timestamp: String(nowSec + 1),
                                            type: "text",
                                            text: { body: "1" },
                                          },
                                        ],
                                      },
                                    },
                                  ],
                                },
                              ],
                              next_offset: 3,
                            }),
                          );
                          return;
                        }
                        res.writeHead(204);
                        res.end();
                        return;
                      }
                      if (url === "/agent/v1/media/media-id-42") {
                        const host = req.headers.host ?? "127.0.0.1";
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(
                          encodeJson({
                            url: `http://${host}/agent/v1/media-bin/media-id-42`,
                            file_size: 18,
                          }),
                        );
                        return;
                      }
                      if (url === "/agent/v1/media-bin/media-id-42") {
                        res.writeHead(200, { "Content-Type": "image/png" });
                        res.end(Buffer.from("png-binary-payload"));
                        return;
                      }
                      if (url === "/agent/v1/media") {
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(encodeJson({ id: `up-${uploadedPayloads.length + 1}` }));
                        return;
                      }
                      if (url === "/agent/v1/messages") {
                        const parsed = decodeJson(raw) as Record<string, unknown>;
                        uploadedPayloads.push(parsed);
                        if (
                          parsed.type === "text" &&
                          typeof (parsed.text as { body?: string } | undefined)?.body ===
                            "string" &&
                          String((parsed.text as { body?: string }).body).includes("Allow command?")
                        ) {
                          menuReceived = true;
                        }
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(
                          encodeJson({ messages: [{ id: `out-${uploadedPayloads.length}` }] }),
                        );
                        return;
                      }
                      res.writeHead(200, { "Content-Type": "application/json" });
                      res.end(encodeJson({ ok: true }));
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
          const actionQueue = yield* Queue.unbounded<ExternalInteractiveAction>();
          const downloadedSizes: number[] = [];

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              whatsappAgentOrigin: `http://127.0.0.1:${addr.port}`,
              prepareImportedAttachments: (_paths, inline) =>
                Effect.sync(() => {
                  const items = inline ?? [];
                  for (const item of items) downloadedSizes.push(item.bytes.byteLength);
                  return items.map((item, i) => ({
                    id: `wa-draft-${i + 1}`,
                    name: item.name,
                    mimeType: item.mimeType ?? "application/octet-stream",
                  }));
                }),
              onInboundMessage: (m) => Queue.offer(inboundQueue, m).pipe(Effect.asVoid),
              onInteractiveAction: (a) => Queue.offer(actionQueue, a).pipe(Effect.asVoid),
            });

            // 1. Connect primary WhatsApp Agent; receive mediaId image and download via api.download
            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp-agent",
              name: "Agent 1",
              token: "tok-primary-0001",
              channelId: "chan-wa-ag",
            });
            const primary = messaging.snapshot().connections[0]!;

            const firstInbound = yield* Queue.take(inboundQueue);
            expect(firstInbound.attachmentDraftIds).toEqual(["wa-draft-1"]);
            expect(downloadedSizes).toEqual([18]);

            // 2. Post approval menu so the next polled "1" triggers action callback!
            const menuPosted = yield* messaging.postStatusMessage(
              { connectionId: primary.id, chatId: "15551110000" },
              {
                text: "Allow command?",
                buttons: [
                  { action: "accept", label: "Approve", token: "wa-tok-1" },
                  { action: "decline", label: "Deny", token: "wa-tok-1" },
                ],
              },
            );
            expect(menuPosted.ok).toBe(true);

            // 3. Outbound video with caption + audio upload
            const mediaSend = yield* messaging.post(primary.id, "15551110000", "Demo clip", [
              {
                name: "clip.mp4",
                mimeType: "video/mp4",
                dataBase64: Buffer.from("fake-mp4").toString("base64"),
              },
              {
                name: "voice.mp3",
                mimeType: "audio/mpeg",
                dataBase64: Buffer.from("fake-mp3").toString("base64"),
              },
            ]);
            expect(mediaSend).toEqual({ posted: true });
            const videoMsg = uploadedPayloads.find((p) => p.type === "video");
            const audioMsg = uploadedPayloads.find((p) => p.type === "audio");
            expect(videoMsg?.video).toMatchObject({ caption: "Demo clip" });
            expect(audioMsg?.audio).toBeDefined();

            // 4. Verify WHATSAPP_AGENT_LIMIT = 5 (4 more succeed, 6th is refused)
            for (let i = 2; i <= 5; i += 1) {
              yield* messaging.action({
                _tag: "connect",
                platform: "whatsapp-agent",
                name: `Agent ${i}`,
                token: `tok-extra-${i}`,
              });
            }
            const sixth = yield* messaging
              .action({
                _tag: "connect",
                platform: "whatsapp-agent",
                name: "Agent 6",
                token: "tok-extra-6",
              })
              .pipe(Effect.flip);
            expect(sixth.reason).toBe("refused");
            expect(sixth.message).toContain("5");

            // 5. Verify "1" triggered approval action on primary agent
            const act = yield* Queue.take(actionQueue);
            expect(act).toMatchObject({
              type: "approval",
              decision: "accept",
              token: "wa-tok-1",
              actorId: "15551110000",
            });

            for (const c of messaging.snapshot().connections) {
              yield* messaging.action({ _tag: "disconnect", id: c.id });
            }
          }).pipe(Effect.provide(testLayer("t3-msg-wa-agent-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "enforces Personal WhatsApp default-deny, debounce merge, quoted reply, mentions JIDs, and 14-min edit via vendored WhatsAppTransport/Adapter",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-wa-personal-" });

          interface SockCtrl {
            socket: WhatsAppSocket;
            sent: Array<{ jid: string; content: unknown; options?: unknown }>;
            emitEv: (event: string, arg: unknown) => void;
          }
          const sockQueue = yield* Queue.unbounded<SockCtrl>();
          const sentQueue = yield* Queue.unbounded<{
            jid: string;
            content: unknown;
            options?: unknown;
          }>();
          let seq = 0;

          const createSocket: WhatsAppSocketFactory = () => {
            const listeners = new Map<string, Array<(arg: unknown) => void>>();
            const acks: Array<(ack: WhatsAppAck) => void> = [];
            const sent: Array<{ jid: string; content: unknown; options?: unknown }> = [];
            const ctrl: SockCtrl = {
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
              user: { id: "15550001000:1@s.whatsapp.net" },
              async sendMessage(jid, content, options) {
                seq += 1;
                const id = options?.messageId ?? `wa-out-${seq}`;
                sent.push({ jid, content, options });
                Queue.offerUnsafe(sentQueue, { jid, content, options });
                queueMicrotask(() => {
                  for (const fn of acks) fn({ attrs: { id } });
                });
                return { key: { remoteJid: jid, id, fromMe: true }, message: {} } as WAMessage;
              },
              async requestPairingCode() {
                return "AABB1122";
              },
              async logout() {},
              end() {},
              async groupFetchAllParticipating() {
                return {};
              },
              async groupMetadata(jid) {
                return { id: jid, subject: "Team" } as Awaited<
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

          const inboundQueue = yield* Queue.unbounded<InboundExternalMessage>();
          const changeQueue = yield* Queue.unbounded<void>();

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {
                Queue.offerUnsafe(changeQueue, undefined);
              },
              onInboundMessage: (m) => Queue.offer(inboundQueue, m).pipe(Effect.asVoid),
              whatsappCreateSocket: createSocket,
              whatsappFetchVersion: async () => [2, 3000, 1],
            });

            yield* messaging.action({
              _tag: "connect",
              platform: "whatsapp",
              name: "WA Parity",
              whatsappMode: "personal",
              statusReactions: true,
              workingMessage: false,
              channelId: "chan-wap",
            });
            const connId = messaging.snapshot().connections[0]!.id;
            yield* messaging.action({ _tag: "whatsappStartPairing", connectionId: connId });
            const sock = yield* Queue.take(sockQueue);
            sock.emitEv("creds.update", {
              me: { id: "15550001000:1@s.whatsapp.net", name: "Owner" },
            });
            sock.emitEv("connection.update", { connection: "open" });
            while (!messaging.snapshot().connections[0]?.accountLabel) {
              yield* Queue.take(changeQueue);
            }

            // 1. Default-deny refuses posting to unknown contact
            expect(yield* messaging.post(connId, "15559998888", "should fail")).toEqual({
              failure: "refused",
            });

            // 2. Allowlist contact and verify 1.5s debounce merges consecutive text messages
            yield* messaging.addWhatsAppSender(connId, {
              id: "15559998888",
              kind: "contact",
              name: "Alice",
              readOnly: false,
            });
            const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
            sock.emitEv("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: { remoteJid: "15559998888@s.whatsapp.net", id: "dm-1", fromMe: false },
                  pushName: "Alice",
                  messageTimestamp: nowSec,
                  message: { conversation: "first line" },
                } as WAMessage,
                {
                  key: { remoteJid: "15559998888@s.whatsapp.net", id: "dm-2", fromMe: false },
                  pushName: "Alice",
                  messageTimestamp: nowSec + 1,
                  message: { conversation: "second line" },
                } as WAMessage,
              ],
            });

            const merged = yield* Queue.take(inboundQueue);
            expect(merged.text).toBe("first line\nsecond line");

            // Drain only the 👀 reaction (no premature ✅)
            const reactEvt = yield* Queue.take(sentQueue);
            expect((reactEvt.content as { react?: { text?: string } }).react?.text).toBe("👀");

            // 3. Outbound reply passes quoted option & mentions JIDs
            const replyRes = yield* messaging.forwardReplyToExternal(
              "chan-wap",
              "Hello @15559998888",
            );
            expect(replyRes.posted).toBe(true);
            const sentReply = yield* Queue.take(sentQueue);
            expect((sentReply.content as { mentions?: string[] }).mentions).toEqual([
              "15559998888@s.whatsapp.net",
            ]);
            expect(
              (sentReply.options as { quoted?: { key?: { id?: string } } })?.quoted?.key?.id,
            ).toBe("dm-2");

            // 4. In-place 14-min edit uses Baileys edit key
            const statusPost = yield* messaging.postStatusMessage("chan-wap", {
              text: "Working...",
            });
            expect(statusPost.ok).toBe(true);
            expect(statusPost.messageId).toBeTruthy();
            yield* Queue.take(sentQueue);

            const edited = yield* messaging.editStatusMessage("chan-wap", statusPost.messageId!, {
              text: "Done editing!",
            });
            expect(edited.ok).toBe(true);
            const editSent = yield* Queue.take(sentQueue);
            expect((editSent.content as { edit?: { id?: string } }).edit?.id).toBe(
              statusPost.messageId,
            );

            yield* messaging.action({ _tag: "disconnect", id: connId });
          }).pipe(Effect.provide(testLayer("t3-msg-wa-personal-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("marks all 6 drifted vendor files as patched in vendor.json", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vendorPath = path.resolve(process.cwd(), "packages/openbot-vendor/vendor.json");
      const raw = yield* fs.readFileString(vendorPath);
      const manifest = decodeJson(raw) as {
        files: Record<string, { status: string }>;
      };
      for (const file of [
        "src/backend/channel-service.ts",
        "src/backend/workflows/telegram-matching.ts",
        "src/backend/workflows/github-matching.ts",
        "src/main/openbot-mcp-access.ts",
        "src/main/openbot-mcp-remote.ts",
        "src/main/openbot-mcp-tools.ts",
      ]) {
        expect(manifest.files[file]?.status).toBe("patched");
      }
      expect(manifest.files["src/backend/browser-profiles/browser-profile-store.ts"]?.status).toBe(
        "verbatim",
      );
      expect(
        manifest.files["resources/managed-skills/openbot-skill-creator/SKILL.md"]?.status,
      ).toBe("verbatim");
      expect(manifest.files["resources/plugin-catalog/catalog.json"]?.status).toBe("verbatim");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "hardens Telegram forum General topic gating, private callback alerts, Discord webhook followups, Slack unified dedup, and ExternalImBridge requester checks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-harden-" });
          const { makeExternalImBridge } = yield* Effect.promise(
            () => import("./ExternalImBridge.ts"),
          );
          const calls: Array<{ url: string; body: string }> = [];
          const inbound: InboundExternalMessage[] = [];
          const importedFiles: Array<{ name: string; size: number }> = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const body = typeof init?.body === "string" ? init.body : "";
            calls.push({ url, body });
            if (url.endsWith("/getMe")) {
              return makeJsonResponse({ ok: true, result: { id: 999, username: "hard_bot" } });
            }
            if (url.includes("/getFile")) {
              return makeJsonResponse({ ok: true, result: { file_path: "photos/secret.jpg" } });
            }
            if (url.includes("/file/bottg-secret-token/photos/secret.jpg")) {
              return new Response(null, {
                status: 302,
                headers: { location: "https://api.telegram.org/file/redirected/ok.jpg" },
              });
            }
            if (url === "https://api.telegram.org/file/redirected/ok.jpg") {
              return new Response(new Uint8Array([1, 2, 3, 4]), {
                status: 200,
                headers: { "content-type": "image/jpeg", "content-length": "4" },
              });
            }
            if (url.includes("slack.com/api/auth.test")) {
              return makeJsonResponse({
                ok: true,
                team: "Acme",
                team_id: "T1",
                user: "bot",
                user_id: "U_BOT",
                bot_id: "B_BOT",
              });
            }
            if (url === "https://discord.com/api/v10/users/@me") {
              return makeJsonResponse({ id: "APP_99", username: "disc_bot" });
            }
            return makeJsonResponse({ ok: true, result: { message_id: 1 } });
          };

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onInboundMessage: (msg) =>
                Effect.sync(() => {
                  inbound.push(msg);
                }),
              prepareImportedAttachments: (_paths, inline) =>
                Effect.sync(() => {
                  const items = inline ?? [];
                  for (const item of items) {
                    importedFiles.push({ name: item.name, size: item.bytes.byteLength });
                  }
                  return items.map((item, i) => ({
                    id: `draft-${i}`,
                    name: item.name,
                    mimeType: item.mimeType ?? "application/octet-stream",
                  }));
                }),
            });
            const bridge = yield* makeExternalImBridge(messaging);
            messaging.onInteractiveAction((act) => bridge.handleInteractiveAction(act));

            // 1. Telegram: no bot token leak in attachments/text/history; General topic unmentioned messages dropped; private callback alert
            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "Hard TG",
              token: "tg-secret-token",
              signingSecret: "tg-wh-sec",
              channelId: "chan-tg-hard",
            });
            const tg = messaging.snapshot().connections.find((c) => c.platform === "telegram")!;
            const deliverTg = (payload: Record<string, unknown>) =>
              messaging.receiveTelegramWebhook(
                tg.id,
                new TextEncoder().encode(encodeJson(payload)),
                "tg-wh-sec",
              );

            // Bind General topic t0 via @mention with photo
            yield* deliverTg({
              update_id: 101,
              message: {
                message_id: 10,
                chat: { id: -10077, type: "supergroup", is_forum: true },
                from: { id: 11, first_name: "Alice" },
                caption: "@hard_bot inspect photo",
                photo: [{ file_id: "fid-123", file_unique_id: "fu-1", file_size: 4 }],
              },
            });
            expect(inbound).toHaveLength(1);
            expect(inbound[0]?.attachments?.[0]?.url).toBe("fid-123");
            expect(inbound[0]?.text).not.toContain("tg-secret-token");
            expect(importedFiles).toEqual([{ name: "photo-fu-1.jpg", size: 4 }]);
            const historyRaw = yield* fs.readFileString(
              `${baseDir}/openbot-messaging-history.json`,
            );
            expect(historyRaw).not.toContain("tg-secret-token");

            // Unmentioned non-reply message in General topic t0 must NOT trigger bot
            yield* deliverTg({
              update_id: 102,
              message: {
                message_id: 11,
                chat: { id: -10077, type: "supergroup", is_forum: true },
                from: { id: 12, first_name: "Bob" },
                text: "casual chat in general topic",
              },
            });
            expect(inbound).toHaveLength(1);

            // Reply inside General topic t0 IS inChain and triggers bot
            yield* deliverTg({
              update_id: 103,
              message: {
                message_id: 12,
                chat: { id: -10077, type: "supergroup", is_forum: true },
                from: { id: 12, first_name: "Bob" },
                reply_to_message: {
                  message_id: 10,
                  from: { id: 11, first_name: "Alice" },
                  text: "hi",
                },
                text: "following up in chain",
              },
            });
            expect(inbound).toHaveLength(2);

            // Expired approval callback_query sends ONE private answerCallbackQuery(show_alert:true) and NO public sendMessage
            const sendCountBefore = calls.filter((c) => c.url.endsWith("/sendMessage")).length;
            yield* deliverTg({
              update_id: 104,
              callback_query: {
                id: "cbq-expired",
                from: { id: 11, first_name: "Alice" },
                message: { message_id: 50, chat: { id: -10077, type: "supergroup" } },
                data: "a:expired-tok",
              },
            });
            const cbqCalls = calls.filter(
              (c) => c.url.endsWith("/answerCallbackQuery") && c.body.includes("cbq-expired"),
            );
            expect(cbqCalls).toHaveLength(1);
            expect(cbqCalls[0]?.body).toContain('"show_alert":true');
            expect(cbqCalls[0]?.body).toContain("no longer active");
            expect(calls.filter((c) => c.url.endsWith("/sendMessage")).length).toBe(
              sendCountBefore,
            );

            // 2. Discord ephemeral private reply uses followup webhook POST /webhooks/{appId}/{token}, NOT /callback
            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Hard DC",
              token: "dc-tok",
              gatewayEnabled: false,
            });
            const dc = messaging.snapshot().connections.find((c) => c.platform === "discord")!;
            const dcPrivate = yield* messaging.postPrivateReply(
              `${dc.id}:chan-99`,
              "u-other",
              "Only requester allowed",
              "APP_99:inter-tok-xyz",
            );
            expect(dcPrivate.ok).toBe(true);
            const webhookCall = calls.find(
              (c) => c.url === "https://discord.com/api/v10/webhooks/APP_99/inter-tok-xyz",
            );
            expect(webhookCall).toBeDefined();
            expect(webhookCall?.body).toContain('"flags":64');
            expect(
              calls.some((c) => c.url.includes("/interactions/APP_99/inter-tok-xyz/callback")),
            ).toBe(false);

            // 3. ExternalImBridge rejects empty actorId when requesterId is set
            let stopped = false;
            const run = yield* bridge.startRun({
              bindingKey: `${dc.id}:chan-99`,
              agentId: "agent-1",
              agentName: "Bot",
              deliveryId: "del-1",
              requesterId: "owner-1",
              onStop: () =>
                Effect.sync(() => {
                  stopped = true;
                }),
            });
            yield* bridge.handleInteractiveAction({
              type: "stop",
              connectionId: dc.id,
              platform: "discord",
              token: run.stopToken,
              actorId: "",
              chatId: "chan-99",
              threadTs: null,
              messageId: "m-1",
            });
            expect(stopped).toBe(false);

            // 4. Slack unified ${channel}:${ts} dedup prevents app_mention + message double-fire
            yield* messaging.action({
              _tag: "connect",
              platform: "slack",
              name: "Hard SL",
              token: "xoxb-hard",
              signingSecret: "sl-sec",
              channelId: "chan-sl-hard",
            });
            const sl = messaging.snapshot().connections.find((c) => c.platform === "slack")!;
            const nowSec = String(Math.floor((yield* Clock.currentTimeMillis) / 1_000));
            const sendSlack = (payload: Record<string, unknown>) => {
              const raw = new TextEncoder().encode(encodeJson(payload));
              const sig = `v0=${NodeCrypto.createHmac("sha256", "sl-sec")
                .update(`v0:${nowSec}:${Buffer.from(raw).toString("utf8")}`)
                .digest("hex")}`;
              return messaging.receiveSlackWebhook(sl.id, raw, {
                "x-slack-request-timestamp": nowSec,
                "x-slack-signature": sig,
              });
            };
            const inboundBeforeSlack = inbound.length;
            // message referencing botId + app_mention with different event_id but same channel:ts
            expect(
              (yield* sendSlack({
                event_id: "Ev-1",
                event: {
                  type: "message",
                  channel: "C10",
                  user: "U1",
                  text: "<@B_BOT> deploy",
                  ts: "1700000100.0001",
                },
              })).status,
            ).toBe(200);
            expect(
              (yield* sendSlack({
                event_id: "Ev-2",
                event: {
                  type: "app_mention",
                  channel: "C10",
                  user: "U1",
                  text: "<@B_BOT> deploy",
                  ts: "1700000100.0001",
                },
              })).status,
            ).toBe(200);
            expect(inbound.length - inboundBeforeSlack).toBe(1);
          }).pipe(Effect.provide(testLayer("t3-msg-harden-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "changePost enforces Discord Manage Threads permissions and handles rename, lock, close, pin, tags, and delete",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-msg-changepost-" });
          const calls: Array<{
            readonly method: string;
            readonly url: string;
            readonly body: string;
          }> = [];
          const MANAGE_THREADS = (1n << 34n).toString();
          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const method = init?.method ?? "GET";
            const body = typeof init?.body === "string" ? init.body : "";
            calls.push({ method, url, body });

            if (url === "https://discord.com/api/v10/users/@me") {
              return makeJsonResponse({ id: "9001", username: "openbot" });
            }
            if (url === "https://discord.com/api/v10/channels/77777" && method === "GET") {
              return makeJsonResponse({
                id: "77777",
                guild_id: "5001",
                parent_id: "6001",
                flags: 0,
              });
            }
            if (url === "https://discord.com/api/v10/channels/6001" && method === "GET") {
              return makeJsonResponse({
                id: "6001",
                guild_id: "5001",
                flags: 1 << 4, // REQUIRE_TAG
                available_tags: [
                  { id: "tag-bug", name: "Bug" },
                  { id: "tag-solved", name: "Solved" },
                ],
                permission_overwrites: [],
              });
            }
            if (url === "https://discord.com/api/v10/guilds/5001" && method === "GET") {
              return makeJsonResponse({ id: "5001", owner_id: "1001" });
            }
            if (url === "https://discord.com/api/v10/guilds/5001/roles" && method === "GET") {
              return makeJsonResponse([
                { id: "5001", name: "@everyone", permissions: "0" },
                { id: "role-mod", name: "Moderator", permissions: MANAGE_THREADS },
                { id: "role-member", name: "Member", permissions: "0" },
              ]);
            }
            if (url === "https://discord.com/api/v10/guilds/5001/members/2001") {
              return makeJsonResponse({ roles: ["role-mod"] });
            }
            if (url === "https://discord.com/api/v10/guilds/5001/members/3001") {
              return makeJsonResponse({ roles: ["role-member"] });
            }
            if (
              url === "https://discord.com/api/v10/channels/77777" &&
              (method === "PATCH" || method === "DELETE")
            ) {
              return makeJsonResponse({ id: "77777" });
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
            });
            yield* messaging.action({
              _tag: "connect",
              platform: "discord",
              name: "Forum DC",
              token: "dc-tok",
              discordGuildId: "5001",
              gatewayEnabled: false,
            });
            const dc = messaging.snapshot().connections.find((c) => c.platform === "discord")!;

            // Non-moderator member is refused
            const denied = yield* messaging.changePost({
              connectionId: dc.id,
              placeId: "77777",
              change: { action: "lock" },
              askerIds: ["3001"],
            });
            expect("error" in denied && denied.error).toContain("Manage Threads");

            // Moderator with MANAGE_THREADS can rename (and secrets are redacted)
            const renamed = yield* messaging.changePost({
              connectionId: dc.id,
              placeId: "77777",
              change: { action: "rename", name: "Issue ghp_secret1234567890" },
              askerIds: ["2001"],
            });
            expect(renamed).toEqual({ changed: "rename" });
            const renamePatch = calls.find(
              (c) => c.method === "PATCH" && c.body.includes("[redacted]"),
            );
            expect(renamePatch).toBeDefined();

            // Lock, unlock, close, reopen, pin, unpin
            expect(
              yield* messaging.changePost({
                connectionId: dc.id,
                placeId: "77777",
                change: { action: "lock" },
                askerIds: ["2001"],
              }),
            ).toEqual({ changed: "lock" });
            expect(
              yield* messaging.changePost({
                connectionId: dc.id,
                placeId: "77777",
                change: { action: "close" },
              }),
            ).toEqual({ changed: "close" });
            expect(
              yield* messaging.changePost({
                connectionId: dc.id,
                placeId: "77777",
                change: { action: "pin" },
              }),
            ).toEqual({ changed: "pin" });
            expect(calls.some((c) => c.method === "PATCH" && c.body === '{"flags":2}')).toBe(true);

            // Tags: unknown tag refused, empty tags refused when forum requires tags, valid tags matched case-insensitively
            const badTag = yield* messaging.changePost({
              connectionId: dc.id,
              placeId: "77777",
              change: { action: "tags", tags: ["nonexistent"] },
            });
            expect("error" in badTag && badTag.error).toContain("no tag nonexistent");

            const emptyTag = yield* messaging.changePost({
              connectionId: dc.id,
              placeId: "77777",
              change: { action: "tags", tags: [] },
            });
            expect("error" in emptyTag && emptyTag.error).toContain("at least one tag");

            const okTags = yield* messaging.changePost({
              connectionId: dc.id,
              placeId: "77777",
              change: { action: "tags", tags: ["bug", "SOLVED"] },
            });
            expect(okTags).toEqual({ changed: "tags" });
            expect(
              calls.some(
                (c) =>
                  c.method === "PATCH" && c.body === '{"applied_tags":["tag-bug","tag-solved"]}',
              ),
            ).toBe(true);

            // Delete
            const deleted = yield* messaging.changePost({
              connectionId: dc.id,
              placeId: "77777",
              change: { action: "delete" },
            });
            expect(deleted).toEqual({ changed: "delete" });
            expect(
              calls.some(
                (c) =>
                  c.method === "DELETE" && c.url === "https://discord.com/api/v10/channels/77777",
              ),
            ).toBe(true);
          }).pipe(Effect.provide(testLayer("t3-msg-changepost-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
