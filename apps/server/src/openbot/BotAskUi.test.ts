import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeBotAskUi } from "./BotAskUi.ts";

describe("BotAskUi", () => {
  it.effect("blocks until user responds, validates required/select fields, and supports skip", () =>
    Effect.gen(function* () {
      let changes = 0;
      const askUi = yield* makeBotAskUi(() => {
        changes += 1;
      });

      const fiber = yield* Effect.forkChild(
        askUi.requestInput({
          kind: "ask_ui",
          agentId: "bot-alpha",
          agentName: "Alpha",
          threadId: "thread-1",
          title: "Deploy to production?",
          message: "Select target region before deploying.",
          danger: true,
          fields: [
            {
              id: "region",
              label: "Region",
              kind: "select",
              options: ["us-east-1", "eu-west-1"],
              required: true,
            },
          ],
        }),
      );
      yield* Effect.yieldNow;

      const snap = askUi.snapshot();
      expect(snap.pendingRequests).toHaveLength(1);
      const req = snap.pendingRequests[0]!;
      expect(req.danger).toBe(true);
      expect(changes).toBeGreaterThan(0);

      // Missing required field is refused
      const missingField = yield* askUi
        .action({
          _tag: "respond",
          requestId: req.requestId,
          actionId: "confirm",
          values: {},
        })
        .pipe(Effect.flip);
      expect(missingField.reason).toBe("refused");

      // Valid response unblocks waiting fiber
      const afterRespond = yield* askUi.action({
        _tag: "respond",
        requestId: req.requestId,
        actionId: "confirm",
        values: { region: "eu-west-1" },
      });
      expect(afterRespond.snapshot.pendingRequests).toEqual([]);

      const decision = yield* Fiber.join(fiber);
      expect(decision).toEqual({
        status: "answered",
        requestId: req.requestId,
        actionId: "confirm",
        values: { region: "eu-west-1" },
      });

      // Skip flow
      const skipFiber = yield* Effect.forkChild(
        askUi.requestInput({
          kind: "acknowledge_request",
          agentId: "bot-alpha",
          agentName: "Alpha",
          title: "Refactor auth",
          message: "Plan steps",
          steps: ["Step 1", "Step 2"],
        }),
      );
      yield* Effect.yieldNow;
      const skipReq = askUi.snapshot().pendingRequests[0]!;
      yield* askUi.action({ _tag: "skip", requestId: skipReq.requestId });
      const skipDecision = yield* Fiber.join(skipFiber);
      expect(skipDecision).toEqual({ status: "skipped", requestId: skipReq.requestId });

      // Settled requests record answered & skipped cards in snapshot
      const settledSnap = askUi.snapshot();
      expect(settledSnap.settledRequests?.map((entry) => entry.status)).toEqual([
        "answered",
        "skipped",
      ]);

      // Extended field kinds (password, multi-choice, segmented) + secret redaction in settledRequests
      const extFiber = yield* Effect.forkChild(
        askUi.requestInput({
          kind: "ask_ui",
          agentId: "bot-alpha",
          agentName: "Alpha",
          title: "Configure release",
          message: "Provide token and targets.",
          fields: [
            {
              id: "apiToken",
              label: "API Token",
              kind: "password",
              secret: true,
              required: true,
            },
            {
              id: "targets",
              label: "Targets",
              kind: "choice",
              options: ["web", "desktop", "mobile"],
              multiple: true,
              required: true,
            },
            {
              id: "channel",
              label: "Channel",
              kind: "segmented",
              options: ["stable", "beta"],
              required: true,
            },
          ],
        }),
      );
      yield* Effect.yieldNow;
      const extReq = askUi.snapshot().pendingRequests[0]!;

      // Invalid option in multi-choice is refused
      const badChoice = yield* askUi
        .action({
          _tag: "respond",
          requestId: extReq.requestId,
          actionId: "confirm",
          values: {
            apiToken: "super-secret",
            targets: JSON.stringify(["web", "bogus"]),
            channel: "stable",
          },
        })
        .pipe(Effect.flip);
      expect(badChoice.reason).toBe("refused");

      // Valid extended response succeeds and redacts password field from settled snapshot
      const extRespond = yield* askUi.action({
        _tag: "respond",
        requestId: extReq.requestId,
        actionId: "confirm",
        values: {
          apiToken: "super-secret",
          targets: JSON.stringify(["web", "mobile"]),
          channel: "beta",
        },
      });
      const extDecision = yield* Fiber.join(extFiber);
      expect(extDecision).toEqual({
        status: "answered",
        requestId: extReq.requestId,
        actionId: "confirm",
        values: {
          apiToken: "super-secret",
          targets: JSON.stringify(["web", "mobile"]),
          channel: "beta",
        },
      });
      const settledExt = extRespond.snapshot.settledRequests?.at(-1);
      expect(settledExt?.status).toBe("answered");
      expect(settledExt?.values).toEqual({
        targets: JSON.stringify(["web", "mobile"]),
        channel: "beta",
      });

      // "decline" and "dismiss" actions bypass required-field validation just like "cancel"
      for (const exemptActionId of ["decline", "dismiss"] as const) {
        const exemptFiber = yield* Effect.forkChild(
          askUi.requestInput({
            kind: "ask_ui",
            agentId: "bot-alpha",
            agentName: "Alpha",
            title: "Confirm action",
            message: "Provide reason if proceeding.",
            fields: [
              {
                id: "reason",
                label: "Reason",
                kind: "text",
                required: true,
              },
            ],
            actions: [
              { id: "confirm", label: "Confirm", style: "primary" },
              { id: exemptActionId, label: exemptActionId, style: "secondary" },
            ],
          }),
        );
        yield* Effect.yieldNow;
        const exemptReq = askUi.snapshot().pendingRequests[0]!;
        yield* askUi.action({
          _tag: "respond",
          requestId: exemptReq.requestId,
          actionId: exemptActionId,
          values: {},
        });
        const exemptDecision = yield* Fiber.join(exemptFiber);
        expect(exemptDecision).toEqual({
          status: "answered",
          requestId: exemptReq.requestId,
          actionId: exemptActionId,
          values: {},
        });
      }

      // Multi-select array values, ghost/confirm buttons, and extended request metadata (CT-6)
      const richFiber = yield* Effect.forkChild(
        askUi.requestInput({
          kind: "ask_ui",
          agentId: "bot-alpha",
          agentName: "Alpha",
          title: "Deploy with preview",
          message: "Review changes before deploying.",
          preview: "diff --git a/app.ts b/app.ts",
          confirmHold: 1200,
          allowText: true,
          autoAnswer: { at: "2026-12-22T10:00:00.000Z", actionId: "confirm", allowed: true },
          outcome: "Deploy preview",
          respondedBy: { id: "user-1", name: "Alice" },
          fields: [
            {
              id: "targets",
              label: "Targets",
              kind: "choice",
              options: ["web", "mobile", "desktop"],
              multiple: true,
              required: true,
            },
          ],
          actions: [
            { id: "confirm", label: "Deploy", style: "primary", confirm: true },
            { id: "cancel", label: "Later", style: "ghost" },
          ],
        }),
      );
      yield* Effect.yieldNow;
      const richReq = askUi.snapshot().pendingRequests[0]!;
      expect(richReq.preview).toBe("diff --git a/app.ts b/app.ts");
      expect(richReq.confirmHold).toBe(1200);
      expect(richReq.allowText).toBe(true);
      expect(richReq.actions[0]?.confirm).toBe(true);
      expect(richReq.actions[1]?.style).toBe("ghost");

      const richRespond = yield* askUi.action({
        _tag: "respond",
        requestId: richReq.requestId,
        actionId: "confirm",
        values: { targets: ["web", "desktop"] },
      });
      const richDecision = yield* Fiber.join(richFiber);
      expect(richDecision).toEqual({
        status: "answered",
        requestId: richReq.requestId,
        actionId: "confirm",
        values: { targets: ["web", "desktop"] },
      });
      expect(richRespond.snapshot.settledRequests?.at(-1)?.values).toEqual({
        targets: ["web", "desktop"],
      });
      const settledRich = richRespond.snapshot.settledRequests?.at(-1);
      expect(settledRich?.autoAnswer).toEqual({
        at: "2026-12-22T10:00:00.000Z",
        actionId: "confirm",
        allowed: true,
      });
      expect(settledRich?.outcome).toBe("Deploy preview");
      expect(settledRich?.respondedBy).toEqual({ id: "user-1", name: "Alice" });

      // Action-level respondedBy overrides into settled snapshot
      const responderFiber = yield* Effect.forkChild(
        askUi.requestInput({
          kind: "ask_ui",
          agentId: "bot-alpha",
          agentName: "Alpha",
          title: "Approve release",
          message: "Confirm release.",
        }),
      );
      yield* Effect.yieldNow;
      const responderReq = askUi.snapshot().pendingRequests[0]!;
      const responderRes = yield* askUi.action(
        { _tag: "respond", requestId: responderReq.requestId, actionId: "confirm" },
        { id: "member-42", name: "Bob" },
      );
      yield* Fiber.join(responderFiber);
      expect(responderRes.snapshot.settledRequests?.at(-1)?.respondedBy).toEqual({
        id: "member-42",
        name: "Bob",
      });

      yield* askUi.close();
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect(
    "supports CT-6 choiceOptions, field.value defaults, confirmFields, and submitLabel",
    () =>
      Effect.gen(function* () {
        const askUi = yield* makeBotAskUi(() => {});

        // Validation: reject duplicate choiceOptions ids, multiple selected on single-choice,
        // preset value on secret field, invalid default option, and reserved confirmFields select key.
        const dupChoice = yield* askUi
          .requestInput({
            kind: "ask_ui",
            agentId: "bot-alpha",
            agentName: "Alpha",
            title: "Pick one",
            message: "Pick",
            fields: [
              {
                id: "plan",
                label: "Plan",
                kind: "choice",
                required: true,
                choiceOptions: [
                  { id: "pro", label: "Pro" },
                  { id: "pro", label: "Pro Duplicate" },
                ],
              },
            ],
          })
          .pipe(Effect.flip);
        expect(dupChoice.reason).toBe("refused");

        const multiPreselectSingle = yield* askUi
          .requestInput({
            kind: "ask_ui",
            agentId: "bot-alpha",
            agentName: "Alpha",
            title: "Pick one",
            message: "Pick",
            fields: [
              {
                id: "plan",
                label: "Plan",
                kind: "choice",
                required: true,
                choiceOptions: [
                  { id: "starter", label: "Starter", selected: true },
                  { id: "pro", label: "Pro", selected: true },
                ],
              },
            ],
          })
          .pipe(Effect.flip);
        expect(multiPreselectSingle.reason).toBe("refused");

        const secretWithDefault = yield* askUi
          .requestInput({
            kind: "ask_ui",
            agentId: "bot-alpha",
            agentName: "Alpha",
            title: "API Key",
            message: "Enter key",
            fields: [
              {
                id: "token",
                label: "Token",
                kind: "password",
                secret: true,
                value: "leaked",
                required: true,
              },
            ],
          })
          .pipe(Effect.flip);
        expect(secretWithDefault.reason).toBe("refused");

        const reservedConfirmKey = yield* askUi
          .requestInput({
            kind: "ask_ui",
            agentId: "bot-alpha",
            agentName: "Alpha",
            title: "Confirm",
            message: "Review",
            confirmFields: [{ label: "Bad", select: "action", options: ["a", "b"] }],
          })
          .pipe(Effect.flip);
        expect(reservedConfirmKey.reason).toBe("refused");

        // Full CT-6 card: choiceOptions (with meta + selected), field.value default, confirmFields, submitLabel
        const fiber = yield* Effect.forkChild(
          askUi.requestInput({
            kind: "ask_ui",
            agentId: "bot-alpha",
            agentName: "Alpha",
            title: "Publish site",
            message: "Review settings before publishing.",
            submitLabel: "Publish now",
            confirmFields: [
              { label: "Target", value: "docs.openbot.site" },
              { label: "Visibility", select: "visibility", options: ["public", "org", "private"] },
            ],
            fields: [
              {
                id: "region",
                label: "Region",
                kind: "select",
                options: ["us-east", "eu-west"],
                value: "eu-west",
                required: true,
              },
              {
                id: "addons",
                label: "Add-ons",
                kind: "choice",
                multiple: true,
                required: true,
                choiceOptions: [
                  { id: "cdn", label: "Edge CDN", meta: "Global caching", selected: true },
                  { id: "analytics", label: "Analytics", meta: "Privacy-first" },
                  { id: "ssl", label: "Auto SSL", selected: true },
                ],
              },
            ],
          }),
        );
        yield* Effect.yieldNow;

        const pendingReq = askUi.snapshot().pendingRequests[0]!;
        expect(pendingReq.submitLabel).toBe("Publish now");
        expect(pendingReq.actions[0]?.label).toBe("Publish now");
        expect(pendingReq.confirmFields).toEqual([
          { label: "Target", value: "docs.openbot.site" },
          { label: "Visibility", select: "visibility", options: ["public", "org", "private"] },
        ]);
        expect(pendingReq.fields[0]?.value).toBe("eu-west");
        expect(pendingReq.fields[1]?.choiceOptions).toEqual([
          { id: "cdn", label: "Edge CDN", meta: "Global caching", selected: true },
          { id: "analytics", label: "Analytics", meta: "Privacy-first" },
          { id: "ssl", label: "Auto SSL", selected: true },
        ]);

        // Invalid choiceOption id and invalid confirmFields select option are refused
        const invalidChoice = yield* askUi
          .action({
            _tag: "respond",
            requestId: pendingReq.requestId,
            actionId: "confirm",
            values: { addons: ["nonexistent"] },
          })
          .pipe(Effect.flip);
        expect(invalidChoice.reason).toBe("refused");

        const invalidConfirmSelect = yield* askUi
          .action({
            _tag: "respond",
            requestId: pendingReq.requestId,
            actionId: "confirm",
            values: { visibility: "unlisted" },
          })
          .pipe(Effect.flip);
        expect(invalidConfirmSelect.reason).toBe("refused");

        // Submitting with empty values applies field.value, choiceOptions selected, and first confirmFields option
        const responded = yield* askUi.action({
          _tag: "respond",
          requestId: pendingReq.requestId,
          actionId: "confirm",
          values: {},
        });
        const decision = yield* Fiber.join(fiber);
        expect(decision).toEqual({
          status: "answered",
          requestId: pendingReq.requestId,
          actionId: "confirm",
          values: {
            region: "eu-west",
            addons: ["cdn", "ssl"],
            visibility: "public",
          },
        });

        const settled = responded.snapshot.settledRequests?.at(-1);
        expect(settled?.request.submitLabel).toBe("Publish now");
        expect(settled?.request.confirmFields).toEqual(pendingReq.confirmFields);
        expect(settled?.request.fields[0]?.value).toBe("eu-west");
        expect(settled?.request.fields[1]?.choiceOptions).toEqual(
          pendingReq.fields[1]?.choiceOptions,
        );
        expect(settled?.values).toEqual({
          region: "eu-west",
          addons: ["cdn", "ssl"],
          visibility: "public",
        });

        yield* askUi.close();
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});
