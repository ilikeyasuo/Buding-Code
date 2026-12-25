import { describe, expect, it } from "@effect/vitest";
import { AuthCollaboratorClientScopes, type AuthModelPolicy } from "@t3tools/contracts/auth";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { SandboxId } from "@t3tools/contracts/sandbox";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as SandboxAdminBridge from "./SandboxAdminBridge.ts";

const isSandboxAdminBridgeError = Schema.is(SandboxAdminBridge.SandboxAdminBridgeError);

const MODEL_POLICY: AuthModelPolicy = {
  allowedModels: [
    {
      providerKind: ProviderDriverKind.make("antigravity"),
      models: ["gemini-4-neon-medium"],
    },
  ],
};

const SECRET_TOKEN = "super-secret-admin-token-1234567890";

describe("SandboxAdminBridge", () => {
  it.effect(
    "encodes maxSessionExpiresAt as ISO JSON and decodes AuthPairingCredentialResult ISO timestamps",
    () =>
      Effect.gen(function* () {
        let capturedUrl = "";
        let capturedAuth = "";
        let capturedBody: Record<string, unknown> | undefined;

        const mockHttpClient = HttpClient.make((request) => {
          capturedUrl = request.url;
          capturedAuth = request.headers.authorization ?? "";
          if (request.body._tag === "Uint8Array") {
            capturedBody = JSON.parse(new TextDecoder().decode(request.body.body)) as Record<
              string,
              unknown
            >;
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  id: "link-json-1",
                  credential: "PAIR-JSON-5678",
                  label: "Guest",
                  expiresAt: "2026-12-26T10:00:00.000Z",
                  maxSessionExpiresAt: "2026-12-26T12:00:00.000Z",
                  modelPolicy: MODEL_POLICY,
                }),
                {
                  status: 200,
                  headers: { "content-type": "application/json" },
                },
              ),
            ),
          );
        });

        const bridgeLayer = SandboxAdminBridge.layer.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttpClient)),
        );
        const bridge = yield* Effect.service(SandboxAdminBridge.SandboxAdminBridge).pipe(
          Effect.provide(bridgeLayer),
        );

        const maxExpiry = DateTime.makeUnsafe("2026-12-26T12:00:00.000Z");
        const result = yield* bridge.createCollaboratorPairingCredential(
          {
            sandboxId: SandboxId.make("sb-json"),
            loopbackPort: 45123,
            adminToken: SECRET_TOKEN,
          },
          {
            label: "Guest",
            scopes: AuthCollaboratorClientScopes,
            modelPolicy: MODEL_POLICY,
            maxSessionExpiresAt: maxExpiry,
          },
        );

        expect(capturedUrl).toBe("http://127.0.0.1:45123/api/auth/pairing-token");
        expect(capturedAuth).toBe(`Bearer ${SECRET_TOKEN}`);
        expect(capturedBody?.maxSessionExpiresAt).toBe("2026-12-26T12:00:00.000Z");
        expect(result.id).toBe("link-json-1");
        expect(result.credential).toBe("PAIR-JSON-5678");
        expect(DateTime.formatIso(result.expiresAt)).toBe("2026-12-26T10:00:00.000Z");
        expect(
          result.maxSessionExpiresAt !== undefined
            ? DateTime.formatIso(result.maxSessionExpiresAt)
            : undefined,
        ).toBe("2026-12-26T12:00:00.000Z");
      }),
  );

  it.effect(
    "does not leak Authorization bearer token or raw HttpClientError on transport failures",
    () =>
      Effect.gen(function* () {
        const mockHttpClient = HttpClient.make((request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error(`connection refused with Bearer ${SECRET_TOKEN}`),
              }),
            }),
          ),
        );

        const bridgeLayer = SandboxAdminBridge.layer.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttpClient)),
        );
        const bridge = yield* Effect.service(SandboxAdminBridge.SandboxAdminBridge).pipe(
          Effect.provide(bridgeLayer),
        );

        const exit = yield* bridge
          .createCollaboratorPairingCredential(
            {
              sandboxId: SandboxId.make("sb-secret"),
              loopbackPort: 45123,
              adminToken: SECRET_TOKEN,
            },
            {
              scopes: AuthCollaboratorClientScopes,
              modelPolicy: MODEL_POLICY,
              maxSessionExpiresAt: DateTime.makeUnsafe("2026-12-26T12:00:00.000Z"),
            },
          )
          .pipe(Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          const failure = Cause.findErrorOption(exit.cause);
          expect(failure._tag).toBe("Some");
          if (failure._tag === "Some") {
            expect(isSandboxAdminBridgeError(failure.value)).toBe(true);
            expect(failure.value.message).not.toContain(SECRET_TOKEN);
            expect(JSON.stringify(failure.value)).not.toContain(SECRET_TOKEN);
            expect(JSON.stringify(failure.value)).not.toContain("authorization");
          }
        }
      }),
  );

  it.effect("waitForReady polls /.well-known/t3/environment until 2xx and times out cleanly", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const requestedUrls: Array<string> = [];
      const flakyClient = HttpClient.make((request) => {
        attempts += 1;
        requestedUrls.push(request.url);
        if (attempts < 3) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("starting", { status: 503 })),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 })),
        );
      });
      const flakyBridge = yield* Effect.service(SandboxAdminBridge.SandboxAdminBridge).pipe(
        Effect.provide(
          SandboxAdminBridge.layer.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, flakyClient)),
          ),
        ),
      );
      const readyFiber = yield* flakyBridge
        .waitForReady(
          { sandboxId: SandboxId.make("sb-ready"), loopbackPort: 45124 },
          { timeoutMs: 500, pollIntervalMs: 5 },
        )
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("5 millis");
      yield* TestClock.adjust("10 millis");
      yield* Fiber.join(readyFiber);
      expect(attempts).toBe(3);
      expect(requestedUrls[0]).toBe("http://127.0.0.1:45124/.well-known/t3/environment");

      const deadClient = HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new Error("connection refused"),
            }),
          }),
        ),
      );
      const deadBridge = yield* Effect.service(SandboxAdminBridge.SandboxAdminBridge).pipe(
        Effect.provide(
          SandboxAdminBridge.layer.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, deadClient)),
          ),
        ),
      );
      const timeoutFiber = yield* deadBridge
        .waitForReady(
          { sandboxId: SandboxId.make("sb-timeout"), loopbackPort: 45125 },
          { timeoutMs: 25, pollIntervalMs: 5 },
        )
        .pipe(Effect.exit, Effect.forkChild);
      yield* TestClock.adjust("5 millis");
      yield* TestClock.adjust("10 millis");
      yield* TestClock.adjust("10 millis");
      const exit = yield* Fiber.join(timeoutFiber);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it("isCollaboratorSession excludes cloud-connect and admin-permission owner sessions", () => {
    const base = {
      sessionId: "sess-1" as never,
      scopes: ["orchestration:read", "orchestration:operate"] as never,
      permissions: [
        "orchestration:read",
        "orchestration:operate",
        "settings:write",
        "providers:manage",
      ] as never,
      method: "dpop-access-token" as const,
      client: { label: "T3 Connect", deviceType: "desktop" as const, os: "macOS" },
      issuedAt: DateTime.makeUnsafe("2026-12-25T17:20:00.000Z"),
      expiresAt: DateTime.makeUnsafe("2026-12-25T18:20:00.000Z"),
      lastConnectedAt: DateTime.makeUnsafe("2026-12-25T17:20:00.000Z"),
      connected: true,
      current: false,
      pairingLinkId: "link-connect",
    };
    expect(SandboxAdminBridge.isCollaboratorSession({ ...base, subject: "cloud-connect" })).toBe(
      false,
    );
    expect(SandboxAdminBridge.isCollaboratorSession({ ...base, subject: "one-time-token" })).toBe(
      false,
    );
    expect(
      SandboxAdminBridge.isCollaboratorSession({
        ...base,
        subject: "one-time-token",
        permissions: ["orchestration:read", "orchestration:operate"] as never,
        modelPolicy: { allowedModels: [{ providerKind: "antigravity" as never, models: ["m1"] }] },
      }),
    ).toBe(true);
  });
});
