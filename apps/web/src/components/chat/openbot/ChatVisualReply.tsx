import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, EyeIcon, Maximize2Icon, PlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { toastManager } from "../../ui/toast";
import type { OpenBotChatVisualCardData } from "./parseOpenBotChatCards";

const MIN_FRAME_HEIGHT = 160;
const MAX_FRAME_HEIGHT = 640;
const DEFAULT_FRAME_HEIGHT = 320;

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

const RESIZE_REPORTER_SCRIPT = `<script>
(function(){
  function send(){
    var h = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
    if (h > 0) parent.postMessage({ __openbotVisual: "size", height: h }, "*");
  }
  window.addEventListener("load", send);
  if (typeof ResizeObserver !== "undefined" && document.body) {
    new ResizeObserver(send).observe(document.body);
  }
  setTimeout(send, 60);
})();
</script>`;

function clampHeight(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_FRAME_HEIGHT;
  return Math.max(MIN_FRAME_HEIGHT, Math.min(MAX_FRAME_HEIGHT, Math.round(value)));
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
      ? withHead.replace(/<\/body>/iu, `${RESIZE_REPORTER_SCRIPT}</body>`)
      : `${withHead}${RESIZE_REPORTER_SCRIPT}`;
  }

  return [
    "<!doctype html><html><head>",
    baseHead,
    "</head><body>",
    trimmed,
    interactive ? RESIZE_REPORTER_SCRIPT : "",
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
}

export function ChatVisualReply({ data }: ChatVisualReplyProps) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`HTML copied` }),
  });
  const [interactive, setInteractive] = useState(data.remoteContent === true);
  const [fullscreen, setFullscreen] = useState(false);
  const [reportedHeight, setReportedHeight] = useState<number | undefined>(undefined);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize sandboxed iframe auto-height updates posted by the embedded visual document.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      if (typeof event.data !== "object" || event.data === null) return;
      const payload = event.data as { __openbotVisual?: unknown; height?: unknown };
      if (payload.__openbotVisual === "size" && typeof payload.height === "number") {
        setReportedHeight(clampHeight(payload.height));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const safeSrc = safeIframeSrc(data.src);
  const srcDoc = data.html ? buildVisualSrcDoc(data.html, interactive) : undefined;
  const frameHeight = clampHeight(reportedHeight ?? data.height);
  const sandboxAttr = interactive ? "allow-scripts" : "";
  const title = data.title ?? gt`Visual preview`;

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
          <span className="truncate text-xs font-medium text-foreground">{title}</span>
          <Badge size="sm" variant={interactive ? "info" : "secondary"}>
            {interactive ? <T>Interactive</T> : <T>Static preview</T>}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {interactive ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setInteractive(false);
                setReportedHeight(undefined);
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
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Expand visual preview`}
            title={gt`Expand visual preview`}
            onClick={() => setFullscreen(true)}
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
        />
      </div>

      {fullscreen ? (
        <Dialog open onOpenChange={setFullscreen}>
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <iframe
                title={title}
                sandbox={sandboxAttr}
                referrerPolicy="no-referrer"
                src={srcDoc ? undefined : safeSrc}
                srcDoc={srcDoc}
                className="h-[72vh] w-full rounded-lg border border-border/70 bg-background"
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </section>
  );
}
