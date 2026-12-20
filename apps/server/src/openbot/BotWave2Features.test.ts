import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { MailboxStore, OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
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
import { GOOGLE_APPS_FREE_CALLS, makeBotGoogleApps } from "./BotGoogleApps.ts";
import {
  makeBotMobileDeviceBridge,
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
          apps: { gmail: "read", calendar: "none", drive: "none" },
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
        expect(store.autoApproves("bot-a")).toBe(false);
        yield* store.action({ _tag: "setAgent", agentId: "bot-a", autoApprove: true });
        expect(store.autoApproves("bot-a")).toBe(true);
        expect(store.autoApproves("bot-b")).toBe(false);

        // Reload from disk
        const reloaded = yield* makeBotApprovalAutomation(
          dir,
          () => ["bot-a", "bot-b"],
          () => {},
        );
        expect(reloaded.autoApproves("bot-a")).toBe(true);

        // PlanContinuation + FinishCheck helpers
        expect(stoppedBeforeNextStep("Let me now check the build logs.")).toBe(true);
        expect(waitsForUser("Which environment should I deploy to?")).toBe(true);
        expect(
          finishCheckGap({ verdict: "continue", missing: "Run unit tests after editing." }),
        ).toBe("Run unit tests after editing.");
        expect(namesRoutineOnlyTool("Call routine_no_update to skip.")).toBe(true);

        const cont = new PlanContinuation(2);
        const step1 = cont.consider({
          agentId: "bot-a",
          taskId: null,
          deliveryIds: ["del-1"],
          plan: null,
          answer: "Let me now inspect the failing test.",
          worked: true,
        });
        expect(step1).toMatchObject({ kind: "nextStep", current: 1, limit: 2 });
        expect(cont.claimPrompt("bot-a", null, "del-1")).toContain("Automatic continuation");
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
      const tasks = yield* makeBotAgentTasks(db, {
        changed: () => {},
        agentExists: () => true,
        readSourceThreadMessages: () => Effect.succeed([]),
        enqueueTurn: () => Effect.succeed({}),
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
      const r2 = yield* mailbox.enqueue({
        sender: { kind: "user" },
        recipientAgentIds: ["bot-1"],
        text: "Second task",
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

      // Promote d2 to independent task
      const promoted = yield* controls.action({
        _tag: "promoteToTask",
        agentId: "bot-1",
        deliveryId: d2,
      });
      expect(promoted._tag).toBe("promoted");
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

      // Validate health read/write guards
      expect(
        validateHealthReadSpec({
          types: ["steps"],
          startDate: "2026-01-01",
          endDate: "2026-06-01",
        }),
      ).toContain("90 days");
      expect(
        validateHealthWriteSpec({
          samples: [{ type: "steps", value: -5, startDate: "2026-05-01T10:00:00Z" }],
        }),
      ).toContain("Invalid numeric value");

      // Enqueue location request and answer via mobile action
      const locFiber = yield* Effect.forkChild(
        bridge.enqueueRequest({
          kind: "location",
          agentId: "bot-1",
          agentName: "Scout",
          reason: "Find nearby coffee shops",
          timeoutMs: 5_000,
        }),
      );
      yield* Effect.yieldNow;
      const pending = bridge.snapshot().pendingRequests;
      expect(pending).toHaveLength(1);
      yield* bridge.action({
        _tag: "respond",
        requestId: pending[0]!.requestId,
        status: "shared",
        location: { latitude: 37.7749, longitude: -122.4194, accuracyMeters: 15 },
      });
      const locOutcome = yield* Fiber.join(locFiber);
      expect(locOutcome).toMatchObject({
        status: "shared",
        location: { latitude: 37.7749, longitude: -122.4194 },
      });

      // One-time server install command token can only be consumed once & uses POSIX single quotes
      const install = yield* bridge.createServerInstallCommand({
        label: "prod-vps",
        hostName: "$(whoami)'s-box",
        expiresInMinutes: 15,
      });
      expect(install.oneTime).toBe(true);
      expect(install.command).toContain("--name '$(whoami)'\\''s-box'");
      const tokenMatch = /--token\s+(\S+)/u.exec(install.command);
      expect(tokenMatch?.[1]).toBeTruthy();
      expect((yield* bridge.consumeInstallToken(tokenMatch![1]!)).valid).toBe(true);
      expect((yield* bridge.consumeInstallToken(tokenMatch![1]!)).valid).toBe(false);
      yield* bridge.close();
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});
