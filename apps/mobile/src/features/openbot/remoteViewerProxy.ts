import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import { requireOptionalNativeModule, type NativeModule } from "expo";
import * as Crypto from "expo-crypto";

import { resolveProxyUpstreamUrl } from "./remoteViewerProxyUrl";
export { resolveProxyUpstreamUrl };

const TOKEN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const MAX_PENDING_WS_FRAMES = 64;
const MAX_PENDING_WS_BYTES = 2 * 1024 * 1024;
const textEncoder = new TextEncoder();

interface ProxyRequestEvent {
  readonly requestId: string;
  readonly method: string;
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyBase64: string;
}

interface ProxySocketOpenEvent {
  readonly socketId: string;
  readonly target: string;
}

interface ProxySocketMessageEvent {
  readonly socketId: string;
  readonly text?: string;
  readonly binaryBase64?: string;
}

interface ProxySocketCloseEvent {
  readonly socketId: string;
  readonly code: number;
  readonly reason: string;
}

type ProxyModuleEvents = {
  onRequest: (event: ProxyRequestEvent) => void;
  onSocketOpen: (event: ProxySocketOpenEvent) => void;
  onSocketMessage: (event: ProxySocketMessageEvent) => void;
  onSocketClose: (event: ProxySocketCloseEvent) => void;
};

declare class OpenBotRemoteViewerProxyNativeModule extends NativeModule<ProxyModuleEvents> {
  start(token: string): Promise<number>;
  stop(): Promise<void>;
  respond(
    requestId: string,
    status: number,
    headers: Record<string, string>,
    bodyBase64: string,
  ): Promise<void>;
  socketSend(socketId: string, text: string | null, binaryBase64: string | null): Promise<void>;
  socketClose(socketId: string, code: number, reason: string): Promise<void>;
  setSecure(enabled: boolean): Promise<void>;
}

const nativeProxy = requireOptionalNativeModule<OpenBotRemoteViewerProxyNativeModule>(
  "OpenBotRemoteViewerProxy",
);

function frameByteLength(frame: string | ArrayBuffer): number {
  return typeof frame === "string" ? textEncoder.encode(frame).byteLength : frame.byteLength;
}

function generateProxyToken(length = 32): string {
  const bytes = Crypto.getRandomBytes(length);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += TOKEN_ALPHABET[bytes[i]! % TOKEN_ALPHABET.length]!;
  }
  return out;
}

export function isLoopbackViewerProxyAvailable(): boolean {
  return nativeProxy !== null;
}

export interface LoopbackViewerProxyHandle {
  readonly localUrl: string;
  readonly port: number;
  readonly token: string;
  readonly stop: () => Promise<void>;
}

/**
 * Bridges native loopback HTTP/1.1 + WebSocket viewer proxy events to an upstream remote desktop
 * viewer URL so the WebView loads from `http://127.0.0.1:<port>/<token>/...`.
 */
export async function startLoopbackViewerProxy(
  upstreamUrl: string,
): Promise<LoopbackViewerProxyHandle> {
  if (!nativeProxy) {
    throw new Error("Native loopback viewer proxy is unavailable in this build.");
  }
  const parsedUpstream = new URL(upstreamUrl);
  const origin = parsedUpstream.origin;
  const upstreamPath = `${parsedUpstream.pathname || "/"}${parsedUpstream.search}`;
  const token = generateProxyToken(32);
  const sockets = new Map<
    string,
    {
      readonly ws: WebSocket;
      readonly pendingFrames: Array<string | ArrayBuffer>;
      pendingBytes: number;
    }
  >();
  let stopped = false;

  const handleHttpRequest = async (payload: ProxyRequestEvent) => {
    if (stopped || !payload.requestId || !payload.target) return;
    const targetUrl = resolveProxyUpstreamUrl(payload.target, token, origin, "http");
    if (targetUrl === null) {
      if (!stopped) {
        await nativeProxy.respond(payload.requestId, 403, {}, "").catch(() => undefined);
      }
      return;
    }
    const method = payload.method || "GET";
    const forwardHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(payload.headers ?? {})) {
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "connection" || lower === "content-length") continue;
      forwardHeaders[key] = value;
    }
    try {
      const decodedBody =
        payload.bodyBase64 && payload.bodyBase64.length > 0 && method !== "GET" && method !== "HEAD"
          ? Base64.decode(payload.bodyBase64)
          : undefined;
      const bodyBuffer =
        decodedBody !== undefined && Result.isSuccess(decodedBody)
          ? new Uint8Array(decodedBody.success).buffer
          : undefined;
      const response = await fetch(targetUrl, {
        method,
        headers: forwardHeaders,
        ...(bodyBuffer ? { body: bodyBuffer as ArrayBuffer } : {}),
      });
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (
          lower === "transfer-encoding" ||
          lower === "content-encoding" ||
          lower === "connection"
        ) {
          return;
        }
        responseHeaders[key] = value;
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!stopped) {
        await nativeProxy
          .respond(payload.requestId, response.status, responseHeaders, Base64.encode(bytes))
          .catch(() => undefined);
      }
    } catch {
      if (!stopped) {
        await nativeProxy.respond(payload.requestId, 502, {}, "").catch(() => undefined);
      }
    }
  };

  const handleSocketOpen = (payload: ProxySocketOpenEvent) => {
    if (stopped || !payload.socketId || !payload.target) return;
    const socketId = payload.socketId;
    const wsTargetUrl = resolveProxyUpstreamUrl(payload.target, token, origin, "ws");
    if (wsTargetUrl === null) {
      void nativeProxy.socketClose(socketId, 1008, "Forbidden target").catch(() => undefined);
      return;
    }
    try {
      const ws = new WebSocket(wsTargetUrl);
      ws.binaryType = "arraybuffer";
      const entry = {
        ws,
        pendingFrames: [] as Array<string | ArrayBuffer>,
        pendingBytes: 0,
      };
      sockets.set(socketId, entry);
      ws.onopen = () => {
        if (stopped || sockets.get(socketId) !== entry) return;
        while (entry.pendingFrames.length > 0 && ws.readyState === WebSocket.OPEN) {
          const frame = entry.pendingFrames.shift()!;
          entry.pendingBytes = Math.max(0, entry.pendingBytes - frameByteLength(frame));
          ws.send(frame);
        }
        if (entry.pendingFrames.length === 0) {
          entry.pendingBytes = 0;
        }
      };
      ws.onmessage = (event) => {
        if (stopped || sockets.get(socketId) !== entry) return;
        if (typeof event.data === "string") {
          void nativeProxy.socketSend(socketId, event.data, null).catch(() => undefined);
        } else if (event.data instanceof ArrayBuffer) {
          void nativeProxy
            .socketSend(socketId, null, Base64.encode(new Uint8Array(event.data)))
            .catch(() => undefined);
        }
      };
      ws.onclose = (event) => {
        if (sockets.get(socketId) !== entry) return;
        entry.pendingFrames.length = 0;
        entry.pendingBytes = 0;
        sockets.delete(socketId);
        if (!stopped) {
          void nativeProxy
            .socketClose(socketId, event.code || 1000, event.reason || "")
            .catch(() => undefined);
        }
      };
      ws.onerror = () => {
        if (sockets.get(socketId) !== entry) return;
        entry.pendingFrames.length = 0;
        entry.pendingBytes = 0;
        sockets.delete(socketId);
        if (!stopped) {
          void nativeProxy
            .socketClose(socketId, 1011, "Upstream socket error")
            .catch(() => undefined);
        }
      };
    } catch {
      void nativeProxy
        .socketClose(socketId, 1011, "Could not open upstream socket")
        .catch(() => undefined);
    }
  };

  const handleSocketMessage = (payload: ProxySocketMessageEvent) => {
    if (stopped || !payload.socketId) return;
    const entry = sockets.get(payload.socketId);
    if (!entry) return;
    let frame: string | ArrayBuffer | undefined;
    if (typeof payload.text === "string") {
      frame = payload.text;
    } else if (typeof payload.binaryBase64 === "string") {
      const decoded = Base64.decode(payload.binaryBase64);
      if (Result.isSuccess(decoded)) {
        frame = new Uint8Array(decoded.success).buffer;
      }
    }
    if (frame === undefined) return;
    if (entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(frame);
    } else if (entry.ws.readyState === WebSocket.CONNECTING) {
      const bytes = frameByteLength(frame);
      if (
        entry.pendingFrames.length >= MAX_PENDING_WS_FRAMES ||
        entry.pendingBytes + bytes > MAX_PENDING_WS_BYTES
      ) {
        entry.pendingFrames.length = 0;
        entry.pendingBytes = 0;
        sockets.delete(payload.socketId);
        try {
          entry.ws.close(1000, "Pending WebSocket frame buffer exceeded");
        } catch {
          try {
            entry.ws.close();
          } catch {}
        }
        if (!stopped) {
          void nativeProxy
            .socketClose(payload.socketId, 1009, "Pending WebSocket frame buffer exceeded")
            .catch(() => undefined);
        }
        return;
      }
      entry.pendingFrames.push(frame);
      entry.pendingBytes += bytes;
    }
  };

  const handleSocketClose = (payload: ProxySocketCloseEvent) => {
    if (!payload.socketId) return;
    const entry = sockets.get(payload.socketId);
    sockets.delete(payload.socketId);
    if (!entry) return;
    entry.pendingFrames.length = 0;
    entry.pendingBytes = 0;
    if (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING) {
      try {
        entry.ws.close(payload.code ?? 1000, payload.reason ?? "");
      } catch {}
    }
  };

  const subscriptions = [
    nativeProxy.addListener("onRequest", (event) => {
      void handleHttpRequest(event);
    }),
    nativeProxy.addListener("onSocketOpen", handleSocketOpen),
    nativeProxy.addListener("onSocketMessage", handleSocketMessage),
    nativeProxy.addListener("onSocketClose", handleSocketClose),
  ];

  let port: number;
  try {
    port = await nativeProxy.start(token);
  } catch (error) {
    for (const subscription of subscriptions) subscription.remove();
    throw error;
  }

  const normalizedPath = upstreamPath.startsWith("/") ? upstreamPath : `/${upstreamPath}`;
  const localUrl = `http://127.0.0.1:${port}/${token}${normalizedPath}`;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    for (const subscription of subscriptions) subscription.remove();
    for (const entry of sockets.values()) {
      entry.pendingFrames.length = 0;
      entry.pendingBytes = 0;
      try {
        entry.ws.close(1001, "Proxy stopped");
      } catch {}
    }
    sockets.clear();
    await nativeProxy.stop().catch(() => undefined);
  };

  return { localUrl, port, token, stop };
}
