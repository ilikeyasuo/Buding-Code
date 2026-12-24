import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { TextGenerationError } from "@t3tools/contracts/git";
import { OpenBotEmailAction } from "@t3tools/contracts/openbotEmail";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import {
  emailActionRequiredAccess,
  emailSendCardSpec,
  isReadOnlyEmailAction,
  makeBotEmail,
  parseEmailDeepLink,
} from "./BotEmail.ts";
import { routineCipher } from "./routineCipher.ts";

// Valid 1x1 transparent PNG
const ONE_PX_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const testLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

const makeTestTextGeneration = (onPrompt: (prompt: string) => string) => {
  const unsupported = (operation: TextGenerationOperations.Operation) =>
    Effect.fail(new TextGenerationError({ operation, detail: "unused in test" }));
  return Layer.succeed(
    TextGeneration,
    TextGeneration.of({
      generateCommitMessage: () => unsupported("generateCommitMessage"),
      generatePrContent: () => unsupported("generatePrContent"),
      generateBranchName: () => unsupported("generateBranchName"),
      generateThreadTitle: () => unsupported("generateThreadTitle"),
      generateReviewGuide: () => unsupported("generateReviewGuide"),
      generateTranscriptionPostProcessing: ({ prompt }) =>
        Effect.succeed({ transcription: onPrompt(prompt) }),
    }),
  );
};

describe("OpenBot Email Center", () => {
  it.effect(
    "toggles Email Center, detects provider presets, and persists tags, templates, pictures, and signature cards",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-email-" });

          const outcome = yield* Effect.scoped(
            Effect.gen(function* () {
              let changes = 0;
              const email = yield* makeBotEmail(baseDir, () => {
                changes += 1;
              });

              const initial = yield* email.snapshot();
              expect(initial.enabled).toBe(true);
              expect(initial.signatureCards).toEqual([]);

              const disabled = yield* email.action({ _tag: "setSettings", enabled: false });
              expect(disabled._tag).toBe("snapshot");
              if (disabled._tag === "snapshot") {
                expect(disabled.snapshot.enabled).toBe(false);
              }

              const enabled = yield* email.action({ _tag: "setSettings", enabled: true });
              expect(enabled._tag).toBe("snapshot");
              if (enabled._tag === "snapshot") {
                expect(enabled.snapshot.enabled).toBe(true);
              }

              const gmail = yield* email.action({ _tag: "detect", address: "alice@gmail.com" });
              expect(gmail._tag).toBe("detected");
              if (gmail._tag === "detected") {
                expect(gmail.providerId).toBe("gmail");
                expect(gmail.auth).toBe("app-password");
                expect(gmail.imap?.host).toBe("imap.gmail.com");
                expect(gmail.smtp?.host).toBe("smtp.gmail.com");
              }

              const outlook = yield* email.action({ _tag: "detect", address: "bob@outlook.com" });
              expect(outlook._tag).toBe("detected");
              if (outlook._tag === "detected") {
                expect(outlook.auth).toBe("oauth-only");
              }

              const tagCreated = yield* email.action({
                _tag: "apply",
                change: { kind: "tag-create", name: "Urgent", hue: 15 },
              });
              expect(tagCreated._tag).toBe("applied");

              const uploaded = yield* email.action({
                _tag: "addPicture",
                type: "image/png",
                data: ONE_PX_PNG_BASE64,
              });
              expect(uploaded._tag).toBe("picture");
              const picture =
                uploaded._tag === "picture" && uploaded.ok ? (uploaded.picture ?? null) : null;
              expect(picture).not.toBeNull();
              expect(picture?.width).toBe(1);
              expect(picture?.height).toBe(1);

              const readBack = yield* email.action({
                _tag: "picture",
                id: picture!.id,
              });
              expect(readBack._tag).toBe("pictureData");
              if (readBack._tag === "pictureData") {
                expect(readBack.ok).toBe(true);
                expect(readBack.type).toBe("image/png");
                expect(readBack.dataBase64).toBe(ONE_PX_PNG_BASE64);
              }

              const tplSaved = yield* email.action({
                _tag: "saveTemplate",
                id: null,
                name: "Welcome",
                subject: "Welcome aboard",
                text: "Hello {{name}}",
                design: "card",
                color: "#7c5cbf",
                logo: picture,
                picture,
              });
              expect(tplSaved._tag).toBe("snapshot");

              const sigSaved = yield* email.action({
                _tag: "saveSignature",
                id: null,
                name: "Work",
                text: "Best,\nAlice",
              });
              expect(sigSaved._tag).toBe("snapshot");

              const cardSaved = yield* email.action({
                _tag: "saveSignatureCard",
                id: null,
                name: "Alice Card",
                card: {
                  color: "#7c5cbf",
                  logo: picture,
                  fullName: "Alice Example",
                  jobTitle: "Staff Engineer",
                  lines: ["Acme Corp", "+1 555 0100"],
                  links: [{ label: "Website", url: "https://example.com" }],
                },
              });
              expect(cardSaved._tag).toBe("snapshot");

              const afterCard = yield* email.snapshot();
              expect(afterCard.signatureCards).toHaveLength(1);
              expect(afterCard.signatureCards?.[0]?.card.fullName).toBe("Alice Example");

              const cardSigId = afterCard.signatureCards?.[0]?.signatureId ?? "";
              const removedCard = yield* email.action({ _tag: "removeSignature", id: cardSigId });
              expect(removedCard._tag).toBe("snapshot");

              // Without TextGeneration, enhance fails gracefully instead of throwing
              const enhanceExit = yield* Effect.exit(
                email.action({ _tag: "enhance", text: "um hello there" }),
              );
              expect(Exit.isFailure(enhanceExit)).toBe(true);

              const finalSnap = yield* email.snapshot();
              return { finalSnap, changes, pictureId: picture!.id };
            }),
          ).pipe(Effect.provide(testLayer("t3-openbot-email-cfg-")));

          expect(outcome.finalSnap.enabled).toBe(true);
          expect(outcome.finalSnap.overview.tags).toHaveLength(1);
          expect(outcome.finalSnap.overview.tags[0]?.name).toBe("Urgent");
          expect(outcome.finalSnap.templates.templates).toHaveLength(1);
          expect(outcome.finalSnap.templates.templates[0]?.name).toBe("Welcome");
          expect(outcome.finalSnap.templates.templates[0]?.logo?.id).toBe(outcome.pictureId);
          expect(outcome.finalSnap.templates.templates[0]?.picture?.id).toBe(outcome.pictureId);
          expect(outcome.finalSnap.templates.signatures).toHaveLength(1);
          expect(outcome.finalSnap.templates.signatures[0]?.name).toBe("Work");
          expect(outcome.finalSnap.signatureCards).toHaveLength(0);
          expect(outcome.changes).toBeGreaterThanOrEqual(5);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "wires TextGeneration for enhance and suggest, reads HTML/inline/attachment threads, and updates aliases",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-email-ai-" });
          const prompts: string[] = [];

          const layer = Layer.mergeAll(
            testLayer("t3-openbot-email-ai-cfg-"),
            makeTestTextGeneration((prompt) => {
              prompts.push(prompt);
              if (prompt.includes("<dictation>")) {
                return "Hello team, let's meet tomorrow at 10 AM.";
              }
              return JSON.stringify({
                replies: [
                  { label: "Confirm", text: "Sounds great, see you tomorrow at 10 AM." },
                  { label: "Reschedule", text: "Could we move this to 2 PM instead?" },
                ],
              });
            }),
          );

          const result = yield* Effect.scoped(
            Effect.gen(function* () {
              const secrets = yield* ServerSecretStore.ServerSecretStore;
              const key = yield* secrets.getOrCreateRandom("openbot-email-key", 32);
              const cipher = routineCipher(key);
              const emailDir = path.join(baseDir, "openbot-email");
              yield* fs.makeDirectory(emailDir, { recursive: true });

              yield* fs.writeFileString(
                path.join(emailDir, "email-preferences.json"),
                JSON.stringify({ version: 1, enabled: true }),
              );

              const accountId = "acc-test-1";
              const accountSecret = cipher.encrypt("secret-pass").toString("base64");
              yield* fs.writeFileString(
                path.join(emailDir, "email-accounts.json"),
                JSON.stringify({
                  version: 1,
                  accounts: [
                    {
                      id: accountId,
                      address: "alice@example.com",
                      name: "Alice",
                      hue: 155,
                      username: "alice@example.com",
                      imap: { host: "127.0.0.1", port: 1, security: "tls" },
                      smtp: { host: "127.0.0.1", port: 1, security: "tls" },
                      providerId: null,
                      savesSent: false,
                      aliases: [],
                      aliasesFound: true,
                      catchAll: false,
                      secret: accountSecret,
                    },
                  ],
                }),
              );

              const ref = { folderPath: "INBOX", uid: 42 };
              const threadKey = JSON.stringify([accountId, false, [["INBOX", 42]]]);
              const cachedThreadPayload = JSON.stringify({
                format: 3,
                threads: [
                  {
                    key: threadKey,
                    accountId,
                    folders: ["INBOX"],
                    validity: { INBOX: "100" },
                    versions: { INBOX: "100:1" },
                    reads: [
                      {
                        messageId: "<msg-42@example.com>",
                        at: 1797422400000,
                        message: {
                          ref,
                          from: { name: "Bob", address: "bob@example.com" },
                          to: [{ name: "Alice", address: "alice@example.com" }],
                          cc: [],
                          subject: "Launch sync",
                          at: "2026-12-16T12:00:00.000Z",
                          text: "Can we sync tomorrow at 10 AM?",
                          truncated: false,
                          unread: true,
                          starred: false,
                          outgoing: false,
                          attachments: [
                            { name: "agenda.pdf", size: 2048, type: "application/pdf", part: "2" },
                          ],
                          html: '<p>Can we sync tomorrow?</p><img src="cid:logo@example.com" />',
                          inline: [{ contentId: "logo@example.com", part: "1.2", size: 128 }],
                        },
                      },
                    ],
                  },
                ],
              });
              yield* fs.writeFile(
                path.join(emailDir, "email-threads.bin"),
                cipher.encrypt(cachedThreadPayload),
              );

              const email = yield* makeBotEmail(baseDir, () => {});
              yield* email.action({ _tag: "setSettings", enabled: true });

              const enhanced = yield* email.action({
                _tag: "enhance",
                text: "uh hello team lets meet tomorrow at 10am",
              });

              const loadedThread = yield* email.action({
                _tag: "thread",
                accountId,
                refs: [ref],
              });

              const suggested = yield* email.action({
                _tag: "suggest",
                accountId,
                refs: [ref],
                from: "alice@example.com",
                instruction: "",
                draft: "",
                rewrite: null,
              });

              const updatedAccount = yield* email.action({
                _tag: "updateAccount",
                accountId,
                name: "Alice Cooper",
                aliases: ["support@example.com", "sales@example.com"],
                catchAll: true,
              });

              const defaultSet = yield* email.action({
                _tag: "apply",
                change: { kind: "default-account", accountId },
              });

              const snap = yield* email.snapshot();
              return { enhanced, loadedThread, suggested, updatedAccount, defaultSet, snap };
            }),
          ).pipe(Effect.provide(layer));

          expect(result.enhanced._tag).toBe("enhanced");
          if (result.enhanced._tag === "enhanced") {
            expect(result.enhanced.text).toBe("Hello team, let's meet tomorrow at 10 AM.");
          }

          expect(result.loadedThread._tag).toBe("thread");
          if (result.loadedThread._tag === "thread") {
            expect(result.loadedThread.messages).toHaveLength(1);
            const msg = result.loadedThread.messages[0];
            expect(msg?.html).toContain("cid:logo@example.com");
            expect(msg?.inline).toEqual([
              { contentId: "logo@example.com", part: "1.2", size: 128 },
            ]);
            expect(msg?.attachments).toEqual([
              { name: "agenda.pdf", size: 2048, type: "application/pdf", part: "2" },
            ]);
          }

          expect(result.suggested._tag).toBe("suggested");
          if (result.suggested._tag === "suggested") {
            expect(result.suggested.replies).toHaveLength(2);
            expect(result.suggested.replies[0]?.label).toBe("Confirm");
          }

          expect(result.updatedAccount._tag).toBe("account");
          if (result.updatedAccount._tag === "account") {
            expect(result.updatedAccount.ok).toBe(true);
            expect(result.updatedAccount.account?.name).toBe("Alice Cooper");
            expect(result.updatedAccount.account?.aliases).toEqual([
              "support@example.com",
              "sales@example.com",
            ]);
            expect(result.updatedAccount.account?.catchAll).toBe(true);
          }

          expect(result.defaultSet._tag).toBe("applied");
          expect(result.snap.overview.defaultAccountId).toBe("acc-test-1");
          expect(prompts).toHaveLength(2);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "preserves Bcc and reply Cc fields, persists per-agent send modes, and exposes AgentEmailTools",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-email-bcc-" });
          const cfgLayer = testLayer("t3-openbot-email-bcc-cfg-");

          // Verify contracts accept bcc on send & saveDraft actions
          const decodeAction = Schema.decodeUnknownEffect(OpenBotEmailAction);
          const decodedSend = yield* decodeAction({
            _tag: "send",
            accountId: "acc-1",
            from: "alice@example.com",
            to: ["bob@example.com"],
            cc: ["carol@example.com"],
            bcc: ["secret@example.com"],
            subject: "Re: Project update",
            text: "Looks good!",
            replyTo: { folderPath: "INBOX", uid: 7 },
          });
          expect(decodedSend._tag).toBe("send");
          if (decodedSend._tag === "send") {
            expect(decodedSend.cc).toEqual(["carol@example.com"]);
            expect(decodedSend.bcc).toEqual(["secret@example.com"]);
          }

          const decodedDraft = yield* decodeAction({
            _tag: "saveDraft",
            accountId: "acc-1",
            from: "alice@example.com",
            to: ["bob@example.com"],
            cc: ["carol@example.com"],
            bcc: ["hidden@example.com"],
            subject: "Draft with Bcc",
            text: "Work in progress",
            replyTo: null,
            replaces: null,
          });
          expect(decodedDraft._tag).toBe("saveDraft");
          if (decodedDraft._tag === "saveDraft") {
            expect(decodedDraft.bcc).toEqual(["hidden@example.com"]);
          }

          // Seed an account + cached Sent/Draft thread containing cc & bcc recipients
          const firstRun = yield* Effect.scoped(
            Effect.gen(function* () {
              const secrets = yield* ServerSecretStore.ServerSecretStore;
              const key = yield* secrets.getOrCreateRandom("openbot-email-key", 32);
              const cipher = routineCipher(key);
              const emailDir = path.join(baseDir, "openbot-email");
              yield* fs.makeDirectory(emailDir, { recursive: true });

              yield* fs.writeFileString(
                path.join(emailDir, "email-preferences.json"),
                JSON.stringify({ version: 1, enabled: true }),
              );

              const accountId = "acc-bcc-1";
              const accountSecret = cipher.encrypt("secret-pass").toString("base64");
              yield* fs.writeFileString(
                path.join(emailDir, "email-accounts.json"),
                JSON.stringify({
                  version: 1,
                  accounts: [
                    {
                      id: accountId,
                      address: "alice@example.com",
                      name: "Alice",
                      hue: 155,
                      username: "alice@example.com",
                      imap: { host: "127.0.0.1", port: 1, security: "tls" },
                      smtp: { host: "127.0.0.1", port: 1, security: "tls" },
                      providerId: null,
                      savesSent: false,
                      aliases: [],
                      aliasesFound: true,
                      catchAll: false,
                      secret: accountSecret,
                    },
                  ],
                }),
              );

              const sentRef = { folderPath: "Sent", uid: 11 };
              const threadKey = JSON.stringify([accountId, true, [["Sent", 11]]]);
              const cachedThreadPayload = JSON.stringify({
                format: 3,
                threads: [
                  {
                    key: threadKey,
                    accountId,
                    folders: ["Sent"],
                    validity: { Sent: "200" },
                    versions: { Sent: "200:1" },
                    reads: [
                      {
                        messageId: "<sent-11@example.com>",
                        at: 1797422400000,
                        message: {
                          ref: sentRef,
                          from: { name: "Alice", address: "alice@example.com" },
                          to: [{ name: "Bob", address: "bob@example.com" }],
                          cc: [{ name: "Carol", address: "carol@example.com" }],
                          bcc: [{ name: "Dave", address: "dave@example.com" }],
                          subject: "Quarterly report",
                          at: "2026-12-16T14:00:00.000Z",
                          text: "Sharing the report.",
                          truncated: false,
                          unread: false,
                          starred: false,
                          outgoing: true,
                          attachments: [],
                        },
                      },
                    ],
                  },
                ],
              });
              yield* fs.writeFile(
                path.join(emailDir, "email-threads.bin"),
                cipher.encrypt(cachedThreadPayload),
              );

              const email = yield* makeBotEmail(baseDir, () => {});
              const initialSnap = yield* email.snapshot();
              expect(initialSnap.agentSendModes).toEqual({});
              expect(yield* email.agentSendMode("bot-alpha")).toBe("ask");
              expect(yield* email.emailTools.sendsWithoutAsking("bot-alpha")).toBe(false);

              const threadRes = yield* email.action({
                _tag: "thread",
                accountId,
                refs: [sentRef],
                drafts: true,
              });
              expect(threadRes._tag).toBe("thread");
              if (threadRes._tag === "thread") {
                expect(threadRes.messages).toHaveLength(1);
                expect(threadRes.messages[0]?.cc).toEqual([
                  { name: "Carol", address: "carol@example.com" },
                ]);
                expect(threadRes.messages[0]?.bcc).toEqual([
                  { name: "Dave", address: "dave@example.com" },
                ]);
              }

              // Passing bcc on send/saveDraft to a non-existent account reaches EmailService cleanly
              const sendMissing = yield* email.action({
                _tag: "send",
                accountId: "acc-missing",
                from: "alice@example.com",
                to: ["bob@example.com"],
                cc: ["carol@example.com"],
                bcc: ["dave@example.com"],
                subject: "Hello",
                text: "Body",
                replyTo: null,
              });
              expect(sendMissing).toEqual({ _tag: "sent", ok: false, error: "missing" });

              const draftMissing = yield* email.action({
                _tag: "saveDraft",
                accountId: "acc-missing",
                from: "alice@example.com",
                to: ["bob@example.com"],
                cc: ["carol@example.com"],
                bcc: ["dave@example.com"],
                subject: "Draft",
                text: "Body",
                replyTo: null,
                replaces: null,
              });
              expect(draftMissing).toEqual({ _tag: "draft", ok: false, error: "missing" });

              // Toggle per-agent send mode via action
              const autoRes = yield* email.action({
                _tag: "setAgentSendMode",
                agentId: "bot-alpha",
                mode: "auto",
              });
              expect(autoRes._tag).toBe("snapshot");
              if (autoRes._tag === "snapshot") {
                expect(autoRes.snapshot.agentSendModes).toEqual({ "bot-alpha": "auto" });
              }
              expect(yield* email.agentSendMode("bot-alpha")).toBe("auto");
              expect(yield* email.emailTools.sendsWithoutAsking("bot-alpha")).toBe(true);

              // AgentEmailTools.planSend produces a confirm plan & card spec
              const plan = yield* email.emailTools.planSend(
                {
                  to: ["bob@example.com"],
                  cc: ["carol@example.com"],
                  subject: "Quick note",
                  text: "Hello Bob!",
                },
                {
                  workspacePath: () => baseDir,
                  redact: (text) => text,
                  agentId: "bot-alpha",
                  turnId: "turn-1",
                  requestedByAdministrator: () => true,
                },
              );
              expect(plan.kind).toBe("confirm");
              if (plan.kind === "confirm") {
                expect(plan.card.to).toEqual(["bob@example.com"]);
                expect(plan.card.cc).toEqual(["carol@example.com"]);
                const spec = emailSendCardSpec(plan.card, "automatic");
                expect(spec).not.toBeNull();
              }

              return true;
            }),
          ).pipe(Effect.provide(cfgLayer));
          expect(firstRun).toBe(true);

          // Restart BotEmail against the same directory and verify agentSendModes persisted
          const secondRun = yield* Effect.scoped(
            Effect.gen(function* () {
              const email = yield* makeBotEmail(baseDir, () => {});
              const snap = yield* email.snapshot();
              expect(snap.agentSendModes).toEqual({ "bot-alpha": "auto" });
              expect(yield* email.agentSendMode("bot-alpha")).toBe("auto");

              // Turning back to "ask" persists and clears from agentSendModes
              const askRes = yield* email.action({
                _tag: "setAgentSendMode",
                agentId: "bot-alpha",
                mode: "ask",
              });
              expect(askRes._tag).toBe("snapshot");
              if (askRes._tag === "snapshot") {
                expect(askRes.snapshot.agentSendModes).toEqual({});
              }
              expect(yield* email.agentSendMode("bot-alpha")).toBe("ask");
              expect(yield* email.emailTools.sendsWithoutAsking("bot-alpha")).toBe(false);
              return true;
            }),
          ).pipe(Effect.provide(cfgLayer));
          expect(secondRun).toBe(true);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "forwards email arrivals via onEmailArrival/bindOnEmailArrival and coordinates blocking send confirmations",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-email-hook-" });
          const cfgLayer = testLayer("t3-openbot-email-hook-cfg-");

          yield* Effect.scoped(
            Effect.gen(function* () {
              const arrivedSubjects: string[] = [];
              let changes = 0;
              const email = yield* makeBotEmail(
                baseDir,
                () => {
                  changes += 1;
                },
                {
                  onEmailArrival: (arrival) => {
                    arrivedSubjects.push(`init:${arrival.subject}`);
                  },
                },
              );

              const sampleArrival = {
                accountId: "acc-1",
                folderPath: "INBOX",
                uid: 99,
                messageId: "<msg-99@example.com>",
                from: { name: "Bob", address: "bob@example.com" },
                subject: "Invoice #99",
                at: "2026-12-17T10:00:00.000Z",
                files: false,
                automatic: null,
              };
              yield* email.dispatchArrivals([sampleArrival]);
              expect(arrivedSubjects).toEqual(["init:Invoice #99"]);

              // Register a second filtered arrival listener (multi-listener fan-out, never overwrites).
              const unbindFiltered = email.bindOnEmailArrival({
                wants: (accountId) => accountId === "acc-1",
                matches: (arrival) => arrival.subject.includes("Urgent"),
                onArrival: (arrival) =>
                  Effect.sync(() => {
                    arrivedSubjects.push(`bound:${arrival.subject}`);
                  }),
              });
              yield* email.dispatchArrivals([
                sampleArrival,
                { ...sampleArrival, uid: 100, subject: "Urgent alert" },
              ]);
              expect(arrivedSubjects).toEqual([
                "init:Invoice #99",
                "init:Invoice #99",
                "init:Urgent alert",
                "bound:Urgent alert",
              ]);

              // Unsubscribing removes only the unregistered listener while preserving existing ones.
              unbindFiltered();
              arrivedSubjects.length = 0;
              yield* email.dispatchArrivals([
                { ...sampleArrival, uid: 101, subject: "Urgent after unbind" },
              ]);
              expect(arrivedSubjects).toEqual(["init:Urgent after unbind"]);

              // 1. Blocking confirmation: send with edited subject & body
              const waiter1 = yield* Effect.forkChild(
                email.requestSendConfirmation({
                  agentId: "bot-alpha",
                  accountId: "acc-1",
                  to: ["bob@example.com"],
                  cc: ["carol@example.com"],
                  bcc: ["audit@example.com"],
                  subject: "Draft subject",
                  body: "Draft body",
                  threadId: "thread-1",
                }),
              );
              yield* Effect.yieldNow;

              const snap1 = yield* email.snapshot();
              expect(snap1.pendingConfirmations).toHaveLength(1);
              const conf1 = snap1.pendingConfirmations?.[0];
              expect(conf1?.subject).toBe("Draft subject");
              expect(conf1?.to).toEqual(["bob@example.com"]);
              expect(conf1?.bcc).toEqual(["audit@example.com"]);

              const res1 = yield* email.action({
                _tag: "respondSendConfirmation",
                confirmationId: conf1!.id,
                decision: "send",
                editedSubject: "Final subject",
                editedBody: "Final body",
              });
              expect(res1._tag).toBe("snapshot");
              const outcome1 = yield* Fiber.join(waiter1);
              expect(outcome1).toEqual({
                confirmationId: conf1!.id,
                decision: "send",
                subject: "Final subject",
                body: "Final body",
                automatic: false,
              });
              expect((yield* email.snapshot()).pendingConfirmations).toEqual([]);

              // 2. always_send also persists auto send mode for the agent
              const waiter2 = yield* Effect.forkChild(
                email.requestSendConfirmation({
                  agentId: "bot-alpha",
                  accountId: "acc-1",
                  to: ["bob@example.com"],
                  subject: "Follow-up",
                  body: "Checking in",
                }),
              );
              yield* Effect.yieldNow;
              const conf2 = (yield* email.snapshot()).pendingConfirmations?.[0];
              expect(conf2).toBeDefined();
              yield* email.action({
                _tag: "respondSendConfirmation",
                confirmationId: conf2!.id,
                decision: "always_send",
              });
              const outcome2 = yield* Fiber.join(waiter2);
              expect(outcome2.decision).toBe("always_send");
              expect(yield* email.agentSendMode("bot-alpha")).toBe("auto");

              // 3. cancel resolves cleanly with decision: "cancel"
              const waiter3 = yield* Effect.forkChild(
                email.requestSendConfirmation({
                  agentId: "bot-beta",
                  accountId: "acc-1",
                  to: ["bob@example.com"],
                  subject: "Do not send",
                  body: "Abort",
                }),
              );
              yield* Effect.yieldNow;
              const conf3 = (yield* email.snapshot()).pendingConfirmations?.[0];
              expect(conf3).toBeDefined();
              yield* email.action({
                _tag: "respondSendConfirmation",
                confirmationId: conf3!.id,
                decision: "cancel",
              });
              const outcome3 = yield* Fiber.join(waiter3);
              expect(outcome3.decision).toBe("cancel");
              expect(changes).toBeGreaterThan(0);
            }),
          ).pipe(Effect.provide(cfgLayer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "validates apply changes, supports cancellable auto-send countdown, preserves agentSendModes when disabled, tightens deep links, and saves Gmail attachments to email-files surfacing 5xx",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-email-parity-" });
          const workspaceDir = path.join(baseDir, "ws");
          yield* fs.makeDirectory(workspaceDir, { recursive: true });
          const cfgLayer = testLayer("t3-openbot-email-parity-cfg-");

          // Tightened parseEmailDeepLink rejects arbitrary third-party origins and userinfo.
          expect(
            parseEmailDeepLink(
              "https://evil.example/app?email=local&emailAccount=acc-1&emailMessage=abc@x",
            ),
          ).toBeNull();
          expect(
            parseEmailDeepLink(
              "https://user:pass@app.openbot.run/app?email=local&emailAccount=acc-1&emailMessage=abc@x",
            ),
          ).toBeNull();
          expect(
            parseEmailDeepLink(
              "https://app.openbot.run/app?email=local&emailAccount=acc-1&emailMessage=abc@x",
            ),
          ).toEqual({ serverId: "local", accountId: "acc-1", messageId: "<abc@x>" });
          expect(parseEmailDeepLink("openbot://email/local/acc-1?message=abc@x")).toEqual({
            serverId: "local",
            accountId: "acc-1",
            messageId: "<abc@x>",
          });

          // Read-only / chat / manage classification.
          expect(
            isReadOnlyEmailAction({
              _tag: "list",
              accountId: "acc-1",
              folderPath: "INBOX",
            }),
          ).toBe(true);
          expect(
            emailActionRequiredAccess({
              _tag: "list",
              accountId: "acc-1",
              folderPath: "INBOX",
            }),
          ).toBe("view");
          expect(
            emailActionRequiredAccess({
              _tag: "apply",
              change: { kind: "tag-create", name: "VIP", hue: 10 },
            }),
          ).toBe("chat");
          expect(
            emailActionRequiredAccess({
              _tag: "apply",
              change: { kind: "default-account", accountId: "acc-1" },
            }),
          ).toBe("manage");

          let gmailMode: "ok" | "500" = "ok";
          const seenRedirects: Array<"error" | "follow" | "manual" | undefined> = [];

          yield* Effect.scoped(
            Effect.gen(function* () {
              const email = yield* makeBotEmail(baseDir, () => {}, {
                autoSendAfterMs: 40,
                resolveAgentWorkspace: () => workspaceDir,
                gmailTokens: () => Effect.succeed([{ token: "tok-1" }]),
                httpFetch: (async (input, init) => {
                  seenRedirects.push(init?.redirect);
                  const url = String(input);
                  if (gmailMode === "500") {
                    return new Response("Internal Error", { status: 500 });
                  }
                  if (url.includes("/threads/")) {
                    return new Response(
                      JSON.stringify({
                        messages: [
                          {
                            id: "m-1",
                            payload: {
                              parts: [
                                {
                                  filename: "report.txt",
                                  mimeType: "text/plain",
                                  body: {
                                    size: 5,
                                    data: Buffer.from("hello").toString("base64url"),
                                  },
                                },
                              ],
                            },
                          },
                        ],
                      }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    );
                  }
                  return new Response("Not Found", { status: 404 });
                }) as typeof fetch,
              });

              // Invalid change in action("apply") is rejected at runtime.
              const badApply = yield* Effect.exit(
                email.action({
                  _tag: "apply",
                  change: { kind: "nonexistent-op", bogus: true },
                }),
              );
              expect(Exit.isFailure(badApply)).toBe(true);

              // Preserve agentSendModes even when Email Center is disabled.
              yield* email.action({
                _tag: "setAgentSendMode",
                agentId: "bot-auto",
                mode: "auto",
              });
              const disabledRes = yield* email.action({ _tag: "setSettings", enabled: false });
              expect(disabledRes._tag).toBe("snapshot");
              if (disabledRes._tag === "snapshot") {
                expect(disabledRes.snapshot.enabled).toBe(false);
                expect(disabledRes.snapshot.agentSendModes).toEqual({ "bot-auto": "auto" });
              }
              yield* email.action({ _tag: "setSettings", enabled: true });

              // Auto-send countdown can be cancelled before timeout.
              const cancelWaiter = yield* Effect.forkChild(
                email.requestSendConfirmation({
                  agentId: "bot-auto",
                  accountId: "acc-1",
                  to: ["bob@example.com"],
                  subject: "Countdown cancel",
                  body: "Stop me",
                  mode: "auto",
                  autoSendAfterMs: 5_000,
                }),
              );
              yield* Effect.yieldNow;
              const pending = (yield* email.snapshot()).pendingConfirmations?.[0];
              expect(pending?.mode).toBe("auto");
              expect(typeof pending?.autoSendAt).toBe("string");
              yield* email.action({
                _tag: "respondSendConfirmation",
                confirmationId: pending!.id,
                decision: "cancel",
              });
              expect((yield* Fiber.join(cancelWaiter)).decision).toBe("cancel");

              // Auto-send 10s countdown resolves to "send" with automatic: true when timer expires.
              const autoWaiter = yield* Effect.forkChild(
                email.requestSendConfirmation({
                  agentId: "bot-auto",
                  accountId: "acc-1",
                  to: ["bob@example.com"],
                  subject: "Countdown send",
                  body: "Auto go",
                  mode: "auto",
                }),
              );
              yield* Effect.yieldNow;
              yield* TestClock.adjust("10 seconds");
              const autoOutcome = yield* Fiber.join(autoWaiter);
              expect(autoOutcome.decision).toBe("send");
              expect(autoOutcome.automatic).toBe(true);

              // Manual Send click during an auto countdown resolves with automatic: false so it is not rejected even if auto-send is toggled off.
              const manualClickWaiter = yield* Effect.forkChild(
                email.requestSendConfirmation({
                  agentId: "bot-auto",
                  accountId: "acc-1",
                  to: ["bob@example.com"],
                  subject: "Manual click during countdown",
                  body: "Human approved",
                  mode: "auto",
                }),
              );
              yield* Effect.yieldNow;
              const pendingManual = (yield* email.snapshot()).pendingConfirmations?.[0];
              yield* email.action({
                _tag: "respondSendConfirmation",
                confirmationId: pendingManual!.id,
                decision: "send",
              });
              const manualOutcome = yield* Fiber.join(manualClickWaiter);
              expect(manualOutcome.decision).toBe("send");
              expect(manualOutcome.automatic).toBe(false);

              // Gmail attachments save into "email-files" with redirect: "error".
              const savedRes = yield* email.action({
                _tag: "saveAttachmentToWorkspace",
                agentId: "bot-auto",
                gmailId: "thread-1",
              });
              expect(savedRes._tag).toBe("savedAttachments");
              if (savedRes._tag === "savedAttachments") {
                expect(savedRes.ok).toBe(true);
                expect(savedRes.saved).toEqual([path.join("email-files", "report.txt")]);
              }
              expect(seenRedirects.every((r) => r === "error")).toBe(true);

              // Symlink inside workspace pointing outside workspace must be rejected via realPath.
              const outsideDir = yield* fs.makeTempDirectoryScoped({
                prefix: "t3-openbot-email-outside-",
              });
              yield* fs.symlink(outsideDir, path.join(workspaceDir, "escape-link"));
              const symlinkRes = yield* email.action({
                _tag: "saveAttachmentToWorkspace",
                agentId: "bot-auto",
                gmailId: "thread-1",
                subdir: "escape-link/nested",
              });
              expect(symlinkRes._tag).toBe("savedAttachments");
              if (symlinkRes._tag === "savedAttachments") {
                expect(symlinkRes.ok).toBe(false);
                expect(symlinkRes.error).toContain("escapes agent workspace");
              }

              // Gmail HTTP 500 is surfaced as an error rather than "not found".
              gmailMode = "500";
              const errRes = yield* email.action({
                _tag: "saveAttachmentToWorkspace",
                agentId: "bot-auto",
                gmailId: "thread-1",
              });
              expect(errRes._tag).toBe("savedAttachments");
              if (errRes._tag === "savedAttachments") {
                expect(errRes.ok).toBe(false);
                expect(errRes.error).toContain("500");
              }
            }),
          ).pipe(Effect.provide(cfgLayer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
