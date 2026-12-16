import * as Schema from "effect/Schema";

/**
 * A self-hosted relay keeps the `cloudflare_tunnel` provider kind on the wire and hands out
 * frp connector tokens instead of cloudflared ones. The prefix tells the two apart, since
 * cloudflared tokens are plain base64 JSON.
 */
const FRP_CONNECTOR_TOKEN_PREFIX = "frp1.";

/** frpc sends these as global `metadatas`; the relay's frps plugin checks them on every call. */
export const FRP_TUNNEL_ID_META = "t3_tunnel_id";
export const FRP_SECRET_META = "t3_secret";

export const FrpConnectorToken = Schema.Struct({
  serverAddr: Schema.NonEmptyString,
  serverPort: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
  /** The label under frps' `subDomainHost` that this environment may serve. */
  subdomain: Schema.NonEmptyString,
  /** The full public hostname, `<subdomain>.<subDomainHost>`. */
  hostname: Schema.NonEmptyString,
  tunnelId: Schema.NonEmptyString,
  secret: Schema.NonEmptyString,
  localHost: Schema.NonEmptyString,
  localPort: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
});
export type FrpConnectorToken = typeof FrpConnectorToken.Type;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(FrpConnectorToken));

export function isFrpConnectorToken(token: string): boolean {
  return token.startsWith(FRP_CONNECTOR_TOKEN_PREFIX);
}

export function encodeFrpConnectorToken(token: FrpConnectorToken): string {
  return `${FRP_CONNECTOR_TOKEN_PREFIX}${Buffer.from(JSON.stringify(token), "utf8").toString("base64url")}`;
}

export function decodeFrpConnectorToken(token: string): FrpConnectorToken | null {
  if (!isFrpConnectorToken(token)) return null;
  const json = Buffer.from(token.slice(FRP_CONNECTOR_TOKEN_PREFIX.length), "base64url").toString(
    "utf8",
  );
  const decoded = decodeJson(json);
  return decoded._tag === "Some" ? decoded.value : null;
}
