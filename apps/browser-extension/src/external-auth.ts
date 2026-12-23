// oxlint-disable effecttsgo/global-date -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import { isBoolean, isDynamicRecord, isNumber, isString } from "./protocol.ts";
import { normalizeServerUrl } from "./storage.ts";

export const EXTERNAL_PING_TYPE = "buding.extension.ping";
export const EXTERNAL_SIGN_IN_TYPE = "buding.extension.signIn";
export const PENDING_SIGN_IN_KEY = "buding.client-browser.pending-sign-in.v1";

const MAX_AUTH_TOKEN_LENGTH = 4096;
const PENDING_SIGN_IN_TTL_MS = 10 * 60_000;

export interface ExternalSenderInfo {
  readonly origin?: string;
  readonly url?: string;
}

export type ExternalExtensionRequest =
  | {
      readonly type: typeof EXTERNAL_PING_TYPE;
      readonly senderOrigin: string;
    }
  | {
      readonly type: typeof EXTERNAL_SIGN_IN_TYPE;
      readonly senderOrigin: string;
      readonly serverUrl: string;
      readonly authToken: string;
      readonly sharingEnabled?: boolean;
    };

export interface PendingExternalSignIn {
  readonly senderOrigin: string;
  readonly serverUrl: string;
  readonly authToken: string;
  readonly sharingEnabled: boolean;
  readonly receivedAt: number;
}

export function extractSenderOrigin(sender: ExternalSenderInfo | undefined): string {
  const candidate = sender?.origin ?? sender?.url ?? "";
  if (!candidate || !URL.canParse(candidate)) return "";
  const parsed = new URL(candidate);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  return parsed.origin;
}

export function isTrustedWebOrigin(origin: string): boolean {
  if (!origin || !URL.canParse(origin)) return false;
  const parsed = new URL(origin);
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "app.t3.codes" || host.endsWith(".t3.codes");
}

export function isLoopbackOrigin(origin: string): boolean {
  if (!origin || !URL.canParse(origin)) return false;
  const parsed = new URL(origin);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export function isAllowedExternalSignInOrigin(senderOrigin: string, serverUrl: string): boolean {
  if (!senderOrigin || !URL.canParse(senderOrigin)) return false;
  const normalizedServer = normalizeServerUrl(serverUrl);
  if (!normalizedServer) return false;
  const serverOrigin = new URL(normalizedServer).origin;

  if (isTrustedWebOrigin(senderOrigin)) return true;
  if (senderOrigin === serverOrigin) return true;
  // Allow loopback dev web frontends (e.g. Vite on :5173) to pair only with loopback servers (e.g. :3773).
  if (isLoopbackOrigin(senderOrigin) && isLoopbackOrigin(serverOrigin)) return true;
  return false;
}

export type ExternalDecodeResult =
  | { readonly ok: true; readonly request: ExternalExtensionRequest }
  | { readonly ok: false; readonly error: string };

export function decodeExternalExtensionRequest(
  message: unknown,
  sender: ExternalSenderInfo | undefined,
): ExternalDecodeResult {
  const senderOrigin = extractSenderOrigin(sender);
  if (!senderOrigin) {
    return { ok: false, error: "Untrusted or missing sender origin." };
  }
  if (!isDynamicRecord(message) || !isString(message.type)) {
    return { ok: false, error: "Invalid external extension message." };
  }

  if (message.type === EXTERNAL_PING_TYPE) {
    return {
      ok: true,
      request: {
        type: EXTERNAL_PING_TYPE,
        senderOrigin,
      },
    };
  }

  if (message.type === EXTERNAL_SIGN_IN_TYPE) {
    if (!isString(message.serverUrl)) {
      return { ok: false, error: "Missing serverUrl." };
    }
    const serverUrl = normalizeServerUrl(message.serverUrl);
    if (!serverUrl) {
      return { ok: false, error: "Invalid serverUrl." };
    }
    if (!isAllowedExternalSignInOrigin(senderOrigin, serverUrl)) {
      return { ok: false, error: "Sender origin is not authorized for this serverUrl." };
    }
    if (!isString(message.authToken)) {
      return { ok: false, error: "Missing authToken." };
    }
    const authToken = message.authToken.trim();
    if (!authToken || authToken.length > MAX_AUTH_TOKEN_LENGTH || /\s/u.test(authToken)) {
      return { ok: false, error: "Invalid authToken." };
    }
    return {
      ok: true,
      request: {
        type: EXTERNAL_SIGN_IN_TYPE,
        senderOrigin,
        serverUrl,
        authToken,
        ...(isBoolean(message.sharingEnabled) ? { sharingEnabled: message.sharingEnabled } : {}),
      },
    };
  }

  return { ok: false, error: `Unsupported external message type: ${message.type}` };
}

export async function readPendingExternalSignIn(
  now = Date.now(),
): Promise<PendingExternalSignIn | null> {
  const stored = (await chrome.storage.local.get(PENDING_SIGN_IN_KEY))[PENDING_SIGN_IN_KEY];
  if (!isDynamicRecord(stored)) return null;
  if (
    !isString(stored.senderOrigin) ||
    !isString(stored.serverUrl) ||
    !isString(stored.authToken) ||
    !isNumber(stored.receivedAt)
  ) {
    return null;
  }
  if (now - stored.receivedAt > PENDING_SIGN_IN_TTL_MS) {
    await clearPendingExternalSignIn();
    return null;
  }
  const serverUrl = normalizeServerUrl(stored.serverUrl);
  const authToken = stored.authToken.trim();
  if (!serverUrl || !authToken || !isAllowedExternalSignInOrigin(stored.senderOrigin, serverUrl)) {
    return null;
  }
  return {
    senderOrigin: stored.senderOrigin,
    serverUrl,
    authToken,
    sharingEnabled: isBoolean(stored.sharingEnabled) ? stored.sharingEnabled : true,
    receivedAt: stored.receivedAt,
  };
}

export async function writePendingExternalSignIn(pending: PendingExternalSignIn): Promise<void> {
  await chrome.storage.local.set({
    [PENDING_SIGN_IN_KEY]: {
      senderOrigin: pending.senderOrigin,
      serverUrl: pending.serverUrl,
      authToken: pending.authToken,
      sharingEnabled: pending.sharingEnabled,
      receivedAt: pending.receivedAt,
    },
  });
}

export async function clearPendingExternalSignIn(): Promise<void> {
  await chrome.storage.local.remove(PENDING_SIGN_IN_KEY);
}
