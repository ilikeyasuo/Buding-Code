import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotDatabase, unzipSync, zipSync } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { makeBotAdminPolicies } from "./BotAdminPolicies.ts";
import { makeBotAgentTasks } from "./BotAgentTasks.ts";
import { makeBotArchivedThreads } from "./BotArchivedThreads.ts";
import {
  createOpenBotEmailDeepLink,
  createWebEmailDeepLink,
  makeBotEmail,
  parseEmailDeepLink,
} from "./BotEmail.ts";
import { makeBotFollowUps } from "./BotFollowUps.ts";
import { makeBotGitHub } from "./BotGitHub.ts";
import { extractGoogleMeetCode, makeBotMeet } from "./BotMeet.ts";
import { BotMemoryStore } from "./BotMemories.ts";
import { makeBotOutlook } from "./BotOutlook.ts";
import { makeBotSpreadsheet } from "./BotSpreadsheet.ts";
import { handleExternalMemoryTool, isValidLocalHindsightUrl } from "./ExternalMemory.ts";
import { runOpenBotMigrations } from "./OpenBotMigrations.ts";

const makeSecretLayer = (baseDir: string) => {
  const configLayer = ServerConfig.layerTest(baseDir, baseDir);
  return ServerSecretStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(SecureRandom.layerWebCrypto),
  );
};

const encodeText = (text: string) => new TextEncoder().encode(text);

const buildMinimalXlsx = (sheetXml: string): Uint8Array =>
  zipSync({
    "[Content_Types].xml": encodeText(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
    "_rels/.rels": encodeText(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    "xl/workbook.xml": encodeText(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    "xl/_rels/workbook.xml.rels": encodeText(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    "xl/worksheets/sheet1.xml": encodeText(sheetXml),
  });

describe("BotFollowUps", () => {
  it.effect(
    "manages follow-up items, snooze/dismiss/done/undo, watches, preferences, and assistance offers",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const db = new OpenBotDatabase(dir);
        yield* db.initialize();
        let now = Date.parse("2026-12-20T10:00:00.000Z");
        let changes = 0;

        try {
          const followUps = yield* makeBotFollowUps(db, {
            changed: () => {
              changes += 1;
            },
            listAgents: () => [{ id: "bot-1", name: "Scout" }],
            listMailboxes: () => [{ id: "mb-1", address: "me@example.com" }],
            githubAvailable: () => true,
            now: () => now,
          });

          const created = yield* followUps.action({
            _tag: "createItem",
            agentId: "bot-1",
            topic: "commitment",
            title: "Send Q4 report",
            reason: "Promised Alice in chat",
            evidence: "I will send the Q4 report today",
            dueAt: "2026-12-21",
          });
          expect(created._tag).toBe("item");
          if (created._tag !== "item") return;
          expect(created.snapshot.items).toHaveLength(1);
          expect(created.snapshot.today).toEqual([created.item.id]);

          // Snooze and verify auto-resume after time advances
          const snoozed = yield* followUps.action({
            _tag: "snoozeItem",
            id: created.item.id,
            until: "2026-12-20T14:00:00.000Z",
          });
          expect(snoozed._tag).toBe("item");
          expect(followUps.snapshot().today).toEqual([]);

          now = Date.parse("2026-12-20T15:00:00.000Z");
          const resumedSnap = followUps.snapshot();
          expect(resumedSnap.items[0]!.snoozedUntil).toBeNull();
          expect(resumedSnap.today).toEqual([created.item.id]);

          // Edit open item (clears undo previous per upstream policy.ts), then mark done & reopen
          const editedOpen = yield* followUps.action({
            _tag: "editItem",
            id: created.item.id,
            title: "Send Q4 report ASAP",
            dueAt: created.item.dueAt,
          });
          if (editedOpen._tag !== "item") return;
          expect(editedOpen.item.title).toBe("Send Q4 report ASAP");
          const undoAfterManualEdit = yield* Effect.result(
            followUps.action({
              _tag: "undoItem",
              id: created.item.id,
              updatedAt: editedOpen.item.updatedAt,
            }),
          );
          expect(undoAfterManualEdit._tag).toBe("Failure");

          const doneRes = yield* followUps.action({
            _tag: "itemAction",
            id: created.item.id,
            action: "done",
          });
          if (doneRes._tag !== "item") return;
          expect(doneRes.item.state).toBe("done");

          const reopened = yield* followUps.action({
            _tag: "itemAction",
            id: created.item.id,
            action: "reopen",
          });
          if (reopened._tag !== "item") return;
          expect(reopened.item.state).toBe("open");

          // Watch & unwatch PR
          yield* followUps.action({ _tag: "watchPull", repo: "acme/app", number: 42 });
          expect(followUps.snapshot().watches).toHaveLength(1);
          yield* followUps.action({ _tag: "unwatchPull", repo: "acme/app", number: 42 });
          expect(followUps.snapshot().watches).toHaveLength(0);
          expect(followUps.snapshot().unwatched).toEqual([{ repo: "acme/app", number: 42 }]);

          // Assistance offer lifecycle
          yield* followUps.action({
            _tag: "createAssistanceOffer",
            kind: "nextStep",
            message: "Draft follow-up email?",
            draft: "Hi Alice, here is the Q4 report.",
          });
          const offers = followUps.snapshot().assistance.offers;
          expect(offers).toHaveLength(1);
          yield* followUps.action({
            _tag: "assistanceOfferAction",
            id: offers[0]!.id,
            action: "accept",
          });
          expect(followUps.snapshot().assistance.offers).toHaveLength(0);
          expect(followUps.snapshot().assistance.ratings).toEqual([
            { kind: "nextStep", accepted: true },
          ]);

          expect(changes).toBeGreaterThan(0);
        } finally {
          db.close();
        }
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );
});

describe("BotOutlook", () => {
  it.effect("handles PKCE OAuth callback, Graph mail/calendar tools, and send approval", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const sentDrafts: string[] = [];

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/oauth2/v2.0/token")) {
          return new Response(
            JSON.stringify({
              access_token: "ms-access-token",
              refresh_token: "ms-refresh-token",
              expires_in: 3600,
            }),
            { status: 200 },
          );
        }
        if (url.includes("/me?$select=id,mail")) {
          return new Response(
            JSON.stringify({
              id: "user-1",
              mail: "alex@contoso.com",
              displayName: "Alex Rivera",
            }),
            { status: 200 },
          );
        }
        if (url.includes("/me/mailFolders?")) {
          return new Response(
            JSON.stringify({ value: [{ id: "inbox", displayName: "Inbox", unreadItemCount: 3 }] }),
            { status: 200 },
          );
        }
        if (url.endsWith("/me/messages/draft-1/send") && method === "POST") {
          sentDrafts.push("draft-1");
          return new Response(null, { status: 202 });
        }
        if (url.includes("/me/messages/draft-1")) {
          return new Response(
            JSON.stringify({
              id: "draft-1",
              changeKey: "ck-draft-1",
              conversationId: "conv-draft-1",
              isDraft: true,
              subject: "Status Update",
              toRecipients: [{ emailAddress: { address: "boss@contoso.com" } }],
              ccRecipients: [],
              bccRecipients: [],
              body: { contentType: "html", content: "<p>Everything is <b>on track</b>.</p>" },
              bodyPreview: "Everything is on track.",
              attachments: [
                { name: "summary.pdf", isInline: false },
                { name: "logo.png", isInline: true },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/me/messages/real-msg-1")) {
          return new Response(JSON.stringify({ id: "real-msg-1", isDraft: false }), {
            status: 200,
          });
        }
        if (url.includes("/me/calendarView")) {
          return new Response(JSON.stringify({ value: [{ id: "evt-1", subject: "Team Sync" }] }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      yield* Effect.gen(function* () {
        const confirmationReady = yield* Deferred.make<void>();
        let outlookRef: Effect.Success<ReturnType<typeof makeBotOutlook>> | null = null;
        const outlook = yield* makeBotOutlook(
          dir,
          () => {
            if (outlookRef && outlookRef.snapshot().pendingSendConfirmations.length > 0) {
              Deferred.doneUnsafe(confirmationReady, Exit.void);
            }
          },
          { httpFetch: mockFetch },
        );
        outlookRef = outlook;
        const started = yield* outlook.action({
          _tag: "startOAuth",
          apps: ["mail", "calendar"],
        });
        expect(started._tag).toBe("oauthStarted");
        if (started._tag !== "oauthStarted") return;
        expect(started.authUrl).toContain("login.microsoftonline.com");

        const snap = yield* outlook.handleOAuthCallback({
          code: "auth-code-123",
          state: started.state,
        });
        expect(snap.accounts).toHaveLength(1);
        expect(snap.accounts[0]!.email).toBe("alex@contoso.com");
        expect(snap.accounts[0]!.apps).toEqual(["mail", "calendar"]);

        const folders = yield* outlook.action({
          _tag: "callTool",
          app: "mail",
          tool: "list_folders",
        });
        expect(folders._tag).toBe("toolResult");
        if (folders._tag === "toolResult") {
          expect(folders.text).toContain("Inbox");
        }

        const events = yield* outlook.action({
          _tag: "callTool",
          app: "calendar",
          tool: "list_events",
          arguments: {
            startDateTime: "2026-12-20T00:00:00Z",
            endDateTime: "2026-12-21T00:00:00Z",
          },
        });
        expect(events._tag).toBe("toolResult");
        if (events._tag === "toolResult") {
          expect(events.text).toContain("Team Sync");
        }

        // Non-draft deletion must be refused
        const deleteReal = yield* Effect.exit(
          outlook.action({
            _tag: "callTool",
            app: "mail",
            tool: "delete_draft",
            arguments: { draftId: "real-msg-1" },
          }),
        );
        expect(deleteReal._tag).toBe("Failure");

        // Send draft requires approval
        const sendFiber = yield* Effect.forkChild(
          outlook.requestSendDraftApproval({
            agentId: "bot-1",
            draftId: "draft-1",
          }),
        );
        yield* Deferred.await(confirmationReady);
        const pending = outlook.snapshot().pendingSendConfirmations;
        expect(pending).toHaveLength(1);
        expect(pending[0]?.body).toBe("Everything is on track.");
        expect(pending[0]?.attachments).toEqual(["summary.pdf"]);
        expect(pending[0]?.changeKey).toBe("ck-draft-1");
        yield* outlook.action({
          _tag: "respondSendConfirmation",
          confirmationId: pending[0]!.id,
          decision: "send",
        });
        const sendOutcome = yield* Fiber.join(sendFiber);
        expect(sendOutcome).toEqual({
          sent: true,
          draftId: "draft-1",
          conversationId: "conv-draft-1",
        });
        expect(sentDrafts).toEqual(["draft-1"]);
      }).pipe(Effect.provide(makeSecretLayer(dir)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces TOCTOU changeKey re-check, OData/header/Graph safety, attendees update, attachments expand, HTML-to-text, and per-agent access",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        let currentChangeKey = "ck-v1";
        const seenRequests: Array<{
          url: string;
          method: string;
          headers: Record<string, string>;
          body?: string;
          redirect?: "error" | "follow" | "manual";
        }> = [];

        const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? "GET").toUpperCase();
          const headers = (init?.headers ?? {}) as Record<string, string>;
          seenRequests.push({
            url,
            method,
            headers,
            ...(typeof init?.body === "string" ? { body: init.body } : {}),
            ...(init?.redirect !== undefined ? { redirect: init.redirect } : {}),
          });
          if (url.includes("/me/messages/draft-toctou")) {
            return new Response(
              JSON.stringify({
                id: "draft-toctou",
                changeKey: currentChangeKey,
                conversationId: "conv-9",
                isDraft: true,
                subject: "Important",
                body: { contentType: "text", content: "Original body" },
                toRecipients: [],
                ccRecipients: [],
                bccRecipients: [],
              }),
              { status: 200 },
            );
          }
          if (url.includes("/me/messages/msg-html")) {
            return new Response(
              JSON.stringify({
                id: "msg-html",
                body: { contentType: "html", content: "<div>Hello<br>World</div>" },
                attachments: [{ id: "a1", name: "doc.pdf" }],
              }),
              { status: 200 },
            );
          }
          if (url.includes("conversationId")) {
            return new Response(
              JSON.stringify({
                value: [
                  {
                    id: "m2",
                    receivedDateTime: "2026-12-20T12:00:00Z",
                    body: { contentType: "html", content: "<p>Second</p>" },
                  },
                  {
                    id: "m1",
                    receivedDateTime: "2026-12-20T10:00:00Z",
                    body: { contentType: "html", content: "<p>First</p>" },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }) as typeof fetch;

        yield* Effect.scoped(
          Effect.gen(function* () {
            const toctouReady = yield* Deferred.make<void>();
            let outlookRef: Effect.Success<ReturnType<typeof makeBotOutlook>> | null = null;
            const outlook = yield* makeBotOutlook(
              dir,
              () => {
                if (outlookRef && outlookRef.snapshot().pendingSendConfirmations.length > 0) {
                  Deferred.doneUnsafe(toctouReady, Exit.void);
                }
              },
              { httpFetch: mockFetch },
            );
            outlookRef = outlook;
            const connected = yield* outlook.action({
              _tag: "connectToken",
              email: "sec@contoso.com",
              accessToken: "ms-tok",
              apps: ["mail", "calendar"],
            });
            const accountId =
              connected._tag === "snapshot" ? connected.snapshot.accounts[0]!.id : "";

            // 1. list_messages omits $orderby when unreadOnly/from filter is used (prevents Graph 400 InefficientFilter)
            yield* outlook.executeGraphTool({
              app: "mail",
              tool: "list_messages",
              args: { unreadOnly: true, after: "2026-12-01" },
            });
            const listUrl = seenRequests.at(-1)!.url;
            expect(listUrl).not.toContain("%24orderby");
            expect(listUrl).not.toContain("$orderby");
            expect(listUrl).toContain("2026-12-01T00%3A00%3A00Z");
            expect(seenRequests.at(-1)!.redirect).toBe("error");

            // 2. OData injection in after/before is rejected
            const badFilter = yield* Effect.exit(
              outlook.executeGraphTool({
                app: "mail",
                tool: "list_messages",
                args: { after: "2026-12-01 or 1 eq 1" },
              }),
            );
            expect(badFilter._tag).toBe("Failure");

            // 3. search_messages strips quotes/backslashes cleanly
            yield* outlook.executeGraphTool({
              app: "mail",
              tool: "search_messages",
              args: { query: 'budget "2026" \\ test' },
            });
            expect(new URL(seenRequests.at(-1)!.url).searchParams.get("$search")).toBe(
              '"budget  2026    test"',
            );

            // 4. get_message expands attachments and formats HTML -> text
            const detail = yield* outlook.executeGraphTool({
              app: "mail",
              tool: "get_message",
              args: { messageId: "msg-html" },
            });
            expect(seenRequests.at(-1)!.url).toContain("$expand=attachments");
            expect((detail.data as { body?: { content?: string } }).body?.content).toBe(
              "Hello\nWorld",
            );

            // 5. get_conversation fetches body and sorts chronologically
            const conv = yield* outlook.executeGraphTool({
              app: "mail",
              tool: "get_conversation",
              args: { conversationId: "conv-1" },
            });
            const convItems = (conv.data as { value: Array<{ id: string }> }).value;
            expect(convItems.map((m) => m.id)).toEqual(["m1", "m2"]);

            // 6. list_calendars defaults to top 50
            yield* outlook.executeGraphTool({
              app: "calendar",
              tool: "list_calendars",
              args: {},
            });
            expect(seenRequests.at(-1)!.url).toContain("$top=50");

            // 7. update_event preserves attendees and sanitizes timeZone header in list_events
            yield* outlook.executeGraphTool({
              app: "calendar",
              tool: "update_event",
              args: {
                eventId: "ev-1",
                attendees: [{ email: "alice@contoso.com", name: "Alice" }],
              },
            });
            expect(seenRequests.at(-1)!.body).toContain("alice@contoso.com");

            yield* outlook.executeGraphTool({
              app: "calendar",
              tool: "list_events",
              args: {
                startDateTime: "2026-12-20T00:00:00Z",
                endDateTime: "2026-12-21T00:00:00Z",
                timeZone: 'America/New_York"\r\nX-Injected: 1',
              },
            });
            expect(seenRequests.at(-1)!.headers.Prefer).toBe(
              'outlook.timezone="America/New_YorkX-Injected: 1"',
            );

            // 8. Per-agent access restriction + preservation across connectToken re-auth & secret registration
            yield* outlook.action({
              _tag: "setAgentAccess",
              accountId,
              allowedAgentIds: ["bot-allowed"],
            });
            yield* outlook.action({
              _tag: "setOAuthConfig",
              clientId: "ms-client-id",
              clientSecret: "ms-super-client-secret-9999",
            });
            const reauthSnap = yield* outlook.action({
              _tag: "connectToken",
              email: "sec@contoso.com",
              accessToken: "ms-fresh-access-tok-8888",
              refreshToken: "ms-fresh-refresh-tok-7777",
              apps: ["mail", "calendar"],
            });
            expect(reauthSnap._tag).toBe("snapshot");
            if (reauthSnap._tag === "snapshot") {
              expect(reauthSnap.snapshot.accounts[0]?.allowedAgentIds).toEqual(["bot-allowed"]);
            }
            const { redactSecrets } = yield* Effect.promise(
              () => import("@t3tools/openbot-vendor"),
            );
            expect(
              redactSecrets(
                "s=ms-super-client-secret-9999 a=ms-fresh-access-tok-8888 r=ms-fresh-refresh-tok-7777",
              ),
            ).toBe("s=[redacted] a=[redacted] r=[redacted]");
            const deniedAgent = yield* Effect.exit(
              outlook.executeGraphTool({
                app: "mail",
                tool: "list_folders",
                args: {},
                accountId,
                agentId: "bot-other",
              }),
            );
            expect(deniedAgent._tag).toBe("Failure");

            // 9. TOCTOU changeKey mismatch refuses to send
            const sendFiber = yield* Effect.forkChild(
              outlook.requestSendDraftApproval({
                agentId: "bot-allowed",
                draftId: "draft-toctou",
                accountId,
              }),
            );
            yield* Deferred.await(toctouReady);
            const conf = outlook.snapshot().pendingSendConfirmations[0];
            expect(conf).toBeDefined();
            currentChangeKey = "ck-v2-mutated";
            yield* outlook.action({
              _tag: "respondSendConfirmation",
              confirmationId: conf!.id,
              decision: "send",
            });
            const toctouExit = yield* Effect.exit(Fiber.join(sendFiber));
            expect(toctouExit._tag).toBe("Failure");
          }),
        ).pipe(Effect.provide(makeSecretLayer(dir)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("BotGitHub multi-account", () => {
  it.effect("supports adding multiple accounts, default switching, repo routing, and removal", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const auth = String(
          (init?.headers as Record<string, string> | undefined)?.Authorization ?? "",
        );
        if (url === "https://api.github.com/user") {
          if (auth === "Bearer tok-alice") {
            return new Response(JSON.stringify({ login: "alice", avatar_url: null }), {
              status: 200,
            });
          }
          if (auth === "Bearer tok-bob") {
            return new Response(JSON.stringify({ login: "bob", avatar_url: null }), {
              status: 200,
            });
          }
          return new Response("unauthorized", { status: 401 });
        }
        if (url.startsWith("https://api.github.com/user/repos")) {
          if (auth === "Bearer tok-alice") {
            return new Response(
              JSON.stringify([
                { full_name: "alice/core", private: false, permissions: { push: true } },
              ]),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify([
              { full_name: "bob/secret-app", private: true, permissions: { push: true } },
            ]),
            { status: 200 },
          );
        }
        if (url.includes("/repos/bob/secret-app/issues")) {
          return new Response(JSON.stringify({ usedToken: auth }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      yield* Effect.gen(function* () {
        const gh = yield* makeBotGitHub(dir, () => {}, mockFetch);
        const s1 = yield* gh.action({ _tag: "connect", token: "tok-alice" });
        expect(s1.login).toBe("alice");
        expect(s1.accounts).toHaveLength(1);

        const s2 = yield* gh.action({ _tag: "addAccount", token: "tok-bob" });
        expect(s2.login).toBe("alice");
        expect(s2.defaultLogin).toBe("alice");
        expect(s2.accounts).toHaveLength(2);
        expect(s2.repositories.map((r) => r.fullName).sort()).toEqual([
          "alice/core",
          "bob/secret-app",
        ]);

        // Repo-based token routing picks bob's token for bob/secret-app
        expect(gh.tokenForRepo("bob/secret-app")).toBe("tok-bob");
        expect(gh.tokenForRepo("alice/core")).toBe("tok-alice");
        const routed = (yield* gh.restRequest({
          method: "GET",
          apiPath: "/repos/bob/secret-app/issues",
        })) as { usedToken?: string };
        expect(routed.usedToken).toBe("Bearer tok-bob");

        // Switch default to bob, then remove alice
        const s3 = yield* gh.action({ _tag: "setDefaultAccount", login: "bob" });
        expect(s3.login).toBe("bob");
        expect(s3.defaultLogin).toBe("bob");

        const s4 = yield* gh.action({ _tag: "removeAccount", login: "alice" });
        expect(s4.accounts).toHaveLength(1);
        expect(s4.login).toBe("bob");
      }).pipe(Effect.provide(makeSecretLayer(dir)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("BotMemories archive & ExternalMemory local Hindsight", () => {
  it.effect("archives/restores agent memories and routes local Hindsight URL with bankId", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const db = new OpenBotDatabase(dir);
      yield* db.initialize();

      try {
        runOpenBotMigrations(db.connection);
        const store = new BotMemoryStore(
          db,
          () => {},
          () => {},
        );
        const created = store.createWithInclusion("bot-1", "User prefers dark mode", "searchable");
        expect(store.listWithSelection("bot-1")).toHaveLength(1);

        expect(store.archiveMemory("bot-1", created.id)).toBe(true);
        expect(store.listWithSelection("bot-1")).toHaveLength(0);
        const archived = store.listArchivedMemories("bot-1");
        expect(archived).toHaveLength(1);
        expect(archived[0]!.id).toBe(created.id);

        expect(store.restoreMemory("bot-1", created.id)).toBe("restored");
        expect(store.listWithSelection("bot-1")).toHaveLength(1);
        expect(store.listArchivedMemories("bot-1")).toHaveLength(0);

        expect(isValidLocalHindsightUrl("http://localhost:8888/mcp")).toBe(true);
        expect(isValidLocalHindsightUrl("https://hindsight.internal/mcp")).toBe(true);
        expect(isValidLocalHindsightUrl("http://user:pass@localhost:8888/mcp")).toBe(false);
        expect(isValidLocalHindsightUrl("ftp://localhost:8888/mcp")).toBe(false);

        let capturedCall: {
          mcpServerId: string;
          tool: string;
          arguments: Readonly<Record<string, unknown>>;
          overrideUrl?: string | undefined;
          overrideApiKey?: string | undefined;
        } | null = null;
        const result = yield* handleExternalMemoryTool({
          tool: "remember",
          arguments: { text: "Deploy on Fridays only with approval" },
          agentId: "bot-1",
          source: {
            app: "hindsight",
            mcpServerId: "memory-hindsight-bot-1",
            localHindsightUrl: "http://localhost:8888/mcp",
            bankId: "team-bank",
            apiKey: "hs-secret",
          },
          invoke: (req) => {
            capturedCall = req;
            return Effect.succeed({ result: { content: [{ type: "text", text: "ok" }] } });
          },
        });
        expect(result.ok).toBe(true);
        expect(capturedCall).toEqual({
          mcpServerId: "memory-hindsight-bot-1",
          tool: "retain",
          arguments: { bank_id: "team-bank", content: "Deploy on Fridays only with approval" },
          overrideUrl: "http://localhost:8888/mcp",
          overrideApiKey: "hs-secret",
        });

        // 1. BotMemories siteMemoriesForHost calls forHost, redacts secrets, and respects browsingMemoryEnabled.
        let browsingEnabled = true;
        const siteStore = new BotMemoryStore(
          db,
          () => {},
          () => {},
          () => browsingEnabled,
        );
        siteStore.actions.applyReview(
          "bot-1",
          siteStore.actions.reviewBase("bot-1"),
          [
            {
              type: "add",
              text: "Use token ghp_123456789012345678901234567890123456 on PRs",
              inclusion: "searchable",
              site: "github.com",
            },
          ],
          "turn-site-1",
        );
        const hostMems = siteStore.siteMemoriesForHost("bot-1", "api.github.com");
        expect(hostMems).toHaveLength(1);
        expect(hostMems[0]?.site).toBe("github.com");
        expect(hostMems[0]?.text).not.toContain("ghp_123456789012345678901234567890123456");
        browsingEnabled = false;
        expect(siteStore.siteMemoriesForHost("bot-1", "api.github.com")).toEqual([]);

        // 2. ExternalMemory hindsightSingleBankUrl omits bank_id.
        const singleBankCalls: Array<{
          readonly tool: string;
          readonly args: Record<string, unknown>;
        }> = [];
        const singleBank = yield* handleExternalMemoryTool({
          tool: "remember",
          arguments: { text: "Single bank note" },
          agentId: "bot-1",
          source: {
            app: "hindsight",
            mcpServerId: "hindsight-1",
            localHindsightUrl: "https://hindsight.example.com/mcp/team-bank",
          },
          invoke: ({ tool, arguments: args }) => {
            singleBankCalls.push({ tool, args: { ...args } });
            return Effect.succeed({ result: { content: [{ type: "text", text: "ok" }] } });
          },
        });
        expect(singleBank.ok).toBe(true);
        expect(singleBankCalls[0]).toEqual({
          tool: "retain",
          args: { content: "Single bank note" },
        });

        // 3. ExternalMemory refuses disabled MCP server and unsigned-in cloud server.
        const disabled = yield* handleExternalMemoryTool({
          tool: "remember",
          arguments: { text: "blocked" },
          agentId: "bot-1",
          source: { app: "hindsight", mcpServerId: "hindsight-1" },
          server: {
            enabled: false,
            url: "https://api.hindsight.vectorize.io/mcp/",
            signedIn: true,
          },
          invoke: () => Effect.succeed({ result: {} }),
        });
        expect(disabled.ok).toBe(false);

        const signedOut = yield* handleExternalMemoryTool({
          tool: "remember",
          arguments: { text: "blocked" },
          agentId: "bot-1",
          source: { app: "mem0", mcpServerId: "mem0-1" },
          server: {
            enabled: true,
            url: "https://api.mem0.ai/v1/mcp/",
            signedIn: false,
          },
          invoke: () => Effect.succeed({ result: {} }),
        });
        expect(signedOut.ok).toBe(false);
        expect(signedOut.text).toContain("signed out");

        // 4. ExternalMemory honors AbortSignal interruption.
        const aborted = yield* Effect.exit(
          handleExternalMemoryTool({
            tool: "remember",
            arguments: { text: "aborted" },
            agentId: "bot-1",
            source: {
              app: "hindsight",
              mcpServerId: "hindsight-1",
              localHindsightUrl: "http://127.0.0.1:9999/mcp",
            },
            signal: AbortSignal.abort(),
            invoke: () => Effect.never,
          }),
        );
        expect(aborted._tag).toBe("Failure");
      } finally {
        db.close();
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("BotArchivedThreads", () => {
  it.effect("auto-archives idle threads past threshold while skipping running/busy threads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const db = new OpenBotDatabase(dir);
      yield* db.initialize();
      let now = Date.parse("2026-12-01T00:00:00.000Z");

      try {
        const tasks = yield* makeBotAgentTasks(db, {
          changed: () => {},
          now: () => now,
        });
        const oldRes = yield* tasks.action({
          _tag: "start",
          agentId: "bot-1",
          title: "Old idle task",
          brief: "Old idle task",
        });
        expect(oldRes._tag).toBe("task");
        if (oldRes._tag !== "task") return;
        tasks.markCompleted(oldRes.task.id, "completed", null);

        const busyRes = yield* tasks.action({
          _tag: "start",
          agentId: "bot-1",
          title: "Busy running task",
          brief: "Busy running task",
        });
        if (busyRes._tag !== "task") return;
        tasks.markRunning(busyRes.task.id, "turn-1");

        const archived = yield* makeBotArchivedThreads(db, {
          changed: () => {},
          now: () => now,
          disableBackgroundSweep: true,
        });

        // Advance 15 days -> idle thread archived, running thread preserved
        now = Date.parse("2026-12-16T00:00:00.000Z");
        const swept = yield* archived.action({ _tag: "runSweep" });
        expect(swept._tag).toBe("swept");
        if (swept._tag !== "swept") return;
        expect(swept.archivedIds).toEqual([oldRes.task.id]);
        expect(swept.snapshot.totalCount).toBe(1);
        expect(swept.snapshot.threads[0]!.archivedReason).toBe("idle");

        // Restore then re-archive and delete
        yield* archived.action({ _tag: "restore", taskId: oldRes.task.id });
        expect(archived.snapshot().totalCount).toBe(0);

        // Restore on an already-idle thread must be a no-op and never evict other threads
        yield* archived.action({
          _tag: "updatePolicy",
          maxOpenThreadsPerAgent: 5,
        });
        yield* archived.action({ _tag: "restore", taskId: oldRes.task.id });
        expect(archived.snapshot().totalCount).toBe(0);

        yield* archived.action({ _tag: "archive", taskId: oldRes.task.id, reason: "manual" });
        expect(archived.snapshot().totalCount).toBe(1);

        yield* archived.action({ _tag: "delete", taskId: oldRes.task.id });
        expect(archived.snapshot().totalCount).toBe(0);
      } finally {
        db.close();
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );
});

describe("BotSpreadsheet", () => {
  it.effect(
    "reads, updates cells, adds/deletes rows, and enforces workspace path confinement",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const wsDir = path.join(dir, "bot-ws");
        const sharedDir = path.join(dir, "shared");
        yield* fs.makeDirectory(wsDir, { recursive: true });
        yield* fs.makeDirectory(sharedDir, { recursive: true });

        const xlsxPath = path.join(wsDir, "plan.xlsx");
        const initialXml =
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Cost</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Server</t></is></c><c r="B2"><v>100</v></c></row></sheetData></worksheet>';
        yield* fs.writeFile(xlsxPath, buildMinimalXlsx(initialXml));

        const spreadsheet = yield* makeBotSpreadsheet({
          resolveAgentWorkspace: (agentId) => (agentId === "bot-1" ? wsDir : null),
          sharedRoot: () => sharedDir,
        });

        const file = { kind: "workspace" as const, agentId: "bot-1", path: "plan.xlsx" };
        const sheet = yield* spreadsheet.action({ _tag: "readSheet", file });
        expect(sheet._tag).toBe("sheet");
        if (sheet._tag !== "sheet") return;
        expect(sheet.sheetNames).toEqual(["Budget"]);
        expect(sheet.rows).toEqual([
          ["Item", "Cost"],
          ["Server", "100"],
        ]);

        yield* spreadsheet.action({
          _tag: "updateCells",
          file,
          sheet: "Budget",
          edits: [
            { row: 1, column: 1, input: "250" },
            { row: 2, column: 1, input: "=SUM(B2:B2)" },
          ],
        });
        const formulaCell = yield* spreadsheet.action({
          _tag: "readCell",
          file,
          sheet: "Budget",
          row: 2,
          column: 1,
        });
        expect(formulaCell).toEqual({ _tag: "cell", input: "=SUM(B2:B2)", formula: true });

        yield* spreadsheet.action({
          _tag: "addRow",
          file,
          sheet: "Budget",
          values: ["Domain", "15"],
        });
        yield* spreadsheet.action({
          _tag: "deleteRow",
          file,
          sheet: "Budget",
          row: 2,
        });

        const after = yield* spreadsheet.action({ _tag: "readSheet", file });
        if (after._tag !== "sheet") return;
        expect(after.rows).toEqual([
          ["Item", "Cost"],
          ["Server", "250"],
          ["Domain", "15"],
        ]);

        // Path escape must be refused
        const escaped = yield* Effect.exit(
          spreadsheet.action({
            _tag: "readSheet",
            file: { kind: "workspace", agentId: "bot-1", path: "../secret.xlsx" },
          }),
        );
        expect(escaped._tag).toBe("Failure");

        // Special replacement tokens ($&, $$), styles, error cells, shared formulas, omitted cell refs, and invalid codepoints
        const richPath = path.join(wsDir, "rich.xlsx");
        const richXml =
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="3" t="inlineStr"><is><t>Bad &#x110000; ok</t></is></c><c r="B1" s="4" t="e"><v>#DIV/0!</v></c><c s="5"><f t="shared" si="0"/><v>42</v></c></row></sheetData></worksheet>';
        yield* fs.writeFile(richPath, buildMinimalXlsx(richXml));
        const richFile = { kind: "workspace" as const, agentId: "bot-1", path: "rich.xlsx" };
        const richBefore = yield* spreadsheet.action({ _tag: "readSheet", file: richFile });
        expect(richBefore._tag).toBe("sheet");
        if (richBefore._tag === "sheet") {
          expect(richBefore.rows[0]).toEqual(["Bad &#x110000; ok", "#DIV/0!", "42"]);
        }
        yield* spreadsheet.action({
          _tag: "updateCells",
          file: richFile,
          sheet: "Budget",
          edits: [{ row: 0, column: 0, input: "Price $& $$ $' $`" }],
        });
        const richAfter = yield* spreadsheet.action({ _tag: "readSheet", file: richFile });
        expect(richAfter._tag).toBe("sheet");
        if (richAfter._tag === "sheet") {
          expect(richAfter.rows[0]).toEqual(["Price $& $$ $' $`", "#DIV/0!", "42"]);
        }
        const savedBytes = yield* fs.readFile(richPath);
        const savedSheetXml = new TextDecoder().decode(
          unzipSync(savedBytes)["xl/worksheets/sheet1.xml"]!,
        );
        expect(savedSheetXml).toContain('s="3"');
        expect(savedSheetXml).toContain('s="4" t="e"');
        expect(savedSheetXml).toContain('<f t="shared" si="0"/>');
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );
});

describe("BotMeet, Email Deep Links & AdminPolicies", () => {
  it.effect(
    "handles Meet join/transcript/model settings, email deep links, and ACP notes switch",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();

        // Meet code extraction & call lifecycle
        expect(extractGoogleMeetCode("https://meet.google.com/abc-defg-hij?authuser=0")).toBe(
          "abc-defg-hij",
        );
        expect(extractGoogleMeetCode("not-a-code")).toBeNull();

        const meet = yield* makeBotMeet(dir, () => {});
        const joined = yield* meet.action({
          _tag: "join",
          agentId: "bot-1",
          codeOrUrl: "https://meet.google.com/abc-defg-hij",
          guestName: "Scout Guest",
        });
        expect(joined._tag).toBe("call");
        if (joined._tag !== "call") return;
        expect(joined.call.code).toBe("abc-defg-hij");

        yield* meet.action({
          _tag: "setModelSettings",
          callId: joined.call.id,
          modelId: "whisper-small",
        });
        const settings = yield* meet.action({
          _tag: "getModelSettings",
          callId: joined.call.id,
        });
        if (settings._tag !== "modelSettings") return;
        expect(settings.settings.modelId).toBe("whisper-small");

        const transcribed = yield* meet.action({
          _tag: "appendTranscript",
          callId: joined.call.id,
          speaker: "Alice",
          text: "Let's ship v0.92 today.",
        });
        if (transcribed._tag !== "call") return;
        expect(transcribed.call.transcript).toHaveLength(1);
        expect(transcribed.call.status).toBe("joined");

        const left = yield* meet.action({ _tag: "leave", callId: joined.call.id });
        if (left._tag !== "call") return;
        expect(left.call.status).toBe("ended");

        // Email deep link roundtrip
        const openbotUrl = createOpenBotEmailDeepLink({
          serverId: "srv-1",
          accountId: "acc-1",
          messageId: "<msg-123@example.com>",
        });
        expect(openbotUrl).toBe("openbot://email/srv-1/acc-1?message=msg-123%40example.com");
        expect(parseEmailDeepLink(openbotUrl!)).toEqual({
          serverId: "srv-1",
          accountId: "acc-1",
          messageId: "<msg-123@example.com>",
        });
        const webUrl = createWebEmailDeepLink({
          serverId: "srv-1",
          accountId: "acc-1",
          messageId: "<msg-123@example.com>",
        });
        expect(parseEmailDeepLink(webUrl!)).toEqual({
          serverId: "srv-1",
          accountId: "acc-1",
          messageId: "<msg-123@example.com>",
        });

        // Gmail attachment save to workspace with deduplication
        const botWs = path.join(dir, "bot-1-ws");
        yield* fs.makeDirectory(botWs, { recursive: true });
        const gmailFetch = (async (input: string | URL | Request) => {
          const url = String(input);
          const contentB64 = Buffer.from("hello-pdf", "utf8").toString("base64url");
          if (url.includes("/threads/thr-1")) {
            return new Response(
              JSON.stringify({
                messages: [
                  {
                    id: "m-1",
                    payload: {
                      parts: [
                        {
                          filename: "report.pdf",
                          mimeType: "application/pdf",
                          body: { attachmentId: "att-1", size: 9 },
                        },
                        {
                          filename: "report.pdf",
                          mimeType: "application/pdf",
                          body: { attachmentId: "att-2", size: 9 },
                        },
                      ],
                    },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ data: contentB64 }), { status: 200 });
        }) as typeof fetch;

        yield* Effect.gen(function* () {
          const email = yield* makeBotEmail(dir, () => {}, {
            resolveAgentWorkspace: (id) => (id === "bot-1" ? botWs : null),
            gmailTokens: () => Effect.succeed([{ token: "gmail-tok" }]),
            httpFetch: gmailFetch,
          });
          const saved = yield* email.action({
            _tag: "saveAttachmentToWorkspace",
            agentId: "bot-1",
            gmailId: "thr-1",
          });
          expect(saved._tag).toBe("savedAttachments");
          if (saved._tag === "savedAttachments") {
            expect(saved.ok).toBe(true);
            // Duplicate identical attachment is deduplicated in email-files/
            expect(saved.saved).toEqual(["email-files/report.pdf"]);
          }
        }).pipe(Effect.provide(makeSecretLayer(dir)));

        // ACP notes switch & defaultLocale in BotAdminPolicies
        const policies = yield* makeBotAdminPolicies({ stateDir: dir });
        expect(policies.snapshot().policies.showAcpNotes).toBe(false);
        yield* policies.action({
          _tag: "updatePolicies",
          patch: { showAcpNotes: true, defaultLocale: "zh-CN" },
        });
        expect(policies.snapshot().policies.showAcpNotes).toBe(true);
        expect(policies.snapshot().policies.defaultLocale).toBe("zh-CN");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );
});
