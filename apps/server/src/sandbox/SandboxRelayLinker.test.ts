import { describe, expect, it } from "@effect/vitest";
import { SandboxId } from "@t3tools/contracts/sandbox";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as SandboxAdminBridge from "./SandboxAdminBridge.ts";
import * as SandboxRelayLinker from "./SandboxRelayLinker.ts";

const isRelayLinkError = Schema.is(SandboxRelayLinker.SandboxRelayLinkError);

const ENDPOINT: SandboxAdminBridge.SandboxAdminEndpoint = {
  sandboxId: SandboxId.make("sb-relay-1"),
  loopbackPort: 45222,
  adminToken: "admin-secret-token-1234567890",
};

function makeRelayTestLayer(options: {
  readonly linkState?: unknown;
  readonly proof?: string;
  readonly onApplyConfig?: (payload: unknown) => void;
  readonly onRelayRequest?: (url: string, auth: string) => void;
  readonly relayEnvUrl?: string;
}) {
  const httpClient = HttpClient.make((request) => {
    const auth = request.headers.authorization ?? "";
    if (request.url === "http://127.0.0.1:45222/api/connect/link-state") {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(options.linkState ?? { linked: false }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }
    if (request.url === "http://127.0.0.1:45222/api/connect/link-proof") {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(options.proof ?? "signed-proof-jwt"), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }
    if (request.url === "http://127.0.0.1:45222/api/connect/relay-config") {
      if (request.body._tag === "Uint8Array") {
        options.onApplyConfig?.(JSON.parse(new TextDecoder().decode(request.body.body)));
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ linked: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }
    options.onRelayRequest?.(request.url, auth);
    if (request.url.endsWith("/v1/client/environment-link-challenges")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              challenge: "challenge-jwt-123",
              expiresAt: "2026-12-26T12:00:00.000Z",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      );
    }
    if (request.url.endsWith("/v1/client/environment-links")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              ok: true,
              cloudUserId: "user-1",
              environmentId: "env-sandbox-1",
              endpoint: {
                httpBaseUrl: "https://sb-live.buding-code.dingdingzi.top:18443",
                wsBaseUrl: "wss://sb-live.buding-code.dingdingzi.top:18443",
                providerKind: "cloudflare_tunnel",
              },
              endpointRuntime: null,
              relayIssuer: "https://api.buding-code.dingdingzi.top:18443",
              environmentCredential: "env-cred-jwt",
              cloudMintPublicKey: "cloud-mint-pub-key",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      );
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 })),
    );
  });

  const httpLayer = Layer.succeed(HttpClient.HttpClient, httpClient);
  const bridgeLayer = SandboxAdminBridge.layer.pipe(Layer.provide(httpLayer));
  const baseLayer = SandboxRelayLinker.layer.pipe(
    Layer.provide(Layer.mergeAll(httpLayer, bridgeLayer)),
  );
  return options.relayEnvUrl
    ? baseLayer.pipe(
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: { T3CODE_RELAY_URL: options.relayEnvUrl },
            }),
          ),
        ),
      )
    : baseLayer;
}

describe("SandboxRelayLinker", () => {
  it.effect("reuses an existing linked public URL without requiring relayAccessToken", () =>
    Effect.gen(function* () {
      const relayCalls: Array<string> = [];
      const linker = yield* Effect.service(SandboxRelayLinker.SandboxRelayLinker).pipe(
        Effect.provide(
          makeRelayTestLayer({
            linkState: {
              linked: true,
              endpoint: { httpBaseUrl: "https://sb-existing.buding-code.dingdingzi.top:18443" },
            },
            onRelayRequest: (url) => relayCalls.push(url),
          }),
        ),
      );

      const result = yield* linker.ensureLinked({ endpoint: ENDPOINT });
      expect(result).toEqual({
        publicUrl: "https://sb-existing.buding-code.dingdingzi.top:18443",
        alreadyLinked: true,
      });
      expect(relayCalls).toEqual([]);
    }),
  );

  it.effect(
    "completes challenge -> link-proof -> environment-links -> relay-config using Buding-Code self-hosted relay",
    () =>
      Effect.gen(function* () {
        const requests: Array<{ readonly url: string; readonly auth: string }> = [];
        let appliedRelayConfig: unknown;

        const linker = yield* Effect.service(SandboxRelayLinker.SandboxRelayLinker).pipe(
          Effect.provide(
            makeRelayTestLayer({
              relayEnvUrl: "https://api.buding-code.dingdingzi.top:18443",
              onRelayRequest: (url, auth) => requests.push({ url, auth }),
              onApplyConfig: (payload) => {
                appliedRelayConfig = payload;
              },
            }),
          ),
        );

        const result = yield* linker.ensureLinked({
          endpoint: ENDPOINT,
          relayAccessToken: "oidc-access-token",
        });

        expect(result).toEqual({
          publicUrl: "https://sb-live.buding-code.dingdingzi.top:18443",
          alreadyLinked: false,
        });
        expect(requests).toEqual([
          {
            url: "https://api.buding-code.dingdingzi.top:18443/v1/client/environment-link-challenges",
            auth: "Bearer oidc-access-token",
          },
          {
            url: "https://api.buding-code.dingdingzi.top:18443/v1/client/environment-links",
            auth: "Bearer oidc-access-token",
          },
        ]);
        expect(appliedRelayConfig).toBeDefined();
      }),
  );

  it.effect("fails with auth-required when not linked and relayAccessToken is missing", () =>
    Effect.gen(function* () {
      const linker = yield* Effect.service(SandboxRelayLinker.SandboxRelayLinker).pipe(
        Effect.provide(
          makeRelayTestLayer({
            relayEnvUrl: "https://api.buding-code.dingdingzi.top:18443",
          }),
        ),
      );

      const exit = yield* linker.ensureLinked({ endpoint: ENDPOINT }).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const err = Cause.findErrorOption(exit.cause);
        expect(err._tag).toBe("Some");
        if (err._tag === "Some" && isRelayLinkError(err.value)) {
          expect(err.value.reason).toBe("auth-required");
        }
      }
    }),
  );
});
