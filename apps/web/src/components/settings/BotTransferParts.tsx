import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, LockIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

export interface TransferUploadState {
  readonly sent: number;
  readonly total: number;
  readonly phase?: "downloading" | "uploading" | "reading" | "applying";
}

interface RateSample {
  readonly at: number;
  readonly sent: number;
}

const TIME_LEFT_WINDOW_MS = 30_000;
const TIME_LEFT_FIRST_MS = 3_000;

function estimateSecondsLeft(
  samples: readonly RateSample[],
  sent: number,
  total: number,
  nowMs: number,
): number | null {
  const first = samples[0];
  const last = samples[samples.length - 1];
  const before = samples[samples.length - 2];
  if (!first || !last || sent >= total) return null;
  const time = Math.max(nowMs, last.at);
  const usualGap = before ? last.at - before.at : 0;
  if (time - last.at > Math.max(TIME_LEFT_WINDOW_MS, 2 * usualGap)) return null;
  const elapsed = time - first.at;
  const bytesPerMs = (last.sent - first.sent) / elapsed;
  if (elapsed < TIME_LEFT_FIRST_MS || !(bytesPerMs > 0)) return null;
  return (total - sent) / bytesPerMs / 1000;
}

function appendRateSample(
  previous: readonly RateSample[],
  sent: number,
  nowMs: number,
): readonly RateSample[] {
  const latest = previous[previous.length - 1];
  if (latest?.sent === sent) return previous;
  const before = previous[previous.length - 2];
  let next: RateSample[];
  if (
    latest &&
    before &&
    nowMs - latest.at > Math.max(TIME_LEFT_WINDOW_MS, 2 * (latest.at - before.at))
  ) {
    next = [{ at: nowMs, sent }];
  } else {
    next = [...previous, { at: nowMs, sent }];
  }
  while (next.length > 2 && nowMs - (next[1]?.at ?? nowMs) >= TIME_LEFT_WINDOW_MS) {
    next.shift();
  }
  return next;
}

export function BotTransferUploadProgress({
  progress,
}: {
  readonly progress: TransferUploadState;
}) {
  const gt = useGT();
  const samplesRef = useRef<{
    samples: readonly RateSample[];
    phase: TransferUploadState["phase"];
  }>({ samples: [], phase: progress.phase });
  const latestProgressRef = useRef(progress);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Record chunked transfer byte samples in a ref for the 1-second ETA timer.
  useEffect(() => {
    latestProgressRef.current = progress;
    const nowMs = Date.now();
    if (samplesRef.current.phase !== progress.phase) {
      samplesRef.current = {
        samples: [{ at: nowMs, sent: progress.sent }],
        phase: progress.phase,
      };
    } else {
      samplesRef.current = {
        samples: appendRateSample(samplesRef.current.samples, progress.sent, nowMs),
        phase: progress.phase,
      };
    }
  }, [progress]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Recompute transfer ETA once per second while bytes are in flight.
  useEffect(() => {
    if (progress.sent >= progress.total) return;
    const timer = window.setInterval(() => {
      const current = latestProgressRef.current;
      setSecondsLeft(
        estimateSecondsLeft(samplesRef.current.samples, current.sent, current.total, Date.now()),
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [progress.sent, progress.total]);

  const percent =
    progress.total > 0 ? Math.min(100, Math.floor((progress.sent / progress.total) * 100)) : 0;
  const visibleSecondsLeft = progress.sent < progress.total ? secondsLeft : null;
  const etaMinutes = visibleSecondsLeft != null ? Math.ceil(visibleSecondsLeft / 60) : null;
  const statusLabel =
    progress.phase === "applying" ? (
      <T>Applying imported data on the destination server…</T>
    ) : progress.phase === "reading" || progress.sent >= progress.total ? (
      <T>The server is reading the file…</T>
    ) : progress.phase === "downloading" ? (
      <T>
        Downloading archive: <Var>{formatBytes(progress.sent)}</Var> of{" "}
        <Var>{formatBytes(progress.total)}</Var> (<Var>{percent}</Var>%)
      </T>
    ) : (
      <T>
        <Var>{formatBytes(progress.sent)}</Var> of <Var>{formatBytes(progress.total)}</Var> sent (
        <Var>{percent}</Var>%)
      </T>
    );

  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3">
      <div
        role="progressbar"
        aria-label={gt`Upload to the server`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{statusLabel}</span>
        {visibleSecondsLeft != null && etaMinutes != null ? (
          <span>
            {visibleSecondsLeft < 60 ? (
              <T>Less than a minute left</T>
            ) : etaMinutes < 60 ? (
              <T>
                About <Var>{etaMinutes}</Var> min left
              </T>
            ) : (
              <T>
                About <Var>{Math.floor(etaMinutes / 60)}</Var> h <Var>{etaMinutes % 60}</Var> min
                left
              </T>
            )}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export type NotMovedVariant = "transfer" | "copy" | "copyNoFiles";

export function BotTransferNotMoved({
  variant = "transfer",
}: {
  readonly variant?: NotMovedVariant;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
        <CollapsibleTrigger className="flex w-full items-start gap-2 text-left">
          <LockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            {variant === "transfer" ? (
              <T>
                API keys, sign-ins, connectors, and app preferences are not moved. Set them up again
                on the new server.
              </T>
            ) : variant === "copy" ? (
              <T>
                Their channels, routine flows, workflows, and workspace files can be copied too. API
                keys, sign-ins, connectors, and Vault secrets are not copied. Set them up again on
                the other server.
              </T>
            ) : (
              <T>
                Their channels, routine flows, and workflows can be copied too. API keys, sign-ins,
                connectors, Vault secrets, and workspace files are not copied. Set them up again on
                the other server.
              </T>
            )}
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ul className="mt-2 list-disc space-y-1 border-t border-border/60 pt-2 pl-6 text-xs text-muted-foreground">
            <li>
              <T>Provider API keys and OAuth sign-ins (sign in again on the target server)</T>
            </li>
            <li>
              <T>Vault secrets, saved credentials, and private keys</T>
            </li>
            <li>
              <T>External messaging connectors (Telegram, Slack, Discord, WhatsApp, Email)</T>
            </li>
            <li>
              <T>Device-local app preferences and browser profile cookies</T>
            </li>
          </ul>
        </CollapsiblePanel>
      </div>
    </Collapsible>
  );
}

export function BotTransferAlert({
  title,
  description,
}: {
  readonly title: string;
  readonly description: string;
}) {
  return (
    <Alert variant="error" size="compact">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}

function uniqueNoteEntries(
  notes: readonly string[],
): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const counts = new Map<string, number>();
  return notes.map((text) => {
    const seen = counts.get(text) ?? 0;
    counts.set(text, seen + 1);
    return { key: `${text}\0${seen}`, text };
  });
}

export function BotTransferNotes({
  title,
  notes,
}: {
  readonly title: string;
  readonly notes: readonly string[];
}) {
  if (notes.length === 0) return null;
  const entries = uniqueNoteEntries(notes);
  return (
    <Alert variant="warning" size="compact">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <ul className="list-disc space-y-0.5 pl-4">
          {entries.map((entry) => (
            <li key={entry.key}>{entry.text}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
