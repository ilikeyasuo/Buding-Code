import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  DEFAULT_NOTIFICATION_AWAY_SECONDS,
  makeNotificationRulesStore,
  NOTIFICATION_KINDS,
  notificationException,
} from "./NotificationRulesStore.ts";

describe("NotificationRulesStore", () => {
  it.effect(
    "persists rules under stateDir, enforces LWW defaults, and evaluates 30s active-desktop silence",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-notif-rules-" });

        const store = yield* makeNotificationRulesStore({ stateDir });
        yield* store.load();
        expect(store.get().saved).toBe(false);
        expect(store.get().defaults.awayAfterSeconds).toBe(DEFAULT_NOTIFICATION_AWAY_SECONDS);
        expect(store.get().defaults.phoneOnlyWhenAway).toBe(true);

        const nowMs = 1_700_000_000_000;
        // Desktop had input 10s ago (< 30s away threshold) => suppress phone push, allow computer.
        store.recordComputerInput("desktop-1", "member-a", 10, nowMs);
        expect(
          store.shouldPush({
            memberKey: "member-a",
            device: "phone",
            target: { kind: "reply", agentId: "bot-1", channelId: null },
            nowMs,
          }),
        ).toBe(false);
        expect(
          store.shouldPush({
            memberKey: "member-a",
            device: "computer",
            target: { kind: "reply", agentId: "bot-1", channelId: null },
            nowMs,
          }),
        ).toBe(true);

        // Once 30s have elapsed since last desktop input => allow phone push.
        expect(
          store.shouldPush({
            memberKey: "member-a",
            device: "phone",
            target: { kind: "reply", agentId: "bot-1", channelId: null },
            nowMs: nowMs + 20_000,
          }),
        ).toBe(true);

        // Mute agent-1 for replies, but mute-exempt "approval" still pushes.
        yield* store.setException(
          {
            ...notificationException("agent", "bot-1", "all"),
            mute: { until: nowMs + 60_000 },
          },
          "member-a",
        );
        expect(
          store.shouldPush({
            memberKey: "member-a",
            device: "computer",
            target: { kind: "reply", agentId: "bot-1", channelId: null },
            nowMs,
          }),
        ).toBe(false);
        expect(
          store.shouldPush({
            memberKey: "member-a",
            device: "computer",
            target: { kind: "approval", agentId: "bot-1", channelId: null },
            nowMs,
          }),
        ).toBe(true);

        // Persist updated defaults (phoneOnlyWhenAway: false) and verify LWW ignores older writes.
        yield* store.setDefaults(
          {
            kinds: [...NOTIFICATION_KINDS],
            phoneOnlyWhenAway: false,
            awayAfterSeconds: 60,
            updatedAt: 200,
          },
          "member-a",
        );
        yield* store.setDefaults(
          {
            kinds: [...NOTIFICATION_KINDS],
            phoneOnlyWhenAway: true,
            awayAfterSeconds: 30,
            updatedAt: 100,
          },
          "member-a",
        );

        // Reload in a fresh store instance to verify disk persistence.
        const reloaded = yield* makeNotificationRulesStore({ stateDir });
        yield* reloaded.load();
        const saved = reloaded.get("member-a");
        expect(saved.saved).toBe(true);
        expect(saved.defaults.phoneOnlyWhenAway).toBe(false);
        expect(saved.defaults.awayAfterSeconds).toBe(60);
        expect(saved.exceptions).toHaveLength(1);

        // With phoneOnlyWhenAway = false, even active desktop does not silence phone pushes.
        reloaded.recordComputerInput("desktop-1", "member-a", 1, nowMs);
        expect(
          reloaded.shouldPush({
            memberKey: "member-a",
            device: "phone",
            target: { kind: "approval", agentId: "bot-1", channelId: null },
            nowMs,
          }),
        ).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
