export const CLIENT_BROWSER_LIMITS = {
  tabs: 50,
  tabId: 64,
  url: 8_192,
  title: 500,
  agentName: 200,
  commandId: 128,
  css: 2_000,
  targetText: 500,
  typeText: 50_000,
  key: 128,
  scroll: 100_000,
  waitMs: 30_000,
  coordinate: 100_000,
  resultText: 64_000,
  image: 800_000,
  error: 2_000,
} as const;

export const CLIENT_BROWSER_ROUTES = {
  register: "/api/openbot/client-browser/register",
  poll: "/api/openbot/client-browser/poll",
  result: "/api/openbot/client-browser/result",
  disconnect: "/api/openbot/client-browser/disconnect",
} as const;

export const CLIENT_BROWSER_COMMAND_TIMEOUT_MS = 120_000;

export const CLIENT_BROWSER_FAILURE_CODES = [
  "denied",
  "not-shared",
  "not-found",
  "timeout",
  "failed",
] as const;
export type ClientBrowserFailureCode = (typeof CLIENT_BROWSER_FAILURE_CODES)[number];

export interface ClientTab {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly active?: boolean;
  readonly windowId?: number;
}

export type ClientBrowserTarget =
  | { readonly ref: string }
  | { readonly css: string }
  | { readonly text: string }
  | { readonly x: number; readonly y: number };

export interface ClientBrowserScriptStep {
  readonly action:
    | "navigate"
    | "click"
    | "type"
    | "press"
    | "press_key"
    | "scroll"
    | "wait_for"
    | "snapshot"
    | "evaluate";
  readonly url?: string;
  readonly direction?: "back" | "forward" | "reload";
  readonly target?: ClientBrowserTarget;
  readonly text?: string;
  readonly submit?: boolean;
  readonly key?: string;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly ms?: number;
  readonly expression?: string;
}

export type ClientBrowserCommand =
  | { readonly kind: "list_tabs" }
  | { readonly kind: "open"; readonly url: string }
  | { readonly kind: "open_tab"; readonly url: string }
  | { readonly kind: "navigate"; readonly tabId: string; readonly url: string }
  | {
      readonly kind: "navigate";
      readonly tabId: string;
      readonly direction: "back" | "forward" | "reload";
    }
  | { readonly kind: "snapshot"; readonly tabId: string }
  | { readonly kind: "screenshot"; readonly tabId: string }
  | { readonly kind: "click"; readonly tabId: string; readonly target: ClientBrowserTarget }
  | {
      readonly kind: "type";
      readonly tabId: string;
      readonly target: ClientBrowserTarget;
      readonly text: string;
      readonly submit: boolean;
    }
  | { readonly kind: "press"; readonly tabId: string; readonly key: string }
  | { readonly kind: "press_key"; readonly tabId: string; readonly key: string }
  | {
      readonly kind: "scroll";
      readonly tabId: string;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | { readonly kind: "wait_for"; readonly tabId: string; readonly text: string }
  | { readonly kind: "wait_for"; readonly tabId: string; readonly ms: number }
  | { readonly kind: "close_tab"; readonly tabId: string }
  | { readonly kind: "evaluate"; readonly tabId: string; readonly expression: string }
  | {
      readonly kind: "run_script";
      readonly tabId: string;
      readonly steps: readonly ClientBrowserScriptStep[];
      readonly stopOnError?: boolean;
      readonly finalSnapshot?: boolean;
    };

export interface PendingBrowserCommand {
  readonly requestId: string;
  readonly sessionId: string;
  readonly chromeKey: string;
  readonly memberId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly command: ClientBrowserCommand;
  readonly createdAt: string;
}

export interface ClientBrowserResultData {
  readonly text?: string | null;
  readonly image?: string | null;
  readonly tab?: ClientTab | null;
}

export type ClientBrowserResultPayload =
  | {
      readonly requestId: string;
      readonly sessionId: string;
      readonly ok: true;
      readonly result: ClientBrowserResultData;
    }
  | {
      readonly requestId: string;
      readonly sessionId: string;
      readonly ok: false;
      readonly code: ClientBrowserFailureCode;
      readonly error: string;
    };

export const ASK_KINDS = ["site", "password", "payment", "download", "sign-in"] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export const ASK_CHOICES = ["once", "always", "deny"] as const;
export type AskChoice = (typeof ASK_CHOICES)[number];

export interface BrowserAsk {
  readonly id: string;
  readonly agentName: string;
  readonly site: string;
  readonly kind: AskKind;
  readonly action: ClientBrowserCommand["kind"];
  readonly detail: string;
}

export interface OverlayLabels {
  readonly working: string;
  readonly takeOver: string;
  readonly userControl: string;
  readonly done: string;
}

export type DynamicRecord = Record<string, unknown>;

export const isDynamicRecord = (value: unknown): value is DynamicRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isString = (value: unknown): value is string => typeof value === "string";
export const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
export const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

export const isWebUrl = (url: string | undefined): url is string =>
  Boolean(url && /^https?:\/\//iu.test(url));

export function sanitizePresenceUrl(url: string): string {
  if (!url || !URL.canParse(url)) return "";
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  parsed.search = "";
  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";
  return parsed.toString().slice(0, CLIENT_BROWSER_LIMITS.url);
}

function invalid(reason: string): never {
  throw new Error(reason);
}

function boundedText(value: unknown, max: number, min = 0): string {
  if (!isString(value) || value.length < min || value.length > max) {
    invalid("Invalid text field in client-browser payload.");
  }
  return value;
}

function boundedNumber(value: unknown, max: number, min = -max): number {
  if (!isNumber(value) || value < min || value > max) {
    invalid("Invalid numeric field in client-browser payload.");
  }
  return value;
}

function validTabId(value: unknown): string {
  if (!isString(value) || !/^[A-Za-z0-9_-]{1,64}$/u.test(value)) {
    invalid("Invalid tabId in client-browser command.");
  }
  return value;
}

function validWebUrl(value: unknown): string {
  const url = boundedText(value, CLIENT_BROWSER_LIMITS.url, 1);
  if (!URL.canParse(url) || !/^https?:$/u.test(new URL(url).protocol)) {
    invalid("Only http and https URLs are supported.");
  }
  return url;
}

function decodeTarget(value: unknown): ClientBrowserTarget {
  if (!isDynamicRecord(value)) invalid("Invalid target.");
  if ("ref" in value) return { ref: boundedText(value.ref, 128, 1) };
  if ("css" in value) return { css: boundedText(value.css, CLIENT_BROWSER_LIMITS.css, 1) };
  if ("text" in value)
    return { text: boundedText(value.text, CLIENT_BROWSER_LIMITS.targetText, 1) };
  if ("x" in value && "y" in value) {
    return {
      x: boundedNumber(value.x, CLIENT_BROWSER_LIMITS.coordinate, 0),
      y: boundedNumber(value.y, CLIENT_BROWSER_LIMITS.coordinate, 0),
    };
  }
  invalid("Unsupported target selector.");
}

export function decodeCommand(value: unknown): ClientBrowserCommand {
  if (!isDynamicRecord(value) || !isString(value.kind)) {
    invalid("Missing command kind.");
  }
  switch (value.kind) {
    case "list_tabs":
      return { kind: "list_tabs" };
    case "open":
    case "open_tab":
      return { kind: value.kind, url: validWebUrl(value.url) };
    case "navigate": {
      const tabId = validTabId(value.tabId);
      if (value.url !== undefined) return { kind: "navigate", tabId, url: validWebUrl(value.url) };
      if (
        value.direction === "back" ||
        value.direction === "forward" ||
        value.direction === "reload"
      ) {
        return { kind: "navigate", tabId, direction: value.direction };
      }
      invalid("Navigate command requires url or direction.");
    }
    case "snapshot":
    case "screenshot":
    case "close_tab":
      return { kind: value.kind, tabId: validTabId(value.tabId) };
    case "click":
      return {
        kind: "click",
        tabId: validTabId(value.tabId),
        target: decodeTarget(value.target),
      };
    case "type":
      return {
        kind: "type",
        tabId: validTabId(value.tabId),
        target: decodeTarget(value.target),
        text: boundedText(value.text, CLIENT_BROWSER_LIMITS.typeText),
        submit: value.submit === true,
      };
    case "press":
    case "press_key":
      return {
        kind: value.kind,
        tabId: validTabId(value.tabId),
        key: boundedText(value.key, CLIENT_BROWSER_LIMITS.key, 1),
      };
    case "scroll":
      return {
        kind: "scroll",
        tabId: validTabId(value.tabId),
        deltaX: boundedNumber(value.deltaX, CLIENT_BROWSER_LIMITS.scroll),
        deltaY: boundedNumber(value.deltaY, CLIENT_BROWSER_LIMITS.scroll),
      };
    case "wait_for": {
      const tabId = validTabId(value.tabId);
      if (value.text !== undefined) {
        return {
          kind: "wait_for",
          tabId,
          text: boundedText(value.text, CLIENT_BROWSER_LIMITS.targetText, 1),
        };
      }
      return {
        kind: "wait_for",
        tabId,
        ms: boundedNumber(value.ms, CLIENT_BROWSER_LIMITS.waitMs, 0),
      };
    }
    case "evaluate": {
      const expr = value.expression ?? value.script;
      return {
        kind: "evaluate",
        tabId: validTabId(value.tabId),
        expression: boundedText(expr, CLIENT_BROWSER_LIMITS.typeText, 1),
      };
    }
    case "run_script": {
      const tabId = validTabId(value.tabId);
      if (!Array.isArray(value.steps) || value.steps.length === 0 || value.steps.length > 200) {
        invalid("run_script requires 1 to 200 steps.");
      }
      const steps: ClientBrowserScriptStep[] = value.steps.map((raw) => {
        if (!isDynamicRecord(raw) || !isString(raw.action)) {
          invalid("Invalid run_script step.");
        }
        switch (raw.action) {
          case "navigate": {
            if (raw.url !== undefined) return { action: "navigate", url: validWebUrl(raw.url) };
            if (
              raw.direction === "back" ||
              raw.direction === "forward" ||
              raw.direction === "reload"
            ) {
              return { action: "navigate", direction: raw.direction };
            }
            invalid("run_script navigate step requires url or direction.");
          }
          case "click":
            return { action: "click", target: decodeTarget(raw.target) };
          case "type":
            return {
              action: "type",
              target: decodeTarget(raw.target),
              text: boundedText(raw.text, CLIENT_BROWSER_LIMITS.typeText),
              submit: raw.submit === true,
            };
          case "press":
          case "press_key":
            return {
              action: raw.action,
              key: boundedText(raw.key, CLIENT_BROWSER_LIMITS.key, 1),
            };
          case "scroll":
            return {
              action: "scroll",
              deltaX: boundedNumber(raw.deltaX ?? 0, CLIENT_BROWSER_LIMITS.scroll),
              deltaY: boundedNumber(raw.deltaY ?? 0, CLIENT_BROWSER_LIMITS.scroll),
            };
          case "wait_for":
            if (raw.text !== undefined) {
              return {
                action: "wait_for",
                text: boundedText(raw.text, CLIENT_BROWSER_LIMITS.targetText, 1),
              };
            }
            return {
              action: "wait_for",
              ms: boundedNumber(raw.ms, CLIENT_BROWSER_LIMITS.waitMs, 0),
            };
          case "snapshot":
            return { action: "snapshot" };
          case "evaluate":
            return {
              action: "evaluate",
              expression: boundedText(
                raw.expression ?? raw.script,
                CLIENT_BROWSER_LIMITS.typeText,
                1,
              ),
            };
          default:
            invalid(`Unsupported run_script step action: ${raw.action}`);
        }
      });
      return {
        kind: "run_script",
        tabId,
        steps,
        ...(isBoolean(value.stopOnError) ? { stopOnError: value.stopOnError } : {}),
        ...(isBoolean(value.finalSnapshot) ? { finalSnapshot: value.finalSnapshot } : {}),
      };
    }
    default:
      invalid(`Unsupported client-browser command kind: ${value.kind}`);
  }
}

export function decodePendingCommand(value: unknown): PendingBrowserCommand | null {
  if (!isDynamicRecord(value)) return null;
  if (
    !isString(value.requestId) ||
    !isString(value.sessionId) ||
    !isString(value.chromeKey) ||
    !isString(value.memberId) ||
    !isString(value.agentId) ||
    !isString(value.agentName) ||
    !isString(value.createdAt)
  ) {
    return null;
  }
  try {
    return {
      requestId: value.requestId,
      sessionId: value.sessionId,
      chromeKey: value.chromeKey,
      memberId: value.memberId,
      agentId: value.agentId,
      agentName: value.agentName,
      createdAt: value.createdAt,
      command: decodeCommand(value.command),
    };
  } catch {
    return null;
  }
}
