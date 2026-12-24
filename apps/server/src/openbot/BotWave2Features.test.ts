import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MailboxStore, OpenBotDatabase, redactSecrets } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { makeBotAgentTasks } from "./BotAgentTasks.ts";
import {
  PlanContinuation,
  finishCheckGap,
  finishCheckPrompt,
  makeBotApprovalAutomation,
  namesRoutineOnlyTool,
  stoppedBeforeNextStep,
  waitsForUser,
} from "./BotApprovalAutomation.ts";
import { makeBotClientBrowser } from "./BotClientBrowser.ts";
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  GOOGLE_APPS_FREE_CALLS,
  makeBotGoogleApps,
} from "./BotGoogleApps.ts";
import { makeBotOutlook } from "./BotOutlook.ts";
import {
  encodeHealthReadAnswer,
  encodeHealthWriteAnswer,
  parseHostedServerName,
} from "@t3tools/contracts/openbotMobileBridge";
import { OPENBOT_WAVE2_TOOLS } from "../mcp/toolkits/openbot/wave2Tools.ts";
import {
  HEALTH_READ_USE,
  LOCATION_USE,
  makeBotMobileDeviceBridge,
  prepareHealthReadRequest,
  prepareHealthWriteRequest,
  validateHealthReadSpec,
  validateHealthWriteSpec,
} from "./BotMobileDeviceBridge.ts";
import { makeBotQueueControls } from "./BotQueueControls.ts";
import { chatTranscript, sideQuestionPrompt } from "./BotSideQuestion.ts";
import { makeExternalImBridge, type ExternalImMessagingPort } from "./ExternalImBridge.ts";

const makeSecretLayer = (baseDir: string) => {
  const configLayer = ServerConfig.layerTest(baseDir, baseDir);
  return ServerSecretStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(SecureRandom.layerWebCrypto),
  );
};

describe("ExternalImBridge", () => {
  it.effect(
    "posts status with Stop button, enforces requester validation, and handles interactive approvals",
    () =>
      Effect.gen(function* () {
        const posted: Array<{ target: string; text: string; buttons: number }> = [];
        const edited: Array<{ target: string; messageId: string; text: string; buttons: number }> =
          [];
        const deleted: Array<{ target: string; messageId: string }> = [];
        const privateReplies: Array<{ target: string; userId: string; text: string }> = [];
        const statusUpdates: Array<{ target: string; type: string }> = [];
        let msgSeq = 0;

        const port: ExternalImMessagingPort = {
          postStatusMessage: (target, body) =>
            Effect.sync(() => {
              msgSeq += 1;
              posted.push({ target, text: body.text, buttons: body.buttons?.length ?? 0 });
              return { ok: true, messageId: `msg-${msgSeq}` };
            }),
          editStatusMessage: (target, messageId, body) =>
            Effect.sync(() => {
              edited.push({
                target,
                messageId,
                text: body.text,
                buttons: body.buttons?.length ?? 0,
              });
              return { ok: true, messageId };
            }),
          deleteStatusMessage: (target, messageId) =>
            Effect.sync(() => {
              deleted.push({ target, messageId });
              return { ok: true };
            }),
          postPrivateReply: (target, userId, text) =>
            Effect.sync(() => {
              privateReplies.push({ target, userId, text });
              return { ok: true };
            }),
          sendStatusUpdate: (target, status) =>
            Effect.sync(() => {
              statusUpdates.push({ target, type: status.type });
              return { ok: true };
            }),
        };

        const bridge = yield* makeExternalImBridge(port);
        let stoppedCalled = 0;
        const run = yield* bridge.startRun({
          bindingKey: "delivery:d1",
          agentId: "bot-1",
          agentName: "Scout",
          deliveryId: "d1",
          requesterId: "user-owner",
          onStop: () =>
            Effect.sync(() => {
              stoppedCalled += 1;
            }),
        });
        expect(posted).toHaveLength(1);
        expect(posted[0]!.buttons).toBe(1);
        expect(statusUpdates).toEqual([{ target: "delivery:d1", type: "working" }]);

        // Non-requester clicking Stop receives private denial and does not stop run.
        yield* bridge.handleInteractiveAction({
          type: "stop",
          connectionId: "conn-1",
          platform: "slack",
          token: run.stopToken,
          actorId: "user-stranger",
          chatId: "C1",
          threadTs: null,
          messageId: "msg-1",
        });
        expect(stoppedCalled).toBe(0);
        expect(privateReplies).toHaveLength(1);
        expect(privateReplies[0]!.userId).toBe("user-stranger");

        // Surface approval for active run -> posts Approve/Deny buttons
        let approvalDecision: string | null = null;
        const surfaced = yield* bridge.surfaceApproval({
          kind: "askUi",
          requestId: "req-1",
          agentId: "bot-1",
          title: "Send message?",
          message: "Confirm sending external message",
          resolve: (decision) =>
            Effect.sync(() => {
              approvalDecision = decision;
            }),
        });
        expect(surfaced.posted).toBe(true);
        expect(posted).toHaveLength(2);
        expect(posted[1]!.buttons).toBe(2);

        // Non-requester clicking Approve gets private denial
        yield* bridge.handleInteractiveAction({
          type: "approval",
          decision: "accept",
          connectionId: "conn-1",
          platform: "slack",
          token: surfaced.token!,
          actorId: "user-stranger",
          chatId: "C1",
          threadTs: null,
          messageId: "msg-2",
        });
        expect(approvalDecision).toBeNull();
        expect(privateReplies).toHaveLength(2);

        // Original requester approves -> resolves host-side and clears buttons
        yield* bridge.handleInteractiveAction({
          type: "approval",
          decision: "accept",
          connectionId: "conn-1",
          platform: "slack",
          token: surfaced.token!,
          actorId: "user-owner",
          chatId: "C1",
          threadTs: null,
          messageId: "msg-2",
        });
        expect(approvalDecision).toBe("accept");
        expect(edited.at(-1)?.text).toContain("Approved");
        expect(edited.at(-1)?.buttons).toBe(0);

        // Requester clicks Stop -> stops run and emits terminal stopped status
        yield* bridge.handleInteractiveAction({
          type: "stop",
          connectionId: "conn-1",
          platform: "slack",
          token: run.stopToken,
          actorId: "user-owner",
          chatId: "C1",
          threadTs: null,
          messageId: "msg-1",
        });
        expect(stoppedCalled).toBe(1);
        expect(statusUpdates.at(-1)).toEqual({ target: "delivery:d1", type: "stopped" });
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});

describe("BotGoogleApps", () => {
  it.effect(
    "encrypts OAuth credentials, exchanges OAuth callback, enforces per-agent permissions & limits with stopCard",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-gapp-" });
        const fakeFetch: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes("oauth2.googleapis.com/token")) {
            return new Response(
              JSON.stringify({
                access_token: "ya29.super-secret-access",
                refresh_token: "1//super-secret-refresh",
                expires_in: 3600,
                scope: "https://www.googleapis.com/auth/gmail.readonly",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes("userinfo")) {
            return new Response(JSON.stringify({ email: "alice@example.com", name: "Alice" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ threads: [{ id: "t-1" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        };

        const gapp = yield* makeBotGoogleApps(dir, () => {}, { httpFetch: fakeFetch }).pipe(
          Effect.provide(makeSecretLayer(dir)),
        );

        yield* gapp.action({
          _tag: "setOAuthConfig",
          clientId: "client-123",
          clientSecret: "top-secret-client-secret",
          redirectUri: "http://localhost:3773/api/openbot/google-apps/oauth/callback",
        });

        const started = yield* gapp.action({
          _tag: "startOAuth",
          apps: ["gmail", "calendar"],
        });
        expect(started._tag).toBe("oauthStarted");
        if (started._tag !== "oauthStarted") return;
        expect(started.authUrl).toContain("client_id=client-123");
        expect(started.authUrl).toContain("code_challenge_method=S256");

        const connectedSnap = yield* gapp.handleOAuthCallback({
          code: "auth-code-1",
          state: started.state,
        });
        expect(connectedSnap.accounts).toHaveLength(1);
        expect(connectedSnap.accounts[0]!.email).toBe("alice@example.com");
        expect(connectedSnap.accounts[0]!.hasRefreshToken).toBe(true);

        // Verify persisted JSON file does NOT contain raw access/refresh/client secrets.
        const rawDisk = yield* fs.readFileString(path.join(dir, "openbot-google-apps-v1.json"));
        expect(rawDisk).not.toContain("ya29.super-secret-access");
        expect(rawDisk).not.toContain("1//super-secret-refresh");
        expect(rawDisk).not.toContain("top-secret-client-secret");

        // Enforce per-agent permissions
        yield* gapp.action({
          _tag: "setAgentPolicy",
          agentId: "bot-readonly",
          enabled: true,
          apps: {
            gmail: "read",
            calendar: "none",
            drive: "none",
            docs: "read",
            sheets: "none",
            slides: "none",
          },
          dailyLimit: 10,
        });
        const deniedWrite = yield* gapp.take({
          app: "gmail",
          calls: 1,
          agentId: "bot-readonly",
          permission: "write",
        });
        expect(deniedWrite.allowed).toBe(false);
        expect(deniedWrite.refusalMessage).toContain("write permission");

        // Enforce monthly limit & return stopCard metadata
        yield* gapp.action({ _tag: "setLimit", limitCredits: 0 });
        yield* gapp.action({ _tag: "setDailyLimit", dailyLimit: 10_000 });
        const exceeded = yield* gapp.take({
          app: "gmail",
          calls: GOOGLE_APPS_FREE_CALLS + 1,
        });
        expect(exceeded.allowed).toBe(false);
        expect(exceeded.stopCard).not.toBeNull();
        expect(exceeded.stopCard?.stop).toBe("limit");
        expect(exceeded.stopCard?.app).toBe("gmail");

        // Raising limit clears stopped state
        const raised = yield* gapp.action({ _tag: "setLimit", limitCredits: 100 });
        expect(raised.snapshot.usage.stopped).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "exempts docs/sheets/slides from monthly 5k cap, uses Pacific 500 daily rollover, refunds 429 & recomputes paidCredits, refreshes expired gmail tokens, merges connectToken apps, and enforces Gmail draft preview + TOCTOU",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-gapp-parity-" });
        // 2026-12-20 23:30 America/Los_Angeles (PST = UTC-8 => 2026-12-21T07:30:00Z)
        let currentNow = Date.parse("2026-12-21T07:30:00.000Z");
        let apiBehavior: "ok" | "429" | "403-scope" = "ok";
        let draftMessageId = "msg-draft-1";
        const stopCards: Array<{ stop: string; app: string }> = [];

        const fakeFetch: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes("oauth2.googleapis.com/token")) {
            return new Response(
              JSON.stringify({ access_token: "ya29.refreshed-token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes("/drafts/d-1?format=full")) {
            return new Response(
              JSON.stringify({
                id: "d-1",
                message: {
                  id: draftMessageId,
                  payload: {
                    headers: [
                      { name: "From", value: "alice@example.com" },
                      { name: "To", value: "bob@example.com" },
                      { name: "Subject", value: "Q4 Review" },
                    ],
                    parts: [
                      {
                        mimeType: "text/plain",
                        body: {
                          data: Buffer.from("Plain text body differs from HTML").toString(
                            "base64url",
                          ),
                        },
                      },
                      {
                        mimeType: "text/html",
                        body: {
                          data: Buffer.from("<p>Hello <b>Bob</b></p>").toString("base64url"),
                        },
                      },
                      { filename: "deck.pdf", body: { attachmentId: "a1" } },
                    ],
                  },
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes("/drafts/d-1?format=minimal")) {
            return new Response(JSON.stringify({ id: "d-1", message: { id: draftMessageId } }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("/drafts/send")) {
            return new Response(JSON.stringify({ id: "sent-1", threadId: "thr-1" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (apiBehavior === "429") {
            return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
              status: 429,
            });
          }
          if (apiBehavior === "403-scope") {
            return new Response(
              JSON.stringify({ error: { message: "Request had insufficient_scope" } }),
              { status: 403 },
            );
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        };

        const gapp = yield* makeBotGoogleApps(dir, () => {}, {
          httpFetch: fakeFetch,
          now: () => currentNow,
          onStopCard: (card) => {
            stopCards.push({ stop: card.stop, app: card.app });
          },
        }).pipe(Effect.provide(makeSecretLayer(dir)));

        // Default daily limit is 500 and dayKey is America/Los_Angeles (still 2026-12-20 at 07:30Z).
        expect(gapp.usage().dailyLimit).toBe(500);
        expect(gapp.usage().dailyDay).toBe("2026-12-20");

        // gmail/calendar/drive are governed by the 5,000 monthly allowance, NOT the 500/day Docs/Sheets/Slides cap!
        yield* gapp.action({ _tag: "setLimit", limitCredits: 0 });
        const gmailOver500 = yield* gapp.take({ app: "gmail", calls: 600 });
        expect(gmailOver500.allowed).toBe(true);
        expect(gapp.usage().dailyUsed).toBe(0);
        expect(gapp.usage().calls.gmail).toBe(600);

        // docs/sheets/slides hit the 500/day limit -> stopped is "limit", stopCard emitted, then resets next Pacific day!
        const hitDaily = yield* gapp.take({ app: "docs", calls: 501 });
        expect(hitDaily.allowed).toBe(false);
        expect(gapp.usage().stopped).toBe("limit");
        expect(stopCards).toEqual([{ stop: "limit", app: "docs" }]);

        // Advance 1 hour past midnight Pacific (2026-12-21T08:30:00Z = 00:30 PST) -> daily stop resets!
        currentNow = Date.parse("2026-12-21T08:30:00.000Z");
        expect(gapp.usage().dailyDay).toBe("2026-12-21");
        expect(gapp.usage().stopped).toBeNull();

        // docs/sheets/slides are exempt from the 5,000 monthly allowance!
        yield* gapp.action({ _tag: "setDailyLimit", dailyLimit: 20_000 });
        yield* gapp.action({ _tag: "setLimit", limitCredits: 0 });
        const docsOk = yield* gapp.take({ app: "docs", calls: GOOGLE_APPS_FREE_CALLS + 100 });
        expect(docsOk.allowed).toBe(true);
        expect(gapp.usage().paidCredits).toBe(0);

        // connectToken merges apps instead of overwriting, and persists OAuth secret for startup redaction!
        yield* gapp.action({
          _tag: "setOAuthConfig",
          clientId: "cid-1",
          clientSecret: "gapp-client-secret-99999",
        });
        yield* gapp.action({
          _tag: "connectToken",
          email: "alice@example.com",
          accessToken: "ya29.tok1-persisted-secret",
          refreshToken: "1//ref1-persisted-secret",
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(currentNow - 60_000)),
          apps: ["gmail"],
        });
        yield* gapp.action({
          _tag: "connectToken",
          email: "alice@example.com",
          accessToken: "ya29.tok2-persisted-secret",
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(currentNow - 60_000)),
          apps: ["calendar"],
        });
        expect([...(gapp.snapshot().accounts[0]?.apps ?? [])].sort()).toEqual([
          "calendar",
          "gmail",
        ]);

        // Reload from disk registers persisted clientSecret & account tokens for redaction immediately.
        yield* makeBotGoogleApps(dir, () => {}, {
          httpFetch: fakeFetch,
          now: () => currentNow,
        }).pipe(Effect.provide(makeSecretLayer(dir)));
        expect(redactSecrets("leak gapp-client-secret-99999")).not.toContain(
          "gapp-client-secret-99999",
        );
        expect(redactSecrets("leak ya29.tok2-persisted-secret")).not.toContain(
          "ya29.tok2-persisted-secret",
        );

        // gmailTokensForAgent refreshes expired tokens instead of skipping them.
        const tokens = yield* gapp.gmailTokensForAgent("bot-1");
        expect(tokens).toHaveLength(1);
        expect(tokens[0]?.token).toBe("ya29.refreshed-token");

        // HTTP 429 refunds quota AND recomputes paidCredits!
        yield* gapp.action({ _tag: "resetUsage" });
        yield* gapp.action({ _tag: "setLimit", limitCredits: 100 });
        yield* gapp.take({ app: "gmail", calls: GOOGLE_APPS_FREE_CALLS });
        apiBehavior = "429";
        const rateLimited = yield* gapp.googleApiRequest({
          app: "gmail",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/threads",
          calls: 10,
        });
        expect(rateLimited.ok).toBe(false);
        expect(gapp.usage().calls.gmail).toBe(GOOGLE_APPS_FREE_CALLS);
        expect(gapp.usage().paidCredits).toBe(0);

        // 403 insufficient_scope surfaces insufficientScope: true.
        apiBehavior = "403-scope";
        const scopeErr = yield* gapp.googleApiRequest({
          app: "gmail",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/threads",
          calls: 1,
        });
        expect(scopeErr.ok).toBe(false);
        if (!scopeErr.ok) {
          expect(scopeErr.insufficientScope).toBe(true);
          expect(scopeErr.error).toContain("insufficient_scope");
        }

        // Gmail draft invalid draftId rejection + full preview (incl. differing textBody) + TOCTOU check.
        apiBehavior = "ok";
        const badDraftId = yield* Effect.exit(gapp.findGmailDraft({ draftId: ".." }));
        expect(badDraftId._tag).toBe("Failure");
        const preview = yield* gapp.findGmailDraft({ draftId: "d-1" });
        expect(preview).toMatchObject({
          draftId: "d-1",
          messageId: "msg-draft-1",
          to: "bob@example.com",
          subject: "Q4 Review",
          body: "Hello Bob",
          textBody: "Plain text body differs from HTML",
          attachments: ["deck.pdf"],
        });
        // Mutating draft messageId before send triggers TOCTOU refusal!
        draftMessageId = "msg-draft-mutated";
        const toctouExit = yield* Effect.exit(gapp.sendGmailDraft({ draft: preview! }));
        expect(toctouExit._tag).toBe("Failure");
        // Matching messageId sends cleanly!
        draftMessageId = "msg-draft-1";
        const sent = yield* gapp.sendGmailDraft({ draft: preview! });
        expect(sent).toEqual({
          ok: true,
          messageId: "sent-1",
          threadId: "thr-1",
          accountId: preview!.accountId,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "supports Google Docs v1, Google Sheets v4, and Google Slides v1 with OAuth scopes and per-agent policies",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-gapp-office-" });
        const requests: Array<{
          readonly method: string;
          readonly url: string;
          readonly body: string;
        }> = [];
        const fakeFetch: typeof fetch = async (input, init) => {
          const url = String(input);
          const method = init?.method ?? "GET";
          const body = typeof init?.body === "string" ? init.body : "";
          requests.push({ method, url, body });
          if (url.includes("docs.googleapis.com/v1/documents/doc-1:batchUpdate")) {
            return new Response(JSON.stringify({ documentId: "doc-1", replies: [{}] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.endsWith("docs.googleapis.com/v1/documents") && method === "POST") {
            return new Response(JSON.stringify({ documentId: "doc-new", title: "Spec" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("docs.googleapis.com/v1/documents/doc-1")) {
            return new Response(JSON.stringify({ documentId: "doc-1", title: "Existing Doc" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("sheets.googleapis.com/v4/spreadsheets/sheet-1/values/")) {
            return new Response(
              JSON.stringify({
                range: "Sheet1!A1:B2",
                values: [
                  ["Name", "Score"],
                  ["Ada", 99],
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.endsWith("sheets.googleapis.com/v4/spreadsheets") && method === "POST") {
            return new Response(JSON.stringify({ spreadsheetId: "sheet-new" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("sheets.googleapis.com/v4/spreadsheets/sheet-1")) {
            return new Response(
              JSON.stringify({ spreadsheetId: "sheet-1", properties: { title: "Budget" } }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes("slides.googleapis.com/v1/presentations/pres-1:batchUpdate")) {
            return new Response(JSON.stringify({ presentationId: "pres-1", replies: [{}] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.endsWith("slides.googleapis.com/v1/presentations") && method === "POST") {
            return new Response(JSON.stringify({ presentationId: "pres-new", title: "Deck" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("slides.googleapis.com/v1/presentations/pres-1")) {
            return new Response(JSON.stringify({ presentationId: "pres-1", title: "Q4 Deck" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
        };

        const gapp = yield* makeBotGoogleApps(dir, () => {}, { httpFetch: fakeFetch }).pipe(
          Effect.provide(makeSecretLayer(dir)),
        );
        yield* gapp.action({
          _tag: "setOAuthConfig",
          clientId: "cid-office",
        });
        const started = yield* gapp.action({
          _tag: "startOAuth",
          apps: ["docs", "sheets", "slides"],
        });
        expect(started._tag).toBe("oauthStarted");
        if (started._tag !== "oauthStarted") return;
        const scopeParam = new URL(started.authUrl).searchParams.get("scope") ?? "";
        expect(scopeParam).toContain("https://www.googleapis.com/auth/documents");
        expect(scopeParam).toContain("https://www.googleapis.com/auth/spreadsheets");
        expect(scopeParam).toContain("https://www.googleapis.com/auth/presentations");

        yield* gapp.action({
          _tag: "connectToken",
          email: "office@example.com",
          accessToken: "ya29.office-token",
          apps: ["docs", "sheets", "slides"],
        });

        yield* gapp.action({
          _tag: "setAgentPolicy",
          agentId: "bot-writer",
          enabled: true,
          apps: {
            gmail: "none",
            calendar: "none",
            drive: "none",
            docs: "write",
            sheets: "write",
            slides: "read",
          },
        });

        const docGet = yield* gapp.docsGetDocument({ documentId: "doc-1", agentId: "bot-writer" });
        expect(docGet.ok).toBe(true);
        const docCreate = yield* gapp.docsCreateDocument({ title: "Spec", agentId: "bot-writer" });
        expect(docCreate.ok).toBe(true);
        const docAppend = yield* gapp.docsAppendDocument({
          documentId: "doc-1",
          text: "Appended paragraph\n",
          agentId: "bot-writer",
        });
        expect(docAppend.ok).toBe(true);
        const docBatch = yield* gapp.docsBatchUpdate({
          documentId: "doc-1",
          requests: [{ replaceAllText: { containsText: { text: "a" }, replaceText: "b" } }],
          agentId: "bot-writer",
        });
        expect(docBatch.ok).toBe(true);

        const sheetGet = yield* gapp.sheetsGetSpreadsheet({
          spreadsheetId: "sheet-1",
          ranges: ["Sheet1!A1:B2"],
          includeGridData: false,
          agentId: "bot-writer",
        });
        expect(sheetGet.ok).toBe(true);
        const sheetRead = yield* gapp.sheetsReadRange({
          spreadsheetId: "sheet-1",
          range: "Sheet1!A1:B2",
          agentId: "bot-writer",
        });
        expect(sheetRead.ok).toBe(true);
        const sheetWrite = yield* gapp.sheetsWriteRange({
          spreadsheetId: "sheet-1",
          range: "Sheet1!A1:B1",
          values: [["Header1", "Header2"]],
          agentId: "bot-writer",
        });
        expect(sheetWrite.ok).toBe(true);
        const sheetAppend = yield* gapp.sheetsAppendRows({
          spreadsheetId: "sheet-1",
          range: "Sheet1!A:B",
          values: [["Bob", 88]],
          agentId: "bot-writer",
        });
        expect(sheetAppend.ok).toBe(true);
        const sheetCreate = yield* gapp.sheetsCreateSpreadsheet({
          title: "Metrics",
          sheets: ["Summary"],
          agentId: "bot-writer",
        });
        expect(sheetCreate.ok).toBe(true);

        const slidesGet = yield* gapp.slidesGetPresentation({
          presentationId: "pres-1",
          agentId: "bot-writer",
        });
        expect(slidesGet.ok).toBe(true);
        // bot-writer only has read permission on slides, so create/batchUpdate must be denied
        const slidesDenied = yield* gapp.slidesCreatePresentation({
          title: "Deck",
          agentId: "bot-writer",
        });
        expect(slidesDenied.ok).toBe(false);
        if (!slidesDenied.ok) {
          expect(slidesDenied.error).toContain("write permission for Google slides");
        }

        // Without agent policy restriction, slides create & batchUpdate succeed
        const slidesCreated = yield* gapp.slidesCreatePresentation({ title: "Deck" });
        expect(slidesCreated.ok).toBe(true);
        const slidesBatch = yield* gapp.slidesBatchUpdate({
          presentationId: "pres-1",
          requests: [{ createSlide: { objectId: "slide-2" } }],
        });
        expect(slidesBatch.ok).toBe(true);

        const usage = gapp.usage();
        expect(usage.calls.docs).toBe(4);
        expect(usage.calls.sheets).toBe(5);
        expect(usage.calls.slides).toBe(3);
        expect(requests.some((r) => r.method === "PUT" && r.url.includes("values/Sheet1"))).toBe(
          true,
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("BotSideQuestion & BotApprovalAutomation & BotQueueControls", () => {
  it.effect("builds side-question prompt without mutating thread history", () =>
    Effect.sync(() => {
      const transcript = chatTranscript({ name: "Scout" }, [
        { author: "user", senderName: "Alice", text: "Check deployment status" },
        { author: "assistant", text: "commentary", itemType: "commentary" },
        { author: "assistant", text: "Deploy v42 is healthy." },
      ]);
      expect(transcript).toEqual([
        { from: "Alice", text: "Check deployment status" },
        { from: "Scout", text: "Deploy v42 is healthy." },
      ]);
      const prompt = sideQuestionPrompt(
        { name: "Scout", title: "Ops Engineer" },
        [{ author: "user", senderName: "Alice", text: "Check deploy" }],
        { question: "Which version was deployed?" },
      );
      expect(prompt).toContain("<side_question>");
      expect(prompt).toContain("Which version was deployed?");
    }),
  );

  it.effect(
    "persists approval automation rules and evaluates plan continuation + finish check",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-approval-" });
        const store = yield* makeBotApprovalAutomation(
          dir,
          () => ["bot-a", "bot-b"],
          () => {},
        );
        // Fresh installs default to defaultAutoApprove: true (1:1 with OpenBot).
        expect(store.snapshot().defaultAutoApprove).toBe(true);
        expect(store.autoApproves("bot-a")).toBe(true);
        yield* store.action({ _tag: "setAgent", agentId: "bot-a", autoApprove: false });
        expect(store.autoApproves("bot-a")).toBe(false);
        expect(store.autoApproves("bot-b")).toBe(true);

        // Reload from disk
        const reloaded = yield* makeBotApprovalAutomation(
          dir,
          () => ["bot-a", "bot-b"],
          () => {},
        );
        expect(reloaded.snapshot().defaultAutoApprove).toBe(true);
        expect(reloaded.autoApproves("bot-a")).toBe(false);
        expect(reloaded.autoApproves("bot-b")).toBe(true);

        // PlanContinuation + FinishCheck helpers + state answers that must not continue
        expect(stoppedBeforeNextStep("Let me now check the build logs.")).toBe(true);
        expect(stoppedBeforeNextStep("I'm running the tests.")).toBe(true);
        expect(stoppedBeforeNextStep("Estou rodando os testes agora.")).toBe(true);
        expect(stoppedBeforeNextStep("I'm running as the ubuntu user.")).toBe(false);
        expect(stoppedBeforeNextStep("I'm running on Claude Opus 5.5.")).toBe(false);
        expect(stoppedBeforeNextStep("Estou rodando como o usuário ubuntu.")).toBe(false);
        expect(stoppedBeforeNextStep("Já respondi: estou rodando no servidor Linux.")).toBe(false);
        expect(waitsForUser("Which environment should I deploy to?")).toBe(true);
        expect(
          finishCheckGap({ verdict: "continue", missing: "Run unit tests after editing." }),
        ).toBe("Run unit tests after editing.");
        expect(namesRoutineOnlyTool("Call routine_no_update to skip.")).toBe(true);

        const cont = new PlanContinuation(2);
        const step1 = cont.consider({
          agentId: "bot-a",
          taskId: null,
          deliveryIds: ["chain-1"],
          plan: null,
          answer: "Updated file A.",
          finishCheck: "allowed",
          worked: true,
          origin: "chain-1",
          request: "Update files A and B",
        });
        expect(step1).toEqual({ kind: "check", continuations: 0, earlierGaps: [] });
        expect(cont.chainRequest("bot-a", null)).toBe("Update files A and B");
        const next1 = cont.afterFinishCheck("bot-a", null, "Update file B as well.");
        expect(next1).toMatchObject({ kind: "finishCheck", current: 1, limit: 2 });
        expect(cont.claimPrompt("bot-a", null, "chain-1")).toContain("Automatic continuation");
        // Turn 2 with the same chain ID preserves earlierGaps and original request.
        const step2 = cont.consider({
          agentId: "bot-a",
          taskId: null,
          deliveryIds: ["chain-1"],
          plan: null,
          answer: "Still working on B.",
          finishCheck: "allowed",
          worked: true,
          origin: "chain-1",
          request: "Automatic continuation (1/2)...",
        });
        expect(step2).toEqual({
          kind: "check",
          continuations: 1,
          earlierGaps: ["Update file B as well."],
        });
        expect(cont.chainRequest("bot-a", null)).toBe("Update files A and B");
        // Open plan steps must NOT auto-continue over a clarifying question to the user.
        const planWithQuestion = {
          explanation: null,
          steps: [{ text: "Run database migration", status: "in_progress" as const }],
        };
        expect(
          cont.consider({
            agentId: "bot-b",
            taskId: "thread-q",
            deliveryIds: ["q-1"],
            plan: planWithQuestion,
            answer: "Which database should I target?",
            finishCheck: "no",
            worked: false,
            origin: "q-1",
          }),
        ).toBeNull();
        expect(
          cont.consider({
            agentId: "bot-b",
            taskId: "thread-q",
            deliveryIds: ["q-2"],
            plan: planWithQuestion,
            answer: "Which database should I target?",
            finishCheck: "allowed",
            worked: true,
            origin: "q-2",
          }),
        ).toEqual({ kind: "check", continuations: 0, earlierGaps: [] });
        expect(
          finishCheckPrompt({
            request: ["Fix tests"],
            context: [],
            steps: [],
            plan: null,
            answer: "Done",
            continuations: 0,
          }),
        ).toContain("OpenBot finish check");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("edits, reorders, cancels, and promotes queued deliveries to independent tasks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-queue-" });
      const db = new OpenBotDatabase(dir);
      yield* db.initialize();
      const mailbox = new MailboxStore(db);
      const enqueuedAttachments: Array<readonly string[]> = [];
      const tasks = yield* makeBotAgentTasks(db, {
        changed: () => {},
        agentExists: () => true,
        readSourceThreadMessages: () => Effect.succeed([]),
        enqueueTurn: (input) =>
          Effect.gen(function* () {
            enqueuedAttachments.push([...input.attachmentDraftIds]);
            const receipt = yield* mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [input.agentId],
              text: input.text,
              draftIds: [...input.attachmentDraftIds],
              taskId: input.taskId,
            });
            return {
              ...(receipt.deliveries[0]?.id ? { deliveryId: receipt.deliveries[0].id } : {}),
              messageId: receipt.messageId,
            };
          }).pipe(Effect.orElseSucceed(() => ({}))),
        stopTurn: () => Effect.void,
      });
      const drained: string[] = [];
      const controls = yield* makeBotQueueControls({
        database: db,
        mailbox,
        agentTasks: tasks,
        isChannelDelivery: () => false,
        scheduleDrain: (agentId) => {
          drained.push(agentId);
        },
        steerRunningTurn: () => Effect.succeed("accepted"),
        changed: () => {},
      });

      const r1 = yield* mailbox.enqueue({
        sender: { kind: "user" },
        recipientAgentIds: ["bot-1"],
        text: "First task",
      });
      const attachedFilePath = `${dir}/spec.txt`;
      yield* fs.writeFileString(attachedFilePath, "Spec contents");
      const r2 = yield* mailbox.enqueue({
        sender: { kind: "user" },
        recipientAgentIds: ["bot-1"],
        text: "Second task",
        managedAttachments: [
          {
            id: "att-promoted-1",
            name: "spec.txt",
            mimeType: "text/plain",
            size: 13,
            kind: "file",
            previewKind: "text",
            previewUrl: null,
            path: attachedFilePath,
          },
        ],
      });
      const d1 = r1.deliveries[0]!.id;
      const d2 = r2.deliveries[0]!.id;

      // Begin edit holds delivery
      const editing = yield* controls.action({
        _tag: "beginEdit",
        agentId: "bot-1",
        deliveryId: d1,
        editId: "e-1",
      });
      expect(controls.isEditing(d1)).toBe(true);
      expect(editing._tag).toBe("snapshot");

      // Save edit updates text and releases hold
      const saved = yield* controls.action({
        _tag: "saveEdit",
        agentId: "bot-1",
        deliveryId: d1,
        editId: "e-1",
        text: "First task (updated)",
      });
      expect(controls.isEditing(d1)).toBe(false);
      expect(saved.snapshot.deliveries.find((d) => d.deliveryId === d1)?.text).toBe(
        "First task (updated)",
      );

      // Reorder
      yield* controls.action({
        _tag: "reorder",
        agentId: "bot-1",
        deliveryIds: [d2, d1],
      });
      expect(mailbox.queuedDeliveryIds("bot-1")).toEqual([d2, d1]);

      // Promote d2 to independent task and preserve managedAttachments (BE-34).
      const promoted = yield* controls.action({
        _tag: "promoteToTask",
        agentId: "bot-1",
        deliveryId: d2,
      });
      expect(promoted._tag).toBe("promoted");
      if (promoted._tag === "promoted") {
        expect(enqueuedAttachments).toEqual([["att-promoted-1"]]);
        const taskMsgs = tasks.messages(promoted.taskId);
        expect(taskMsgs[0]?.attachmentIds).toEqual(["att-promoted-1"]);
        const promotedDeliveryId = tasks.latestDelivery(promoted.taskId)?.deliveryId;
        expect(promotedDeliveryId).toBeDefined();
        const promotedCtx = promotedDeliveryId ? mailbox.getDelivery(promotedDeliveryId) : null;
        expect(promotedCtx?.managedAttachments.map((a) => a.id)).toEqual(["att-promoted-1"]);
        expect(promotedCtx?.delivery.attachments.map((a) => a.id)).toEqual(["att-promoted-1"]);
        // Cancel the newly created task delivery so the remainder of the test asserts only d1.
        if (promotedDeliveryId) {
          yield* mailbox.cancel("bot-1", promotedDeliveryId);
        }
      }
      expect(mailbox.queuedDeliveryIds("bot-1")).toEqual([d1]);

      // Edit hold expires automatically after 60s and triggers drain
      const drainsBeforeHold = drained.length;
      yield* controls.action({
        _tag: "beginEdit",
        agentId: "bot-1",
        deliveryId: d1,
        editId: "e-timeout",
      });
      expect(controls.isEditing(d1)).toBe(true);
      yield* TestClock.adjust("61 seconds");
      expect(controls.isEditing(d1)).toBe(false);
      expect(drained.length).toBeGreaterThan(drainsBeforeHold);

      // Cancel d1
      yield* controls.action({ _tag: "cancel", agentId: "bot-1", deliveryId: d1 });
      expect(mailbox.queuedDeliveryIds("bot-1")).toEqual([]);
      db.close();
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
    ),
  );
});

describe("BotClientBrowser & BotMobileDeviceBridge", () => {
  it.effect("registers Chrome presence and round-trips pending browser commands", () =>
    Effect.gen(function* () {
      const browser = yield* makeBotClientBrowser(() => {}, { commandMs: 5_000 });
      yield* browser.action({
        _tag: "setPresence",
        sessionId: "chrome-sess-1",
        sharing: true,
        tabs: [{ id: "tab-42", title: "Example", url: "https://example.com", active: true }],
      });
      const tabs = browser.sharedTabs();
      expect(tabs).toHaveLength(1);
      expect(tabs[0]!.id).toContain("chrome:");

      const fiber = yield* Effect.forkChild(
        browser.requestCommand({
          agentId: "bot-1",
          agentName: "Scout",
          command: { kind: "snapshot", tabId: "tab-42" },
        }),
      );
      yield* Effect.yieldNow;

      const polled = yield* browser.action({
        _tag: "pollPendingCommands",
        sessionId: "chrome-sess-1",
      });
      expect(polled._tag).toBe("pendingCommands");
      if (polled._tag !== "pendingCommands") return;
      expect(polled.commands).toHaveLength(1);

      const submitted = yield* browser.action({
        _tag: "submitCommandResult",
        requestId: polled.commands[0]!.requestId,
        sessionId: "chrome-sess-1",
        ok: true,
        result: { text: "Page Snapshot OK" },
      });
      expect(submitted._tag).toBe("commandResultAccepted");

      const result = yield* Fiber.join(fiber);
      expect(result.text).toBe("Page Snapshot OK");
      yield* browser.close();
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("queues mobile location/health requests and issues one-time install tokens", () =>
    Effect.gen(function* () {
      const bridge = yield* makeBotMobileDeviceBridge(() => {});

      // Validate health read/write guards (1:1 with OpenBot contracts/health.ts: 400d, 120 values, read-only blocking, ranges, intervals, workouts)
      const fixedNow = Date.parse("2026-06-01T12:00:00Z");
      expect(
        validateHealthReadSpec(
          {
            types: ["steps"],
            startDate: "2024-01-01T00:00:00Z",
            endDate: "2026-06-01T00:00:00Z",
          },
          fixedNow,
        ),
      ).toContain("400 days");
      expect(
        validateHealthReadSpec(
          {
            types: ["steps", "steps"],
            startDate: "2026-05-01T00:00:00Z",
            endDate: "2026-05-10T00:00:00Z",
          },
          fixedNow,
        ),
      ).toContain("must not repeat");
      expect(
        prepareHealthReadRequest(
          {
            types: ["steps", "workouts"],
            start: "2025-07-01T00:00:00Z",
            end: "2026-06-01T00:00:00Z",
            interval: "month",
          },
          fixedNow,
        ).ok,
      ).toBe(true);
      expect(
        validateHealthWriteSpec(
          {
            samples: [{ type: "steps", value: -5, startDate: "2026-05-01T10:00:00Z" }],
          },
          fixedNow,
        ),
      ).toContain("1 to 100000");
      expect(
        prepareHealthWriteRequest(
          {
            entries: [
              // Read-only metric must be blocked
              { type: "restingHeartRate" as never, value: 60, start: "2026-05-01T10:00:00Z" },
            ],
          },
          fixedNow,
        ).ok,
      ).toBe(false);
      // Sleep/mindfulMinutes intervals and workouts succeed without numeric value
      const preparedWrite = prepareHealthWriteRequest(
        {
          entries: [
            { type: "sleep", start: "2026-05-31T23:00:00Z", end: "2026-06-01T07:00:00Z" },
            {
              type: "workouts",
              activity: "running",
              start: "2026-06-01T08:00:00Z",
              end: "2026-06-01T08:45:00Z",
              energyKcal: 420,
              distanceMeters: 7500,
            },
          ],
        },
        fixedNow,
      );
      expect(preparedWrite.ok).toBe(true);
      // Future timestamps (>5m) rejected
      expect(
        prepareHealthWriteRequest(
          {
            entries: [{ type: "steps", value: 100, start: "2026-06-01T13:00:00Z" }],
          },
          fixedNow,
        ).ok,
      ).toBe(false);
      expect(parseHostedServerName("abc")).toBeNull();
      expect(parseHostedServerName("prod-server-1")).toBe("prod-server-1");

      // Enqueue location request with viewer scoping & payload validation
      const locFiber = yield* Effect.forkChild(
        bridge.enqueueRequest({
          kind: "location",
          agentId: "bot-1",
          agentName: "Scout",
          viewerId: "member-alice",
          turnId: "turn-loc-1",
          reason: "Find nearby coffee shops",
          timeoutMs: 5_000,
        }),
      );
      yield* Effect.yieldNow;
      expect(bridge.snapshot({ id: "member-bob" }).pendingRequests).toHaveLength(0);
      const pending = bridge.snapshot({ id: "member-alice" }).pendingRequests;
      expect(pending).toHaveLength(1);
      // Other viewer cannot answer Alice's request
      const wrongViewer = yield* Effect.exit(
        bridge.action(
          {
            _tag: "respond",
            requestId: pending[0]!.requestId,
            status: "shared",
            location: { latitude: 37.7749, longitude: -122.4194, accuracyMeters: 15 },
          },
          { id: "member-bob" },
        ),
      );
      expect(wrongViewer._tag).toBe("Failure");
      // Out-of-bounds coordinates rejected
      const badCoords = yield* Effect.exit(
        bridge.action(
          {
            _tag: "respond",
            requestId: pending[0]!.requestId,
            status: "shared",
            location: { latitude: 95, longitude: 0 },
          },
          { id: "member-alice" },
        ),
      );
      expect(badCoords._tag).toBe("Failure");
      yield* bridge.action(
        {
          _tag: "respond",
          requestId: pending[0]!.requestId,
          status: "shared",
          location: { latitude: 37.7749, longitude: -122.4194, accuracyMeters: 15 },
        },
        { id: "member-alice" },
      );
      const locOutcome = yield* Fiber.join(locFiber);
      expect(locOutcome).toMatchObject({
        status: "shared",
        latitude: 37.7749,
        longitude: -122.4194,
        next: LOCATION_USE,
        location: { latitude: 37.7749, longitude: -122.4194 },
      });

      // Health read decodes HealthReadAnswer and includes HEALTH_READ_USE guidance
      const preparedRead = prepareHealthReadRequest(
        {
          types: ["steps", "workouts"],
          start: "2026-05-30T00:00:00Z",
          end: "2026-06-01T00:00:00Z",
          interval: "day",
        },
        fixedNow,
      );
      expect(preparedRead.ok).toBe(true);
      if (preparedRead.ok) {
        const readFiber = yield* Effect.forkChild(
          bridge.enqueueRequest({
            kind: "health_read",
            agentId: "bot-1",
            agentName: "Scout",
            turnId: "turn-health-read",
            reason: "Check daily steps",
            healthRead: preparedRead.spec,
            healthReadRequest: preparedRead.request,
          }),
        );
        yield* Effect.yieldNow;
        const readReq = bridge.snapshot().pendingRequests[0]!;
        yield* bridge.action({
          _tag: "respond",
          requestId: readReq.requestId,
          status: "shared",
          healthData: encodeHealthReadAnswer({
            timeZone: "America/Los_Angeles",
            buckets: ["2026-05-31"],
            totals: { steps: [8420] },
            ranges: {},
            latest: {},
            workouts: [],
          }),
        });
        const readOutcome = yield* Fiber.join(readFiber);
        expect(readOutcome).toMatchObject({
          status: "shared",
          timeZone: "America/Los_Angeles",
          noData: ["workouts"],
          next: HEALTH_READ_USE,
        });
      }

      // Health write returns per-entry statuses + turn-bound cancellation works
      if (preparedWrite.ok) {
        const writeFiber = yield* Effect.forkChild(
          bridge.enqueueRequest({
            kind: "health_write",
            agentId: "bot-1",
            agentName: "Scout",
            turnId: "turn-health-write",
            reason: "Log sleep and run",
            healthWrite: preparedWrite.spec,
            healthWriteRequest: preparedWrite.request,
          }),
        );
        yield* Effect.yieldNow;
        const writeReq = bridge.snapshot().pendingRequests[0]!;
        yield* bridge.action({
          _tag: "respond",
          requestId: writeReq.requestId,
          status: "saved",
          text: encodeHealthWriteAnswer({ results: ["saved", "denied"] }),
        });
        const writeOutcome = yield* Fiber.join(writeFiber);
        expect(writeOutcome).toMatchObject({
          status: "saved",
          savedCount: 1,
          entries: [
            { type: "sleep", status: "saved" },
            { type: "workouts", status: "denied" },
          ],
        });

        // Turn-bound lifetime cancels immediately on cancelForTurn
        const cancelFiber = yield* Effect.forkChild(
          bridge.enqueueRequest({
            kind: "location",
            agentId: "bot-1",
            agentName: "Scout",
            turnId: "turn-cancel-me",
            reason: "Need location",
          }),
        );
        yield* Effect.yieldNow;
        expect(bridge.snapshot().pendingRequests).toHaveLength(1);
        yield* bridge.cancelForTurn("turn-cancel-me");
        expect(yield* Fiber.join(cancelFiber)).toEqual({ status: "expired" });
      }

      // One-time server install command token can only be consumed once & uses POSIX single quotes
      const install = yield* bridge.createServerInstallCommand({
        label: "prod-vps",
        hostName: "$(whoami)'s-box",
        expiresInMinutes: 15,
      });
      expect(install.oneTime).toBe(true);
      expect(install.loopbackOnly).toBe(true);
      expect(install.warning).toContain("loopback");
      expect(install.command).toContain("/api/openbot/mobile-bridge/install");
      expect(install.command).not.toContain("get.openbot.app");
      expect(install.command).toContain("--name '$(whoami)'\\''s-box'");
      const tokenMatch = /--token\s+(\S+)/u.exec(install.command);
      expect(tokenMatch?.[1]).toBeTruthy();
      expect((yield* bridge.consumeInstallToken(tokenMatch![1]!)).valid).toBe(true);
      expect((yield* bridge.consumeInstallToken(tokenMatch![1]!)).valid).toBe(false);

      // Action createInstallCommand uses explicit remote installBaseUrl without loopback warning
      const remoteAction = yield* bridge.action({
        _tag: "createInstallCommand",
        label: "remote-vps",
        installBaseUrl: "https://tailnet.example.ts.net",
      });
      expect(remoteAction._tag).toBe("installCommand");
      if (remoteAction._tag === "installCommand") {
        expect(remoteAction.loopbackOnly).toBe(false);
        expect(remoteAction.warning).toBeUndefined();
        expect(remoteAction.installBaseUrl).toBe("https://tailnet.example.ts.net");
        expect(remoteAction.command).toContain(
          "'https://tailnet.example.ts.net/api/openbot/mobile-bridge/install'",
        );
      }

      // Dynamic resolveOrigin is respected by Google Apps and Outlook startOAuth instead of hardcoded localhost:3773
      const fs = yield* FileSystem.FileSystem;
      const googleDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-google-origin-" });
      const google = yield* makeBotGoogleApps(googleDir, () => {}, {
        resolveOrigin: () => Effect.succeed("https://relay.example.test/"),
      }).pipe(Effect.provide(makeSecretLayer(googleDir)));
      yield* google.action({ _tag: "setOAuthConfig", clientId: "google-client-123" });
      const googleStart = yield* google.action({ _tag: "startOAuth", apps: ["gmail"] });
      expect(googleStart._tag).toBe("oauthStarted");
      if (googleStart._tag === "oauthStarted") {
        expect(googleStart.redirectUri).toBe(
          "https://relay.example.test/api/openbot/google-apps/oauth/callback",
        );
      }

      const outlook = yield* makeBotOutlook(googleDir, () => {}, {
        resolveOrigin: () => Effect.succeed("https://tailnet.example.ts.net"),
      }).pipe(Effect.provide(makeSecretLayer(googleDir)));
      const outlookStart = yield* outlook.action({ _tag: "startOAuth", apps: ["mail"] });
      expect(outlookStart._tag).toBe("oauthStarted");
      if (outlookStart._tag === "oauthStarted") {
        expect(outlookStart.redirectUri).toBe(
          "https://tailnet.example.ts.net/api/openbot/outlook/oauth/callback",
        );
      }

      yield* bridge.close();
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
    ),
  );

  it.effect(
    "persists mobile install tokens across restarts and generates install script for configured origin",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-install-tok-" });
          const envLayer = makeSecretLayer(dir);

          const rawToken = yield* Effect.gen(function* () {
            const bridge1 = yield* makeBotMobileDeviceBridge(() => {}, {
              stateDir: dir,
              installBaseUrl: "https://buding.example.test",
            });
            const issued = yield* bridge1.createServerInstallCommand({
              label: "edge-node",
              hostName: "edge-1",
              expiresInMinutes: 15,
            });
            expect(issued.command).toContain(
              "'https://buding.example.test/api/openbot/mobile-bridge/install'",
            );
            const script = bridge1.renderInstallScript();
            expect(script).toContain(
              "https://buding.example.test/api/openbot/mobile-bridge/install/redeem",
            );
            const match = /--token\s+(\S+)/u.exec(issued.command);
            expect(match?.[1]).toBeTruthy();
            yield* bridge1.close();
            return match![1]!;
          }).pipe(Effect.provide(envLayer));

          // Simulate restart with a fresh BotMobileDeviceBridge reading the same stateDir
          yield* Effect.gen(function* () {
            const bridge2 = yield* makeBotMobileDeviceBridge(() => {}, { stateDir: dir });
            const redeemed = yield* bridge2.consumeInstallToken(rawToken);
            expect(redeemed.valid).toBe(true);
            if (redeemed.valid) {
              expect(redeemed.label).toBe("edge-node");
              expect(redeemed.hostName).toBe("edge-1");
            }
            yield* bridge2.close();
          }).pipe(Effect.provide(envLayer));

          // A third restart confirms the consumed token stays invalidated on disk
          yield* Effect.gen(function* () {
            const bridge3 = yield* makeBotMobileDeviceBridge(() => {}, { stateDir: dir });
            expect((yield* bridge3.consumeInstallToken(rawToken)).valid).toBe(false);
            yield* bridge3.close();
          }).pipe(Effect.provide(envLayer));

          // MCP create_server_install_command tool never exposes agent-controlled installBaseUrl
          const installTool = OPENBOT_WAVE2_TOOLS.find(
            (tool) => tool.name === "create_server_install_command",
          );
          expect(installTool).toBeDefined();
          const paramFields =
            installTool && "fields" in installTool.parametersSchema
              ? Object.keys(installTool.parametersSchema.fields as Record<string, unknown>)
              : [];
          expect(paramFields).toContain("name");
          expect(paramFields).not.toContain("installBaseUrl");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("BotGoogleApps default Client ID & token broker (P0-9)", () => {
  it.effect(
    "starts OAuth out of the box with DEFAULT_GOOGLE_CLIENT_ID and exchanges tokens via broker",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-gapp-broker-" });
        const brokerRequests: Array<Record<string, unknown>> = [];
        const fakeFetch: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes("userinfo")) {
            return new Response(JSON.stringify({ email: "broker@example.com", name: "Broker" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          throw new Error(`Unexpected direct fetch to ${url}`);
        };

        const gapp = yield* makeBotGoogleApps(dir, () => {}, {
          httpFetch: fakeFetch,
          tokenBroker: async (request) => {
            brokerRequests.push(request as unknown as Record<string, unknown>);
            return new Response(
              JSON.stringify({
                access_token: "ya29.broker-access",
                refresh_token: "1//broker-refresh",
                expires_in: 3600,
                scope: "https://www.googleapis.com/auth/gmail.readonly",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          },
        }).pipe(Effect.provide(makeSecretLayer(dir)));

        // Without manual setOAuthConfig, snapshot exposes the default client ID and startOAuth succeeds.
        expect(gapp.snapshot().oauthConfig.clientId).toBe(DEFAULT_GOOGLE_CLIENT_ID);
        const started = yield* gapp.action({ _tag: "startOAuth", apps: ["gmail"] });
        expect(started._tag).toBe("oauthStarted");
        if (started._tag !== "oauthStarted") return;
        expect(started.authUrl).toContain(
          `client_id=${encodeURIComponent(DEFAULT_GOOGLE_CLIENT_ID)}`,
        );

        const connected = yield* gapp.handleOAuthCallback({
          code: "broker-code-1",
          state: started.state,
        });
        expect(brokerRequests).toHaveLength(1);
        expect(brokerRequests[0]?.grant).toBe("authorization_code");
        expect(brokerRequests[0]?.clientId).toBe(DEFAULT_GOOGLE_CLIENT_ID);
        expect(connected.accounts[0]?.email).toBe("broker@example.com");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
