import * as Effect from "effect/Effect";

import { FRP_SECRET_META, FRP_TUNNEL_ID_META } from "@t3tools/shared/frpConnectorToken";

import { FrpTunnels, tunnelRoute } from "./FrpTunnels.ts";

export type FrpPluginResponse =
  | { readonly reject: true; readonly reject_reason: string }
  | { readonly reject: false; readonly unchange: true };

const allow: FrpPluginResponse = { reject: false, unchange: true };
const reject = (reason: string): FrpPluginResponse => ({ reject: true, reject_reason: reason });

type Metas = Readonly<Record<string, unknown>> | undefined;

function readMetas(value: unknown): Metas {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function secretsMatch(expected: string, actual: string): boolean {
  if (expected.length !== actual.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return difference === 0;
}

function isEmptyList(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

/**
 * Decides frps server-plugin calls. frps trusts any frpc holding its global token, so this
 * is what stops one environment from claiming another's hostname, a custom domain, or a
 * raw TCP port. Unknown operations are refused so a frps config change cannot open a path.
 */
export const handlePluginOperation = Effect.fn("RelayNode.FrpPlugin.handle")(function* (input: {
  readonly op: string;
  readonly content: unknown;
  readonly tunnelDomain: string;
}) {
  const tunnels = yield* FrpTunnels;
  const content = readMetas(input.content) ?? {};
  // Login carries metadata at the top level; every later operation nests it under `user`.
  const metas =
    input.op === "Login" ? readMetas(content.metas) : readMetas(readMetas(content.user)?.metas);
  const tunnelId = metas?.[FRP_TUNNEL_ID_META];
  const secret = metas?.[FRP_SECRET_META];
  if (typeof tunnelId !== "string" || typeof secret !== "string") {
    return reject("missing tunnel credentials");
  }
  const tunnel = yield* tunnels.find(tunnelId);
  if (tunnel === null || tunnel.deletedAt !== null || !secretsMatch(tunnel.secret, secret)) {
    if (input.op === "CloseProxy") return allow;
    return reject("unknown or revoked tunnel");
  }

  switch (input.op) {
    case "Login":
    case "Ping":
      return allow;
    case "NewProxy": {
      const route = tunnelRoute(tunnel, input.tunnelDomain);
      if (route === null) return reject("tunnel has no route");
      if (content.proxy_type !== "http") return reject("only http proxies are allowed");
      if (content.subdomain !== route.subdomain) return reject("subdomain not allocated");
      if (!isEmptyList(content.custom_domains)) return reject("custom domains are not allowed");
      if (!isEmptyList(content.locations)) return reject("path routing is not allowed");
      if (typeof content.group === "string" && content.group.length > 0) {
        return reject("load balancing groups are not allowed");
      }
      yield* tunnels.markConnected(tunnel.id);
      return allow;
    }
    case "CloseProxy":
      yield* tunnels.markDisconnected(tunnel.id);
      return allow;
    default:
      return reject(`operation ${input.op} is not allowed`);
  }
});
