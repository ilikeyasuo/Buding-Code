import { T, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  Maximize2Icon,
  PanelRightIcon,
  PlayIcon,
  QuoteIcon,
  WallpaperIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { toastManager } from "../../ui/toast";
import type { OpenBotChatVisualCardData } from "./parseOpenBotChatCards";

const CHAT_VISUAL_MIN_HEIGHT = 120;
const CHAT_VISUAL_MAX_HEIGHT = 680;
const CHAT_VISUAL_DEFAULT_HEIGHT = 320;

export const CHAT_VISUAL_SIZE_CHANGED = "ui/notifications/size-changed";
const CHAT_VISUAL_HOST_CONTEXT_CHANGED = "ui/notifications/host-context-changed";
export const CHAT_VISUAL_OPEN_LINK = "ui/open-link";
const CHAT_VISUAL_OPEN_FILE = "openbot/open-file";
export const CHAT_VISUAL_REQUEST_DISPLAY_MODE = "ui/request-display-mode";
export const CHAT_VISUAL_MESSAGE = "ui/message";
export const CHAT_VISUAL_UPDATE_MODEL_CONTEXT = "ui/update-model-context";
export const CHAT_VISUAL_SELECTION_CHANGED = "openbot/notifications/selection-changed";
const CHAT_VISUAL_FOCUSED = "openbot/notifications/focused";

const CONTEXT_LIMIT = 2_000;
const MESSAGE_LIMIT = 16_000;
const CONTENT_BLOCK_LIMIT = 32;
const NOT_FILE_LINK = /^(?:[a-z][a-z\d+.-]*:|[/\\?#~]|$)|[\0\r\n]/iu;

export type ChatVisualDisplayMode = "inline" | "fullscreen";

export interface ChatVisualRect {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export type ChatVisualBridgeMessage =
  | { readonly type: "size"; readonly height: number }
  | { readonly type: "open-link"; readonly id: number | string; readonly url: string }
  | { readonly type: "open-file"; readonly id: number | string; readonly path: string }
  | {
      readonly type: "display-mode";
      readonly id: number | string;
      readonly mode: ChatVisualDisplayMode;
    }
  | { readonly type: "message"; readonly id: number | string; readonly text: string }
  | { readonly type: "context"; readonly id: number | string; readonly text: string }
  | { readonly type: "selection"; readonly text: string; readonly rect: ChatVisualRect }
  | { readonly type: "focused" }
  | { readonly type: "refused"; readonly id: number | string };

const STATIC_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: https:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const INTERACTIVE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: https:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 4096) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function validRequestId(id: unknown): number | string | null {
  if (typeof id === "number" && Number.isFinite(id)) return id;
  if (typeof id === "string" && id.length > 0 && id.length <= 128) return id;
  return null;
}

function extractTextBlocks(content: unknown, limit: number): string | null {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length <= limit ? trimmed : null;
  }
  if (!Array.isArray(content) || content.length > CONTENT_BLOCK_LIMIT) return null;
  const parts: string[] = [];
  for (const block of content) {
    const record = asObj(block);
    if (!record || record.type !== "text" || typeof record.text !== "string") return null;
    parts.push(record.text);
  }
  const joined = parts.join("\n").trim();
  return joined.length <= limit ? joined : null;
}

export function parseChatVisualBridgeMessage(data: unknown): ChatVisualBridgeMessage | null {
  const record = asObj(data);
  if (!record) return null;

  // Legacy size message format used by earlier inline previews.
  if (
    record.__openbotVisual === "size" &&
    typeof record.height === "number" &&
    Number.isFinite(record.height)
  ) {
    return { type: "size", height: record.height };
  }

  if (record.jsonrpc !== "2.0") return null;
  const params = asObj(record.params);
  if (!params) return null;

  switch (record.method) {
    case CHAT_VISUAL_SIZE_CHANGED:
      return typeof params.height === "number" &&
        Number.isFinite(params.height) &&
        params.height >= 0
        ? { type: "size", height: params.height }
        : null;
    case CHAT_VISUAL_OPEN_LINK: {
      const id = validRequestId(record.id);
      const url = safeHttpUrl(params.url);
      if (id === null) return null;
      return url ? { type: "open-link", id, url } : { type: "refused", id };
    }
    case CHAT_VISUAL_OPEN_FILE: {
      const id = validRequestId(record.id);
      if (id === null) return null;
      const path = typeof params.path === "string" && params.path.length <= 1024 ? params.path : "";
      return path && !NOT_FILE_LINK.test(path)
        ? { type: "open-file", id, path }
        : { type: "refused", id };
    }
    case CHAT_VISUAL_REQUEST_DISPLAY_MODE: {
      const id = validRequestId(record.id);
      if (id === null) return null;
      return params.mode === "inline" || params.mode === "fullscreen"
        ? { type: "display-mode", id, mode: params.mode }
        : { type: "refused", id };
    }
    case CHAT_VISUAL_MESSAGE: {
      const id = validRequestId(record.id);
      if (id === null) return null;
      const text = params.role === "user" ? extractTextBlocks(params.content, MESSAGE_LIMIT) : null;
      return text ? { type: "message", id, text } : { type: "refused", id };
    }
    case CHAT_VISUAL_UPDATE_MODEL_CONTEXT: {
      const id = validRequestId(record.id);
      if (id === null) return null;
      const text = extractTextBlocks(params.content, CONTEXT_LIMIT);
      return text !== null ? { type: "context", id, text } : { type: "refused", id };
    }
    case CHAT_VISUAL_SELECTION_CHANGED: {
      const { text, top, left, bottom, right } = params;
      if (typeof text !== "string" || text.length > CONTEXT_LIMIT) return null;
      if (
        typeof top !== "number" ||
        typeof left !== "number" ||
        typeof bottom !== "number" ||
        typeof right !== "number"
      ) {
        return null;
      }
      return {
        type: "selection",
        text: text.trim(),
        rect: { top, left, bottom, right },
      };
    }
    case CHAT_VISUAL_FOCUSED:
      return { type: "focused" };
    default:
      return null;
  }
}

function buildBridgeReply(id: number | string, result: Record<string, unknown> | null) {
  return result
    ? ({ jsonrpc: "2.0", id, result } as const)
    : ({ jsonrpc: "2.0", id, error: { code: -32000, message: "refused" } } as const);
}

const BRIDGE_BOOTSTRAP_SCRIPT = `<script id="openbot-visual-bootstrap">
(function(){
  var parentWindow = window.parent;
  var root = document.documentElement;
  var nextId = 1;
  var displayMode = "inline";
  var pending = new Map();
  function send(msg){ parentWindow.postMessage(Object.assign({ jsonrpc: "2.0" }, msg), "*"); }
  function request(method, params){
    return new Promise(function(resolve, reject){
      var id = nextId++;
      pending.set(id, { resolve: resolve, reject: reject });
      send({ id: id, method: method, params: params });
    });
  }
  window.addEventListener("message", function(event){
    var data = event.data;
    if (event.source !== parentWindow || !data || data.jsonrpc !== "2.0") return;
    if (data.method === "${CHAT_VISUAL_HOST_CONTEXT_CHANGED}") {
      var params = data.params || {};
      if (params.displayMode === "inline" || params.displayMode === "fullscreen") displayMode = params.displayMode;
      var vars = params.styles && params.styles.variables;
      if (vars && typeof vars === "object") {
        Object.keys(vars).forEach(function(k){
          if (k.indexOf("--") === 0 && typeof vars[k] === "string") root.style.setProperty(k, vars[k]);
        });
      }
      return;
    }
    if (data.method === undefined && pending.has(data.id)) {
      var waiting = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) waiting.reject(new Error(String(data.error.message || "Refused")));
      else waiting.resolve(data.result);
    }
  });
  function toBlocks(v){ return v === undefined || v === null || v === "" ? [] : [{ type: "text", text: String(v) }]; }
  window.openbotPage = Object.freeze({
    sendMessage: function(v){ return request("${CHAT_VISUAL_MESSAGE}", { role: "user", content: toBlocks(v) }); },
    setContext: function(v){ return request("${CHAT_VISUAL_UPDATE_MODEL_CONTEXT}", { content: toBlocks(v) }); },
    requestFullscreen: function(){ return request("${CHAT_VISUAL_REQUEST_DISPLAY_MODE}", { mode: "fullscreen" }); },
    exitFullscreen: function(){ return request("${CHAT_VISUAL_REQUEST_DISPLAY_MODE}", { mode: "inline" }); },
    get displayMode(){ return displayMode; }
  });
  var lastHeight = -1;
  function reportHeight(){
    var h = Math.ceil(Math.max(root.getBoundingClientRect().height || 0, root.scrollHeight || 0, document.body ? document.body.scrollHeight : 0));
    if (h > 0 && h !== lastHeight) {
      lastHeight = h;
      send({ method: "${CHAT_VISUAL_SIZE_CHANGED}", params: { height: h } });
    }
  }
  window.addEventListener("load", reportHeight);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(reportHeight).observe(root);
    if (document.body) new ResizeObserver(reportHeight).observe(document.body);
  }
  setTimeout(reportHeight, 60);
  window.addEventListener("focus", function(e){ if (e.isTrusted) send({ method: "${CHAT_VISUAL_FOCUSED}", params: {} }); });
  document.addEventListener("click", function(e){
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    var link = e.target.closest("a[href],area[href]");
    if (!link) return;
    var href = (link.getAttribute("href") || "").trim();
    if (!href || href.charAt(0) === "#") return;
    var url = null;
    try { url = new URL(href, document.baseURI); } catch(_) {}
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
      e.preventDefault();
      send({ id: nextId++, method: "${CHAT_VISUAL_OPEN_FILE}", params: { path: href } });
      return;
    }
    e.preventDefault();
    send({ id: nextId++, method: "${CHAT_VISUAL_OPEN_LINK}", params: { url: url.href } });
  }, true);
  document.addEventListener("selectionchange", function(){
    var sel = window.getSelection();
    var text = "";
    var box = { top: 0, left: 0, bottom: 0, right: 0 };
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      text = sel.toString().replace(/\\u00a0/g, " ").trim().slice(0, ${CONTEXT_LIMIT});
      var r = sel.getRangeAt(0).getBoundingClientRect();
      if (text) box = { top: r.top, left: r.left, bottom: r.bottom, right: r.right };
    }
    send({ method: "${CHAT_VISUAL_SELECTION_CHANGED}", params: Object.assign({ text: text }, box) });
  });
})();
</script>`;

function clampHeight(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return CHAT_VISUAL_DEFAULT_HEIGHT;
  return Math.max(CHAT_VISUAL_MIN_HEIGHT, Math.min(CHAT_VISUAL_MAX_HEIGHT, Math.round(value)));
}

function buildVisualSrcDoc(html: string, interactive: boolean): string {
  const csp = interactive ? INTERACTIVE_CSP : STATIC_CSP;
  const trimmed = html.trim();
  const baseHead = [
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="referrer" content="no-referrer">',
    '<meta name="color-scheme" content="light dark">',
    "<style>:root{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}body{margin:0;padding:12px;overflow-x:auto;}</style>",
  ].join("");

  if (/<html[\s>]/iu.test(trimmed)) {
    const withHead = /<head[\s>]/iu.test(trimmed)
      ? trimmed.replace(/<head([^>]*)>/iu, `<head$1>${baseHead}`)
      : trimmed.replace(/<html([^>]*)>/iu, `<html$1><head>${baseHead}</head>`);
    if (!interactive) return withHead;
    return /<\/body>/iu.test(withHead)
      ? withHead.replace(/<\/body>/iu, `${BRIDGE_BOOTSTRAP_SCRIPT}</body>`)
      : `${withHead}${BRIDGE_BOOTSTRAP_SCRIPT}`;
  }

  return [
    "<!doctype html><html><head>",
    baseHead,
    "</head><body>",
    trimmed,
    interactive ? BRIDGE_BOOTSTRAP_SCRIPT : "",
    "</body></html>",
  ].join("");
}

function safeIframeSrc(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export interface ChatVisualReplyProps {
  readonly data: OpenBotChatVisualCardData;
  readonly failed?: boolean | undefined;
  readonly onMessage?: ((text: string) => void) | undefined;
  readonly onContext?: ((text: string) => void) | undefined;
  readonly onQuote?: ((text: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly onOpenInSidePanel?: (() => void) | undefined;
  readonly onUseAsBackdrop?: (() => void) | undefined;
}

export function ChatVisualReply({
  data,
  failed = false,
  onMessage,
  onContext,
  onQuote,
  onOpenLink,
  onOpenFile,
  onOpenInSidePanel,
  onUseAsBackdrop,
}: ChatVisualReplyProps) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`HTML copied` }),
  });
  const [interactive, setInteractive] = useState(data.remoteContent === true);
  const [fullscreen, setFullscreen] = useState(false);
  const [reportedHeight, setReportedHeight] = useState<number | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const fullscreenFrameRef = useRef<HTMLIFrameElement | null>(null);

  const callbacksRef = useRef({
    onMessage,
    onContext,
    onQuote,
    onOpenLink,
    onOpenFile,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest event callback refs synced for the long-lived window postMessage listener.
  useEffect(() => {
    callbacksRef.current = { onMessage, onContext, onQuote, onOpenLink, onOpenFile };
  }, [onMessage, onContext, onQuote, onOpenLink, onOpenFile]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize two-way postMessage bridge events (size, selection, display-mode, actions) from the inline or fullscreen sandboxed iframe.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const inlineWindow = frameRef.current?.contentWindow ?? null;
      const fullscreenWindow = fullscreenFrameRef.current?.contentWindow ?? null;
      const sourceWindow =
        event.source && event.source === inlineWindow
          ? inlineWindow
          : event.source && event.source === fullscreenWindow
            ? fullscreenWindow
            : null;
      if (!sourceWindow) return;

      const parsed = parseChatVisualBridgeMessage(event.data);
      if (!parsed) return;

      const reply = (id: number | string, result: Record<string, unknown> | null) => {
        sourceWindow.postMessage(buildBridgeReply(id, result), "*");
      };

      const cbs = callbacksRef.current;

      switch (parsed.type) {
        case "size":
          setReportedHeight(clampHeight(parsed.height));
          return;
        case "selection":
          setSelectedQuote(cbs.onQuote && parsed.text ? parsed.text : null);
          return;
        case "display-mode":
          setFullscreen(parsed.mode === "fullscreen");
          reply(parsed.id, { mode: parsed.mode });
          return;
        case "open-link": {
          if (cbs.onOpenLink) {
            cbs.onOpenLink(parsed.url);
            reply(parsed.id, {});
          } else if (typeof window !== "undefined") {
            window.open(parsed.url, "_blank", "noopener,noreferrer");
            reply(parsed.id, {});
          } else {
            reply(parsed.id, null);
          }
          return;
        }
        case "open-file":
          if (!cbs.onOpenFile) {
            reply(parsed.id, null);
            return;
          }
          cbs.onOpenFile(parsed.path);
          reply(parsed.id, {});
          return;
        case "message":
          if (!cbs.onMessage) {
            reply(parsed.id, null);
            return;
          }
          setFullscreen(false);
          cbs.onMessage(parsed.text);
          reply(parsed.id, {});
          return;
        case "context":
          if (!cbs.onContext) {
            reply(parsed.id, null);
            return;
          }
          cbs.onContext(parsed.text);
          reply(parsed.id, {});
          return;
        case "refused":
          reply(parsed.id, null);
          return;
        case "focused":
          return;
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const postDisplayMode = (
    targetWindow: Window | null | undefined,
    mode: ChatVisualDisplayMode,
  ) => {
    targetWindow?.postMessage(
      {
        jsonrpc: "2.0",
        method: CHAT_VISUAL_HOST_CONTEXT_CHANGED,
        params: {
          displayMode: mode,
          availableDisplayModes: ["inline", "fullscreen"],
        },
      },
      "*",
    );
  };

  const syncDisplayMode = (nextFullscreen: boolean) => {
    setFullscreen(nextFullscreen);
    const mode: ChatVisualDisplayMode = nextFullscreen ? "fullscreen" : "inline";
    postDisplayMode(frameRef.current?.contentWindow, mode);
    postDisplayMode(fullscreenFrameRef.current?.contentWindow, mode);
  };

  const safeSrc = safeIframeSrc(data.src);
  const srcDoc = data.html ? buildVisualSrcDoc(data.html, interactive) : undefined;
  const frameHeight = clampHeight(reportedHeight ?? data.height);
  const sandboxAttr = interactive ? "allow-scripts" : "";
  const title = data.title ?? "";

  if (failed || loadFailed) {
    return (
      <section
        aria-label={title}
        className="flex w-full max-w-2xl items-center gap-2 rounded-xl border border-border/80 bg-card p-3 text-xs text-muted-foreground"
      >
        <AlertTriangleIcon className="size-4 shrink-0 text-warning" aria-hidden />
        <span>
          <T>Failed to load visual preview</T>
          {data.title ? `: ${data.title}` : ""}
        </span>
      </section>
    );
  }

  if (!srcDoc && !safeSrc) {
    return null;
  }

  return (
    <section
      aria-label={title}
      className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <EyeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {title ? (
            <span className="truncate text-xs font-medium text-foreground">{title}</span>
          ) : null}
          <Badge size="sm" variant={interactive ? "info" : "secondary"}>
            {interactive ? <T>Interactive</T> : <T>Static preview</T>}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {selectedQuote && onQuote ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                onQuote(selectedQuote);
                setSelectedQuote(null);
              }}
            >
              <QuoteIcon aria-hidden />
              <T>Quote selection</T>
            </Button>
          ) : null}
          {interactive ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setInteractive(false);
                setReportedHeight(undefined);
                setSelectedQuote(null);
              }}
            >
              <EyeIcon aria-hidden />
              <T>Return to static preview</T>
            </Button>
          ) : (
            <Button type="button" size="xs" variant="outline" onClick={() => setInteractive(true)}>
              <PlayIcon aria-hidden />
              <T>Run scripts</T>
            </Button>
          )}
          {data.html ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={gt`Copy HTML`}
              onClick={() => copyToClipboard(data.html!, undefined)}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {isCopied ? <T>Copied</T> : <T>Copy HTML</T>}
            </Button>
          ) : null}
          {onOpenInSidePanel ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Open in side panel`}
              title={gt`Open in side panel`}
              onClick={onOpenInSidePanel}
            >
              <PanelRightIcon aria-hidden />
            </Button>
          ) : null}
          {onUseAsBackdrop ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Use as backdrop`}
              title={gt`Use as backdrop`}
              onClick={onUseAsBackdrop}
            >
              <WallpaperIcon aria-hidden />
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Expand visual preview`}
            title={gt`Expand visual preview`}
            onClick={() => syncDisplayMode(true)}
          >
            <Maximize2Icon aria-hidden />
          </Button>
        </div>
      </header>

      <div className="relative w-full bg-background">
        <iframe
          ref={frameRef}
          title={title}
          sandbox={sandboxAttr}
          referrerPolicy="no-referrer"
          loading="lazy"
          src={srcDoc ? undefined : safeSrc}
          srcDoc={srcDoc}
          style={{ height: `${frameHeight}px` }}
          className="block w-full border-0 bg-background"
          onError={() => setLoadFailed(true)}
        />
      </div>

      {fullscreen ? (
        <Dialog open onOpenChange={syncDisplayMode}>
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <iframe
                ref={fullscreenFrameRef}
                title={title}
                sandbox={sandboxAttr}
                referrerPolicy="no-referrer"
                src={srcDoc ? undefined : safeSrc}
                srcDoc={srcDoc}
                onLoad={() =>
                  postDisplayMode(fullscreenFrameRef.current?.contentWindow, "fullscreen")
                }
                className="h-[72vh] w-full rounded-lg border border-border/70 bg-background"
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </section>
  );
}
