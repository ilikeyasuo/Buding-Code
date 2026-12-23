import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  createStoredWatchRelayKeyPair,
  createWatchRelayKeyPair,
  decodeWatchCommand,
  diffWatchView,
  importWatchRelayPrivateKey,
  isRawP256PublicKey,
  openWatchReply,
  sealWatchRequest,
  shrunkWatchSnapshots,
  signWatchProof,
  WATCH_PROTOCOL_VERSION,
  WATCH_TICKET_AUDIENCE,
  watchAgentsWithinLimit,
  watchChannelsWithinLimit,
  watchProofMessage,
  WatchRelayError,
  WatchRelayService,
  watchSealedDigest,
  WatchWidgetPushService,
  type WatchAgentViewState,
  type WatchRelayWanted,
  type WatchSnapshot,
  type WatchTicketClaims,
} from "./watchRelay.ts";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

describe("watchRelay", () => {
  it("generates, exports, and re-imports P-256 watch relay keys", async () => {
    const stored = await createStoredWatchRelayKeyPair();
    expect(isRawP256PublicKey(stored.publicKey)).toBe(true);
    const imported = await importWatchRelayPrivateKey(stored.privateKey);
    expect(imported.type).toBe("private");
  });

  it.effect(
    "delivers sealed watch commands end-to-end, enforces replay/clock/proof checks, and seals replies",
    () =>
      Effect.gen(function* () {
        const nowMs = 1_760_000_000_000;
        const hostKey = yield* Effect.promise(() => createWatchRelayKeyPair());
        const clientSignPair = yield* Effect.promise(() =>
          crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
            "sign",
            "verify",
          ]),
        );
        const clientPublicKey = toBase64Url(
          new Uint8Array(
            yield* Effect.promise(() => crypto.subtle.exportKey("raw", clientSignPair.publicKey)),
          ),
        );

        let wanted: WatchRelayWanted = { wantedUntil: 0 };
        let acquired = 0;
        let released = 0;
        const executed: string[] = [];

        const service = new WatchRelayService({
          hostId: () => "host-1",
          key: Effect.succeed(hostKey),
          wanted: {
            load: () => Effect.succeed(wanted),
            get: () => wanted,
            set: (next) =>
              Effect.sync(() => {
                wanted = next;
              }),
          },
          ingress: {
            acquireWatchRelay: () => {
              acquired += 1;
              return () => {
                released += 1;
              };
            },
            authEpoch: () => 7,
          },
          verifyTicket: (ticket) =>
            ticket === "valid-ticket"
              ? Effect.succeed<WatchTicketClaims>({
                  aud: WATCH_TICKET_AUDIENCE,
                  jti: "ticket-jti-1",
                  watchSessionId: "watch-sess-1",
                  hostId: "host-1",
                  userId: "user-1",
                  membershipId: "member-1",
                  role: "owner",
                  authEpoch: 7,
                  clientPublicKey,
                  iat: Math.floor(nowMs / 1000),
                  exp: Math.floor(nowMs / 1000) + 600,
                })
              : Effect.fail(new WatchRelayError({ message: "bad ticket" })),
          member: (membershipId, role) => ({
            id: membershipId,
            userId: "user-1",
            role,
            disabled: false,
          }),
          commands: () => ({
            run: (_member, command, context) =>
              Effect.sync(() => {
                executed.push(`${command.type}:${context.language ?? "none"}`);
                const snapshot: WatchSnapshot = {
                  version: WATCH_PROTOCOL_VERSION,
                  state: "ready",
                  generatedAt: nowMs,
                  live: true,
                  paused: false,
                  accent: "#4f46e5",
                  language: context.language ?? "en",
                  text: {},
                  servers: [
                    { id: context.hostId, name: "Host", online: true, watchKey: context.watchKey },
                  ],
                  agents: [],
                  channels: [],
                };
                return { result: { ok: true }, snapshot };
              }),
          }),
          now: () => nowMs,
        });

        yield* service.start();
        const setup = yield* service.setup();
        expect(setup).toEqual({ hostId: "host-1", watchKey: hostKey.publicKey });
        expect(acquired).toBe(1);

        const responseKey = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
        const sealed = yield* Effect.promise(() =>
          sealWatchRequest(hostKey.publicKey, "host-1", "ticket-jti-1", {
            id: "req-12345678",
            ts: nowMs,
            responseKey,
            command: { type: "refresh", language: "zh-CN" },
          }),
        );
        const digest = yield* Effect.promise(() => watchSealedDigest(sealed));
        const proof = yield* Effect.promise(() =>
          signWatchProof(
            clientSignPair.privateKey,
            watchProofMessage("host-1", "ticket-jti-1", digest, nowMs),
          ),
        );

        const first = yield* service.deliver({
          ticket: "valid-ticket",
          ts: nowMs,
          sealed,
          proof,
        });
        expect(first.status).toBe(200);
        expect(first.sealed).toBeDefined();
        expect(executed).toEqual(["refresh:zh-CN"]);

        const openedReplyText = yield* Effect.promise(() =>
          openWatchReply(responseKey, "req-12345678", first.sealed!),
        );
        const openedReply = JSON.parse(openedReplyText) as { ok: boolean; snapshot: string };
        expect(openedReply.ok).toBe(true);
        expect((JSON.parse(openedReply.snapshot) as { language: string }).language).toBe("zh-CN");

        // Replaying the same request ID is rejected with 400.
        const replay = yield* service.deliver({
          ticket: "valid-ticket",
          ts: nowMs,
          sealed,
          proof,
        });
        expect(replay.status).toBe(400);

        // Invalid ticket is rejected with 401.
        const badTicket = yield* service.deliver({
          ticket: "bad-ticket",
          ts: nowMs,
          sealed,
          proof,
        });
        expect(badTicket.status).toBe(401);

        // Stale timestamp outside clock skew window is rejected with 401.
        const stale = yield* service.deliver({
          ticket: "valid-ticket",
          ts: nowMs - 10 * 60_000,
          sealed,
          proof,
        });
        expect(stale.status).toBe(401);

        yield* service.dispose();
        expect(released).toBe(1);
      }),
  );

  it("decodes watch commands, prioritizes waiting agents/active channels, and shrinks oversized snapshots", () => {
    expect(
      decodeWatchCommand(
        JSON.stringify({
          type: "widgetPush",
          token: "aabbccddeeff00112233445566778899",
          environment: "production",
        }),
      ),
    ).toEqual({
      type: "widgetPush",
      token: "aabbccddeeff00112233445566778899",
      environment: "production",
    });
    expect(
      decodeWatchCommand(JSON.stringify({ type: "send", serverId: "s", agentId: "a", text: "" })),
    ).toBeNull();

    const manyAgents = Array.from({ length: 50 }, (_, index) => ({
      serverId: "s1",
      id: `a-${index}`,
      state: index === 49 ? ("waiting" as const) : ("idle" as const),
    }));
    const boundedAgents = watchAgentsWithinLimit(manyAgents);
    expect(boundedAgents).toHaveLength(40);
    expect(boundedAgents.some((a) => a.id === "a-49")).toBe(true);

    const manyChannels = Array.from({ length: 25 }, (_, index) => ({
      id: `c-${index}`,
      unread: index === 24 ? 3 : 0,
      working: false,
    }));
    const boundedChannels = watchChannelsWithinLimit(manyChannels);
    expect(boundedChannels).toHaveLength(20);
    expect(boundedChannels.some((c) => c.id === "c-24")).toBe(true);

    const snapshot: WatchSnapshot = {
      version: WATCH_PROTOCOL_VERSION,
      state: "ready",
      generatedAt: 1,
      live: true,
      paused: false,
      accent: "#000",
      language: "en",
      text: {},
      servers: [],
      agents: Array.from({ length: 25 }, (_, index) => ({
        serverId: "s1",
        id: `a-${index}`,
        name: `Bot ${index}`,
        server: "Host",
        color: "#000",
        pinned: false,
        unread: 0,
        state: index === 0 ? "waiting" : "idle",
        detail: "detail",
        updated: null,
        turnId: null,
        reply: "x".repeat(500),
        wait: null,
      })),
    };
    const shrunk = shrunkWatchSnapshots(snapshot);
    expect(shrunk).toHaveLength(6);
    expect(shrunk[5]?.state === "ready" ? shrunk[5].agents.length : -1).toBe(1);
  });

  it.effect(
    "coalesces and dispatches watch widget and wear OS push notifications and prunes gone tokens",
    () =>
      Effect.gen(function* () {
        let view = new Map<string, WatchAgentViewState>([
          [
            "bot-1",
            {
              state: "idle",
              waits: [],
              reply: "m-1",
              updatedAt: "2026-12-23T00:00:00Z",
              unread: 0,
            },
          ],
        ]);
        const sentWidget: string[] = [];
        const sentWear: Array<{ token: string; urgent: boolean }> = [];

        const service = new WatchWidgetPushService({
          readView: () => view,
          memberActive: () => true,
          send: (push) =>
            Effect.sync(() => {
              sentWidget.push(push.token);
              return push.token === "deadbeefdeadbeef" ? "gone" : "sent";
            }),
          sendWear: (push) =>
            Effect.sync(() => {
              sentWear.push(push);
              return "sent";
            }),
        });

        yield* service.register(
          { id: "m-1", role: "owner" },
          { token: "deadbeefdeadbeef", environment: "production" },
        );
        yield* service.registerWear({ id: "m-1", role: "owner" }, "wear-token-1234567890abcdef");
        expect(service.tokenCount("m-1", "widget")).toBe(1);
        expect(service.tokenCount("m-1", "wear")).toBe(1);

        const nextView = new Map<string, WatchAgentViewState>([
          [
            "bot-1",
            {
              state: "waiting",
              waits: ["req-1"],
              reply: "m-1",
              updatedAt: "2026-12-23T00:01:00Z",
              unread: 1,
            },
          ],
        ]);
        expect(diffWatchView(view, nextView)).toBe("wait");
        view = nextView;
        yield* service.flushNow();
        yield* Effect.yieldNow;

        expect(sentWidget).toEqual(["deadbeefdeadbeef"]);
        expect(sentWear).toEqual([{ token: "wear-token-1234567890abcdef", urgent: true }]);
        expect(service.tokenCount("m-1", "widget")).toBe(0);
        expect(service.tokenCount("m-1", "wear")).toBe(1);

        yield* service.dispose();
        expect(service.tokenCount("m-1")).toBe(0);
      }),
  );
});
