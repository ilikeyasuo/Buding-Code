// oxlint-disable effecttsgo/node-builtin-import -- Test computes HMAC-SHA256 webhook signatures with node:crypto.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { MessagingSlackMention, MessagingTelegramMention } from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { makeBotGitHub } from "./BotGitHub.ts";
import { type InboundExternalMessage, makeBotMessaging } from "./BotMessaging.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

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
});
