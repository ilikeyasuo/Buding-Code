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

      yield* askUi.close();
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});
