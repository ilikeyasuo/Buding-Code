// oxlint-disable effecttsgo/crypto-random-uuid -- Standalone Obsidian plugin runs outside the Effect runtime.
import { type App, Platform, requestUrl } from "obsidian";
import { replaceSecretValueGroup } from "./redaction.ts";
import { isDynamicRecord, isString } from "./rpc-client.ts";
import {
  activeServer,
  normalizeServerUrl,
  type ParsedServerCredentials,
  parseServerCredentialsInput,
  readSession,
  removeServer,
  type SavedServer,
  type Session,
  setActiveServer,
  upsertServer,
} from "./session.ts";

export {
  activeServer,
  normalizeServerUrl,
  parseServerCredentialsInput,
  readSession,
  removeServer,
  setActiveServer,
  upsertServer,
  type ParsedServerCredentials,
  type SavedServer,
  type Session,
};

const SESSION = "openbot-session-v1";
const AUTH_TOKEN_EXCHANGE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange";
const AUTH_ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";
const AUTH_ENVIRONMENT_BOOTSTRAP_TOKEN_TYPE =
  "urn:t3:params:oauth:token-type:environment-bootstrap";

export function savedSession(app: App): Session | null {
  const value = app.secretStorage.getSecret(SESSION);
  if (!value) return null;
  try {
    return readSession(JSON.parse(value));
  } catch {
    return null;
  }
}

export function saveSession(app: App, session: Session | null): void {
  app.secretStorage.setSecret(SESSION, session ? JSON.stringify(session) : "");
}

export function protectSession(session: Session | null): void {
  replaceSecretValueGroup(
    SESSION,
    session ? [{ values: session.servers.map((server) => server.authToken) }] : [],
  );
}

export async function obsidianFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const { signal } = request;
  const body = request.body ? await request.text() : undefined;
  signal.throwIfAborted();
  return new Promise<Response>((resolve, reject) => {
    const abort = () =>
      reject(
        signal.reason instanceof Error ? signal.reason : new DOMException(undefined, "AbortError"),
      );
    signal.addEventListener("abort", abort, { once: true });
    requestUrl({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      ...(body !== undefined ? { body } : {}),
      throw: false,
    })
      .then(({ status, headers, arrayBuffer }) => {
        resolve(new Response(status === 204 ? null : arrayBuffer, { status, headers }));
      })
      .catch(reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

async function verifyBearerToken(serverUrl: string, token: string): Promise<boolean> {
  const response = await obsidianFetch(`${serverUrl}/api/auth/websocket-ticket`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return false;
  try {
    const parsed: unknown = await response.json();
    return isDynamicRecord(parsed) && isString(parsed.ticket) && parsed.ticket.trim().length > 0;
  } catch {
    return false;
  }
}

async function exchangePairingCredential(
  serverUrl: string,
  credential: string,
): Promise<string | null> {
  const body = new URLSearchParams({
    grant_type: AUTH_TOKEN_EXCHANGE_GRANT_TYPE,
    subject_token: credential,
    subject_token_type: AUTH_ENVIRONMENT_BOOTSTRAP_TOKEN_TYPE,
    requested_token_type: AUTH_ACCESS_TOKEN_TYPE,
    client_label: "Obsidian",
    client_device_type: Platform.isMobile ? "mobile" : "desktop",
  });
  const response = await obsidianFetch(`${serverUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  try {
    const parsed: unknown = await response.json();
    if (
      isDynamicRecord(parsed) &&
      isString(parsed.access_token) &&
      parsed.access_token.trim().length > 0
    ) {
      return parsed.access_token.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export async function authenticateServer(
  serverUrl: string,
  token: string,
  name?: string,
): Promise<SavedServer | null> {
  const normalizedUrl = normalizeServerUrl(serverUrl);
  const trimmedToken = token.trim();
  if (!normalizedUrl || !trimmedToken || /\s/u.test(trimmedToken)) return null;

  let authToken: string | null = null;
  if (await verifyBearerToken(normalizedUrl, trimmedToken)) {
    authToken = trimmedToken;
  } else {
    const exchanged = await exchangePairingCredential(normalizedUrl, trimmedToken);
    if (exchanged && (await verifyBearerToken(normalizedUrl, exchanged))) {
      authToken = exchanged;
    }
  }
  if (!authToken) return null;

  const fallbackName = new URL(normalizedUrl).host;
  return {
    id: crypto.randomUUID(),
    name: name?.trim() || fallbackName,
    serverUrl: normalizedUrl,
    authToken,
  };
}
