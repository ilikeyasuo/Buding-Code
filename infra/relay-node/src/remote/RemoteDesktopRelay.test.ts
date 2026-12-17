import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";

import * as RemoteDesktopRelay from "./RemoteDesktopRelay.ts";

const BASE_URL = "https://relay.buding.test";

function makeRelayHarness(options?: RemoteDesktopRelay.RemoteDesktopRelayOptions) {
  const layer = RemoteDesktopRelay.layerRoutesWithService(options).pipe(
    Layer.provide(SecureRandom.layerWebCrypto),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });

  const json = (path: string, init?: RequestInit) =>
    Effect.promise(async () => {
      const response = await handler(new Request(`${BASE_URL}${path}`, init));
      const body = (await response.json()) as Record<string, unknown>;
      return {
        status: response.status,
        headers: response.headers,
        body,
      };
    });

  return {
    json,
    dispose: () => Effect.promise(() => dispose()),
  };
}

describe("RemoteDesktopRelay", () => {
  it.effect(
    "registers hosts with secret protection, looks up codes with P2P vs force_relay, and relays WebRTC/control/frame signals",
    () =>
      Effect.gen(function* () {
        const harness = makeRelayHarness();
        try {
          // Register host with formatted 9-digit code.
          const reg = yield* harness.json("/v1/remote-desktop/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              remoteCode: "123 456 789",
              p2pEndpoints: ["100.64.10.2", "192.168.1.25"],
              authMode: "temp_or_permanent",
              hasPermanentPassword: true,
              desktopStatus: "ready",
              cliStatus: "ready",
              deviceName: "Studio Mac",
              platform: "darwin",
              ttlSeconds: 120,
            }),
          });
          expect(reg.status).toBe(200);
          expect(reg.body.registered).toBe(true);
          expect(reg.body.remoteCode).toBe("123 456 789");
          const hostSecret = String(reg.body.hostSecret);
          expect(hostSecret.length).toBeGreaterThan(16);

          // Another host without matching hostSecret cannot overwrite the code.
          const hijack = yield* harness.json("/v1/remote-desktop/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              remoteCode: "123456789",
              p2pEndpoints: ["203.0.113.99"],
              authMode: "temp_only",
              hasPermanentPassword: false,
            }),
          });
          expect(hijack.status).toBe(409);
          expect(hijack.body.error).toBe("code_conflict");

          // Heartbeat update with matching hostSecret succeeds.
          const heartbeat = yield* harness.json("/v1/remote-desktop/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              remoteCode: "123456789",
              hostSecret,
              p2pEndpoints: ["100.64.10.2"],
              authMode: "temp_or_permanent",
              hasPermanentPassword: true,
            }),
          });
          expect(heartbeat.status).toBe(200);

          // Lookup using normalized code (no spaces), prefer_p2p returns endpoints + relayTicket.
          const p2pLookup = yield* harness.json("/v1/remote-desktop/lookup", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "198.51.100.10",
            },
            body: JSON.stringify({
              remoteCode: "123456789",
              transportPreference: "prefer_p2p",
            }),
          });
          expect(p2pLookup.status).toBe(200);
          expect(p2pLookup.body.transport).toBe("p2p");
          expect(p2pLookup.body.p2pEndpoints).toEqual(["100.64.10.2"]);
          const sessionId = String(p2pLookup.body.sessionId);
          const relayTicket = String(p2pLookup.body.relayTicket);
          expect(sessionId.startsWith("rd-relay-")).toBe(true);
          expect(relayTicket.length).toBeGreaterThan(16);

          // Lookup with force_relay strips direct endpoints and forces relay transport.
          const relayLookup = yield* harness.json("/v1/remote-desktop/lookup", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "198.51.100.11",
            },
            body: JSON.stringify({
              remoteCode: "123 456 789",
              transportPreference: "force_relay",
            }),
          });
          expect(relayLookup.status).toBe(200);
          expect(relayLookup.body.transport).toBe("relay");
          expect(relayLookup.body.p2pEndpoints).toEqual([]);

          // Unauthorized signal post is rejected with 403.
          const unauthSignal = yield* harness.json(`/v1/remote-desktop/signal/${sessionId}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              signal: { _tag: "offer", sdp: "v=0..." },
            }),
          });
          expect(unauthSignal.status).toBe(403);

          // Viewer posts WebRTC offer + control event via x-relay-ticket.
          const offerPost = yield* harness.json(`/v1/remote-desktop/signal/${sessionId}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-relay-ticket": relayTicket,
            },
            body: JSON.stringify({
              signal: { _tag: "offer", sdp: "v=0\r\no=viewer" },
            }),
          });
          expect(offerPost.status).toBe(202);
          expect(offerPost.body.seq).toBe(1);
          expect(offerPost.body.sender).toBe("viewer");

          // Host polls with x-host-secret and posts WebRTC answer + fallback JPEG frame.
          const hostPoll = yield* harness.json(
            `/v1/remote-desktop/signal/${sessionId}?sinceSeq=0&excludeSelf=1`,
            {
              method: "GET",
              headers: { "x-host-secret": hostSecret },
            },
          );
          expect(hostPoll.status).toBe(200);
          const hostSignals = hostPoll.body.signals as ReadonlyArray<Record<string, unknown>>;
          expect(hostSignals).toHaveLength(1);
          const firstHostSignal = hostSignals[0]?.signal as Record<string, unknown> | undefined;
          expect(firstHostSignal?._tag).toBe("offer");

          const answerPost = yield* harness.json(`/v1/remote-desktop/signal/${sessionId}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-host-secret": hostSecret,
            },
            body: JSON.stringify({
              signal: { _tag: "answer", sdp: "v=0\r\no=host" },
            }),
          });
          expect(answerPost.status).toBe(202);
          expect(answerPost.body.seq).toBe(2);
          expect(answerPost.body.sender).toBe("host");

          const framePost = yield* harness.json(`/v1/remote-desktop/signal/${sessionId}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-host-secret": hostSecret,
            },
            body: JSON.stringify({
              signal: {
                _tag: "frame",
                mimeType: "image/jpeg",
                dataBase64: Buffer.from("jpeg-bytes").toString("base64"),
                width: 1280,
                height: 720,
                seq: 1,
              },
            }),
          });
          expect(framePost.status).toBe(202);

          // Viewer polls sinceSeq=1 with excludeSelf=1 and receives answer + frame only.
          const viewerPoll = yield* harness.json(
            `/v1/remote-desktop/signal/${sessionId}?sinceSeq=1&excludeSelf=1`,
            {
              method: "GET",
              headers: { "x-relay-ticket": relayTicket },
            },
          );
          expect(viewerPoll.status).toBe(200);
          const viewerSignals = viewerPoll.body.signals as ReadonlyArray<Record<string, unknown>>;
          expect(viewerSignals).toHaveLength(2);
          const firstViewerSignal = viewerSignals[0]?.signal as Record<string, unknown> | undefined;
          const secondViewerSignal = viewerSignals[1]?.signal as
            | Record<string, unknown>
            | undefined;
          expect(firstViewerSignal?._tag).toBe("answer");
          expect(secondViewerSignal?._tag).toBe("frame");
        } finally {
          yield* harness.dispose();
        }
      }),
  );

  it.effect("enforces per-IP and per-code lookup rate limits", () =>
    Effect.gen(function* () {
      const harness = makeRelayHarness({
        maxLookupsPerIp: 2,
        maxLookupsPerCode: 3,
        rateWindowMs: 60_000,
      });
      try {
        yield* harness.json("/v1/remote-desktop/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            remoteCode: "222 333 444",
            p2pEndpoints: ["192.168.1.9"],
            authMode: "temp_only",
            hasPermanentPassword: false,
          }),
        });

        // Two lookups from IP A succeed, 3rd from IP A hits per-IP 429.
        for (let i = 0; i < 2; i += 1) {
          const ok = yield* harness.json("/v1/remote-desktop/lookup", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "198.51.100.1",
            },
            body: JSON.stringify({ remoteCode: "222 333 444" }),
          });
          expect(ok.status).toBe(200);
        }

        const ipBlocked = yield* harness.json("/v1/remote-desktop/lookup", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.1",
          },
          body: JSON.stringify({ remoteCode: "222 333 444" }),
        });
        expect(ipBlocked.status).toBe(429);
        expect(ipBlocked.body.error).toBe("rate_limited");
        expect(ipBlocked.headers.get("retry-after")).not.toBeNull();

        // A different IP B gets the 3rd allowed lookup on the code, then IP C hits per-code 429.
        const thirdOk = yield* harness.json("/v1/remote-desktop/lookup", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.2",
          },
          body: JSON.stringify({ remoteCode: "222 333 444" }),
        });
        expect(thirdOk.status).toBe(200);

        const codeBlocked = yield* harness.json("/v1/remote-desktop/lookup", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.3",
          },
          body: JSON.stringify({ remoteCode: "222 333 444" }),
        });
        expect(codeBlocked.status).toBe(429);
        expect(codeBlocked.body.error).toBe("rate_limited");
      } finally {
        yield* harness.dispose();
      }
    }),
  );

  it.effect("enforces TTL expiry and bounded per-session signal queues", () =>
    Effect.gen(function* () {
      let nowMs = 1_700_000_000_000;
      const relay = yield* RemoteDesktopRelay.makeRemoteDesktopRelay({
        sessionTtlMs: 30_000,
        maxSignalsPerSession: 2,
        now: () => nowMs,
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto));

      const layer = RemoteDesktopRelay.layerRoutes.pipe(
        Layer.provide(Layer.succeed(RemoteDesktopRelay.RemoteDesktopRelay, relay)),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });

      const json = (path: string, init?: RequestInit) =>
        Effect.promise(async () => {
          const response = await handler(new Request(`${BASE_URL}${path}`, init));
          return {
            status: response.status,
            body: (await response.json()) as Record<string, unknown>,
          };
        });

      try {
        yield* json("/v1/remote-desktop/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            remoteCode: "888 777 666",
            p2pEndpoints: [],
            authMode: "temp_only",
            hasPermanentPassword: false,
            ttlSeconds: 15,
          }),
        });

        const lookup = yield* json("/v1/remote-desktop/lookup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ remoteCode: "888 777 666" }),
        });
        expect(lookup.status).toBe(200);
        const sessionId = String(lookup.body.sessionId);
        const relayTicket = String(lookup.body.relayTicket);

        // Push 3 ICE candidates into a queue capped at 2 → oldest is evicted.
        for (const idx of [1, 2, 3]) {
          const post = yield* json(`/v1/remote-desktop/signal/${sessionId}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-relay-ticket": relayTicket,
            },
            body: JSON.stringify({
              signal: { _tag: "ice", candidate: `candidate:${idx}` },
            }),
          });
          expect(post.status).toBe(202);
        }

        const polled = yield* json(`/v1/remote-desktop/signal/${sessionId}?sinceSeq=0`, {
          method: "GET",
          headers: { "x-relay-ticket": relayTicket },
        });
        const signals = polled.body.signals as ReadonlyArray<Record<string, unknown>>;
        expect(signals).toHaveLength(2);
        expect(signals[0]?.seq).toBe(2);
        expect(signals[1]?.seq).toBe(3);

        // Advance clock past host (15s) and session (30s) TTLs and prune.
        nowMs += 31_000;
        const pruned = yield* relay.pruneExpired;
        expect(pruned.hosts).toBe(1);
        expect(pruned.sessions).toBe(1);

        const expiredLookup = yield* json("/v1/remote-desktop/lookup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ remoteCode: "888 777 666" }),
        });
        expect(expiredLookup.status).toBe(404);

        const expiredPoll = yield* json(`/v1/remote-desktop/signal/${sessionId}?sinceSeq=0`, {
          method: "GET",
          headers: { "x-relay-ticket": relayTicket },
        });
        expect(expiredPoll.status).toBe(404);
      } finally {
        yield* Effect.promise(() => dispose());
      }
    }),
  );
});
