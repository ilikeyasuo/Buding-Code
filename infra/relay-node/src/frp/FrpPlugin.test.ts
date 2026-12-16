import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { FRP_SECRET_META, FRP_TUNNEL_ID_META } from "@t3tools/shared/frpConnectorToken";

import { handlePluginOperation } from "./FrpPlugin.ts";
import { FrpTunnels, type FrpTunnelRow } from "./FrpTunnels.ts";

const TUNNEL_DOMAIN = "t.example.com";

const tunnel: FrpTunnelRow = {
  id: "tunnel-a",
  name: "t3-prod-aaaa",
  secret: "secret-a",
  ingress: [
    { hostname: `t3-aaaa.${TUNNEL_DOMAIN}`, service: "http://127.0.0.1:3773" },
    { service: "http_status:404" },
  ],
  createdAt: "2026-12-09T00:00:00.000Z",
  deletedAt: null,
  connectedAt: null,
  connsInactiveAt: null,
};

const run = (
  op: string,
  content: unknown,
  rows: ReadonlyArray<FrpTunnelRow> = [tunnel],
  connected: Array<string> = [],
) =>
  handlePluginOperation({ op, content, tunnelDomain: TUNNEL_DOMAIN }).pipe(
    Effect.provide(
      Layer.succeed(
        FrpTunnels,
        FrpTunnels.of({
          find: (id) => Effect.succeed(rows.find((row) => row.id === id) ?? null),
          markConnected: (id) => Effect.sync(() => void connected.push(id)),
          markDisconnected: () => Effect.void,
          servesHostname: () => Effect.succeed(false),
          tunnelClient: {} as never,
        }),
      ),
    ),
  );

const metas = (secret = "secret-a", tunnelId = "tunnel-a") => ({
  [FRP_TUNNEL_ID_META]: tunnelId,
  [FRP_SECRET_META]: secret,
});

const newProxy = (overrides: Record<string, unknown> = {}) => ({
  user: { user: "", metas: metas() },
  proxy_name: "t3",
  proxy_type: "http",
  subdomain: "t3-aaaa",
  ...overrides,
});

describe("handlePluginOperation", () => {
  it.effect("admits a login with the tunnel's current secret", () =>
    Effect.gen(function* () {
      expect(yield* run("Login", { metas: metas() })).toEqual({ reject: false, unchange: true });
      expect((yield* run("Login", { metas: metas("stale") })).reject).toBe(true);
      expect((yield* run("Login", { metas: {} })).reject).toBe(true);
    }),
  );

  it.effect("refuses every operation for a deleted tunnel, so pings drop it", () =>
    Effect.gen(function* () {
      const deleted = [{ ...tunnel, deletedAt: "2026-12-09T01:00:00.000Z" }];
      expect((yield* run("Ping", { user: { metas: metas() } }, deleted)).reject).toBe(true);
      expect((yield* run("NewProxy", newProxy(), deleted)).reject).toBe(true);
    }),
  );

  it.effect("serves only the allocated subdomain over http", () =>
    Effect.gen(function* () {
      const connected: Array<string> = [];
      expect(yield* run("NewProxy", newProxy(), [tunnel], connected)).toEqual({
        reject: false,
        unchange: true,
      });
      expect(connected).toEqual(["tunnel-a"]);

      expect((yield* run("NewProxy", newProxy({ subdomain: "t3-bbbb" }))).reject).toBe(true);
      expect(
        (yield* run("NewProxy", newProxy({ proxy_type: "tcp", remote_port: 22 }))).reject,
      ).toBe(true);
      expect(
        (yield* run("NewProxy", newProxy({ custom_domains: ["relay.example.com"] }))).reject,
      ).toBe(true);
      expect((yield* run("NewProxy", newProxy({ locations: ["/api"] }))).reject).toBe(true);
      expect((yield* run("NewProxy", newProxy({ group: "shared" }))).reject).toBe(true);
    }),
  );

  it.effect("refuses operations the relay does not expect", () =>
    Effect.gen(function* () {
      expect((yield* run("NewUserConn", { user: { metas: metas() } })).reject).toBe(true);
    }),
  );
});
