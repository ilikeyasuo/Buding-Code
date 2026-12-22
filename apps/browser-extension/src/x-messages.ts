import {
  decodeXPageRules,
  decodeXReplyPayload,
  type XPageRules,
  type XReplyPayload,
} from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
import { isDynamicRecord, isString } from "./protocol.ts";

export const X_MESSAGE = "openbot-x";
export const X_PANEL_MESSAGE = "openbot-x-panel";
export const PANEL_PORT = "openbot-panel";
export const PANEL_WINDOW_MESSAGE = "openbot-panel-window:";
export const OPEN_X_CHAT_MESSAGE = "openbot-open-x-chat";
export const OUTBOX_FLUSH_MESSAGE = "openbot-x-outbox-flush";

export type XRequest =
  | { readonly kind: typeof X_MESSAGE; readonly action: "rules" }
  | { readonly kind: typeof X_MESSAGE; readonly action: "status" }
  | {
      readonly kind: typeof X_MESSAGE;
      readonly action: "send";
      readonly payload: XReplyPayload;
      readonly clientMessageId?: string;
    };

export interface XLabels {
  readonly armed: string;
  readonly sentTitle: string;
  readonly sentBody: string;
  readonly droppedTitle: string;
  readonly droppedBody: string;
}

export const DEFAULT_X_LABELS: XLabels = {
  armed: "Reply on X and send this post to your OpenBot X agent.",
  sentTitle: "Sent to OpenBot",
  sentBody: "Delivered after reconnecting.",
  droppedTitle: "X post could not be delivered",
  droppedBody: "Expired before OpenBot could be reached.",
};

const LABEL_KEYS = ["armed", "sentTitle", "sentBody", "droppedTitle", "droppedBody"] as const;

export interface XStatus {
  readonly ready: boolean;
  readonly labels: XLabels | null;
  readonly reason: string;
  readonly hint: string;
}

export type XNotReadyReason =
  | "signed-out"
  | "no-x-agent"
  | "panel-connecting"
  | "server-failed"
  | `server-failed (${string})`;

export type XStatusAnswer =
  | { readonly ready: true; readonly labels: XLabels }
  | { readonly ready: false; readonly reason: XNotReadyReason; readonly hint?: string };

export type XSendResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string; readonly reached: boolean };

export function decodeXRequest(value: unknown, kind: string): XRequest | null {
  if (!isDynamicRecord(value) || value.kind !== kind) return null;
  if (value.action === "rules" || value.action === "status") {
    return { kind: X_MESSAGE, action: value.action };
  }
  if (value.action !== "send") return null;
  const payload = decodeXReplyPayload(value.payload);
  if (!payload) return null;
  return isString(value.clientMessageId)
    ? { kind: X_MESSAGE, action: "send", payload, clientMessageId: value.clientMessageId }
    : { kind: X_MESSAGE, action: "send", payload };
}

export function decodeXRules(value: unknown): XPageRules | null {
  return isDynamicRecord(value) ? decodeXPageRules(value.rules) : null;
}

export function decodeXLabels(value: unknown): XLabels | null {
  if (!isDynamicRecord(value)) return null;
  const read = new Map<string, string>();
  for (const key of LABEL_KEYS) {
    const text = value[key];
    if (!isString(text)) return null;
    read.set(key, text.slice(0, 300));
  }
  return {
    armed: read.get("armed") ?? "",
    sentTitle: read.get("sentTitle") ?? "",
    sentBody: read.get("sentBody") ?? "",
    droppedTitle: read.get("droppedTitle") ?? "",
    droppedBody: read.get("droppedBody") ?? "",
  };
}

export function decodeXStatus(value: unknown): XStatus {
  if (!isDynamicRecord(value)) {
    return { ready: false, labels: null, reason: "no-answer", hint: "" };
  }
  if (value.ready !== true) {
    return {
      ready: false,
      labels: null,
      reason: isString(value.reason) ? value.reason.slice(0, 200) : "not-ready",
      hint: isString(value.hint) ? value.hint.slice(0, 500) : "",
    };
  }
  const labels = decodeXLabels(value.labels);
  return labels
    ? { ready: true, reason: "", labels, hint: "" }
    : { ready: false, labels: null, reason: "bad-answer", hint: "" };
}

export function decodeXSendResult(value: unknown): XSendResult | null {
  if (!isDynamicRecord(value)) return null;
  if (value.ok === true) return { ok: true };
  if (value.ok !== false || !isString(value.error)) return null;
  return { ok: false, error: value.error, reached: value.reached !== false };
}
