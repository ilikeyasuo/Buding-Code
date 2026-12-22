import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";

import { t3Platform } from "../../platform/native.ts";
import { resolveProxyUpstreamUrl } from "./remoteViewerProxyUrl.ts";
export { resolveProxyUpstreamUrl };

const TOKEN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const MAX_PENDING_WS_FRAMES = 64;
const MAX_PENDING_WS_BYTES = 2 * 1024 * 1024;
const textEncoder = new TextEncoder();

function frameByteLength(frame: string | ArrayBuffer): number {
  return typeof frame === "string" ? textEncoder.encode(frame).byteLength : frame.byteLength;
}

function generateProxyToken(length = 32): string {
  const bytes = new Uint8Array(t3Platform().randomBytes(length));
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += TOKEN_ALPHABET[bytes[i]! % TOKEN_ALPHABET.length]!;
  }
  return out;
}

export interface LoopbackViewerProxyHandle {
  readonly localUrl: string;
  readonly port: number;
  readonly token: string;
  readonly stop: () => Promise<void>;
}

/**
 * Bridges native loopback HTTP/1.1 + WebSocket viewer proxy events to an upstream remote desktop
 * viewer URL so the WebView loads from `http://127.0.0.1:<port>/<token>/...` without exposing
 * host credentials or cross-origin restrictions.
 */
export async function startLoopbackViewerProxy(
  upstreamUrl: string,
): Promise<LoopbackViewerProxyHandle> {
  const parsedUpstream = new URL(upstreamUrl);
  const origin = parsedUpstream.origin;
  const upstreamPath = `${parsedUpstream.pathname || "/"}${parsedUpstream.search}`;
  const token = generateProxyToken(32);
  const platform = t3Platform();
  const sockets = new Map<
    string,
    {
      readonly ws: WebSocket;
      readonly pendingFrames: Array<string | ArrayBuffer>;
      pendingBytes: number;
    }
  >();
  let stopped = false;

  const handleHttpRequest = async (payload: {
    readonly requestId?: string;
    readonly method?: string;
    readonly target?: string;
    readonly headers?: Record<string, string>;
    readonly bodyBase64?: string;
  }) => {
    if (stopped || !payload.requestId || !payload.target) return;
    const targetUrl = resolveProxyUpstreamUrl(payload.target, token, origin, "http");
    if (targetUrl === null) {
      if (!stopped) {
        platform.respondRemoteViewerProxy(payload.requestId, 403, "{}", "");
      }
      return;
    }
    const method = payload.method ?? "GET";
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
        platform.respondRemoteViewerProxy(
          payload.requestId,
          response.status,
          JSON.stringify(responseHeaders),
          Base64.encode(bytes),
        );
      }
    } catch {
      if (!stopped) {
        platform.respondRemoteViewerProxy(payload.requestId, 502, "{}", "");
      }
    }
  };

  const handleSocketOpen = (payload: { readonly socketId?: string; readonly target?: string }) => {
    if (stopped || !payload.socketId || !payload.target) return;
    const socketId = payload.socketId;
    const wsTargetUrl = resolveProxyUpstreamUrl(payload.target, token, origin, "ws");
    if (wsTargetUrl === null) {
      platform.closeRemoteViewerProxySocket(socketId, 1008, "Forbidden target");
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
          platform.sendRemoteViewerProxySocket(socketId, event.data, undefined);
        } else if (event.data instanceof ArrayBuffer) {
          platform.sendRemoteViewerProxySocket(
            socketId,
            undefined,
            Base64.encode(new Uint8Array(event.data)),
          );
        }
      };
      ws.onclose = (event) => {
        if (sockets.get(socketId) !== entry) return;
        entry.pendingFrames.length = 0;
        entry.pendingBytes = 0;
        sockets.delete(socketId);
        if (!stopped) {
          platform.closeRemoteViewerProxySocket(socketId, event.code || 1000, event.reason || "");
        }
      };
      ws.onerror = () => {
        if (sockets.get(socketId) !== entry) return;
        entry.pendingFrames.length = 0;
        entry.pendingBytes = 0;
        sockets.delete(socketId);
        if (!stopped) {
          platform.closeRemoteViewerProxySocket(socketId, 1011, "Upstream socket error");
        }
      };
    } catch {
      platform.closeRemoteViewerProxySocket(socketId, 1011, "Could not open upstream socket");
    }
  };

  const handleSocketMessage = (payload: {
    readonly socketId?: string;
    readonly text?: string;
    readonly binaryBase64?: string;
  }) => {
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
          platform.closeRemoteViewerProxySocket(
            payload.socketId,
            1009,
            "Pending WebSocket frame buffer exceeded",
          );
        }
        return;
      }
      entry.pendingFrames.push(frame);
      entry.pendingBytes += bytes;
    }
  };

  const handleSocketClose = (payload: {
    readonly socketId?: string;
    readonly code?: number;
    readonly reason?: string;
  }) => {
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

  platform.setRemoteViewerProxyEventListener((eventType, payloadJson) => {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(payloadJson) as Record<string, unknown>;
    } catch {
      return;
    }
    if (eventType === "onRequest") {
      void handleHttpRequest(payload);
    } else if (eventType === "onSocketOpen") {
      handleSocketOpen(payload);
    } else if (eventType === "onSocketMessage") {
      handleSocketMessage(payload);
    } else if (eventType === "onSocketClose") {
      handleSocketClose(payload);
    }
  });

  let port: number;
  try {
    port = await platform.startRemoteViewerProxy(token);
  } catch (error) {
    platform.setRemoteViewerProxyEventListener(undefined);
    throw error;
  }

  const normalizedPath = upstreamPath.startsWith("/") ? upstreamPath : `/${upstreamPath}`;
  const localUrl = `http://127.0.0.1:${port}/${token}${normalizedPath}`;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    platform.setRemoteViewerProxyEventListener(undefined);
    for (const entry of sockets.values()) {
      entry.pendingFrames.length = 0;
      entry.pendingBytes = 0;
      try {
        entry.ws.close(1001, "Proxy stopped");
      } catch {}
    }
    sockets.clear();
    try {
      await platform.stopRemoteViewerProxy();
    } catch {}
  };

  return { localUrl, port, token, stop };
}
