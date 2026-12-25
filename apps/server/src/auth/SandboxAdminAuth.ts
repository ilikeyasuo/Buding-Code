// oxlint-disable-next-line effecttsgo/node-builtin-import -- Reads the sandbox admin bootstrap token file synchronously at startup, matching ReusableDevAuth.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Keeps SessionStore free of extra FileSystem layer requirements.
import * as NodeFS from "node:fs";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Mac from "effect/crypto/Mac";
import * as DateTime from "effect/DateTime";

import type { ServerConfig } from "../config.ts";

export const SANDBOX_ADMIN_SESSION_PREFIX = "sandbox-admin-";
export const SANDBOX_ADMIN_SUBJECT = "sandbox-admin";
// The database schema requires an expiry for a configured bootstrap credential with no normal session TTL.
export const SANDBOX_ADMIN_SESSION_EXPIRES_AT = DateTime.makeUnsafe("9999-12-31T23:59:59.999Z");

export function resolveSandboxAdminAuth(
  config: Pick<ServerConfig["Service"], "sandboxAdminTokenFile">,
) {
  const filePath = config.sandboxAdminTokenFile?.trim();
  if (!filePath) {
    return undefined;
  }
  let raw: string;
  try {
    raw = NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
  const token = raw.trim();
  if (token.length < 32) {
    return undefined;
  }
  const hash = NodeCrypto.createHash("sha256").update(token).digest();
  const tokenId = hash.toString("hex");
  return {
    sessionId: AuthSessionId.make(`${SANDBOX_ADMIN_SESSION_PREFIX}${tokenId}`),
    matches: (credential: string) =>
      Mac.timingSafeEqual(hash, NodeCrypto.createHash("sha256").update(credential).digest()),
  };
}
