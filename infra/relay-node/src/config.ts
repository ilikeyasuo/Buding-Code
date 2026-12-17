import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export interface RelayNodeSettings {
  /** Public HTTPS origin clients and environments use for the relay, e.g. `https://relay.example.com`. */
  readonly publicUrl: string;
  readonly nodeName: string;
  readonly nodeRegion: string;
  readonly port: number;
  readonly databaseUrl: Redacted.Redacted<string>;
  /** Directory holding the relay's generated signing keys. */
  readonly dataDir: string;
  /** Hostnames `<label>.<tunnelDomain>` route to frps; must match frps `subDomainHost`. */
  readonly tunnelDomain: string;
  /** Namespace in tunnel labels, so several relays can share one tunnel domain. */
  readonly namespace: string;
  /** Address frpc dials, as reachable from environments. */
  readonly frpsAddr: string;
  readonly frpsPort: number;
  /** Loopback-only listener for frps server-plugin callbacks. */
  readonly frpPluginHost: string;
  readonly frpPluginPort: number;
  readonly oidc: {
    readonly issuer: string;
    /** API resource indicator; access tokens must carry it as `aud`. */
    readonly audience: string;
    readonly jwksUrl: string;
  };
}

const normalizeDomain = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/gu, "");

export const loadSettings = Effect.gen(function* () {
  const rawPublicUrl = yield* Config.String("RELAY_PUBLIC_URL");
  const publicUrl = normalizeSecureRelayUrl(rawPublicUrl);
  if (publicUrl === null) {
    return yield* Effect.die(new Error("RELAY_PUBLIC_URL must be an https:// origin."));
  }
  const issuer = (yield* Config.String("OIDC_ISSUER")).replace(/\/+$/u, "");
  const jwksUrl = Option.getOrElse(
    yield* Config.option(Config.String("OIDC_JWKS_URL")),
    () => `${issuer}/jwks`,
  );
  return {
    publicUrl,
    nodeName: yield* Config.String("RELAY_NODE_NAME").pipe(Config.withDefault("Primary Relay")),
    nodeRegion: yield* Config.String("RELAY_NODE_REGION").pipe(Config.withDefault("Auto-assigned")),
    port: yield* Config.Int("PORT").pipe(Config.withDefault(8787)),
    databaseUrl: yield* Config.Redacted("DATABASE_URL"),
    dataDir: yield* Config.String("RELAY_DATA_DIR").pipe(Config.withDefault("./data")),
    tunnelDomain: normalizeDomain(yield* Config.String("RELAY_TUNNEL_DOMAIN")),
    namespace: yield* Config.String("RELAY_NAMESPACE").pipe(Config.withDefault("t3")),
    frpsAddr: yield* Config.String("FRPS_PUBLIC_ADDR"),
    frpsPort: yield* Config.Int("FRPS_PUBLIC_PORT").pipe(Config.withDefault(7000)),
    frpPluginHost: yield* Config.String("FRP_PLUGIN_HOST").pipe(Config.withDefault("127.0.0.1")),
    frpPluginPort: yield* Config.Int("FRP_PLUGIN_PORT").pipe(Config.withDefault(8788)),
    oidc: {
      issuer,
      audience: yield* Config.String("OIDC_AUDIENCE").pipe(Config.withDefault(publicUrl)),
      jwksUrl,
    },
  } satisfies RelayNodeSettings;
});
