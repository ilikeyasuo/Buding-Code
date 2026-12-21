import { T, useGT } from "gt-react";
import {
  AudioLinesIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  LogOutIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard } from "./OpenBotChatCard";

export interface MeetTranscriptLine {
  readonly id: string;
  readonly speaker: string;
  readonly text: string;
  readonly time?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly isBotReply?: boolean | undefined;
}

export interface OpenBotMeetTranscriptCardData {
  readonly kind: "meet-transcript";
  readonly callId?: string | undefined;
  readonly title?: string | undefined;
  readonly phase: string;
  readonly guest?: string | undefined;
  readonly progress?: string | undefined;
  readonly notice?: string | undefined;
  readonly startedAt?: string | undefined;
  readonly notes?: string | undefined;
  readonly lines: ReadonlyArray<MeetTranscriptLine>;
}

export interface MeetTranscriptCardProps {
  readonly data: OpenBotMeetTranscriptCardData;
  readonly onOpen?: (() => void) | undefined;
  readonly onControl?: ((action: "reconnect" | "leave") => Promise<void> | void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

function meetPhaseVariant(phase: string): {
  readonly variant: "success" | "info" | "warning" | "secondary";
  readonly spinning: boolean;
} {
  switch (phase) {
    case "live":
      return { variant: "success", spinning: false };
    case "joining":
      return { variant: "info", spinning: true };
    case "leaving":
      return { variant: "secondary", spinning: true };
    case "ended":
      return { variant: "info", spinning: false };
    case "failed":
      return { variant: "warning", spinning: false };
    case "partial":
    default:
      return { variant: "secondary", spinning: false };
  }
}

export function MeetTranscriptCard({ data, onOpen, onControl, onReply }: MeetTranscriptCardProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(data.phase === "live");
  const [pendingAction, setPendingAction] = useState<"reconnect" | "leave" | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Transcript copied` }),
  });

  const badge = meetPhaseVariant(data.phase);
  const badgeLabel =
    data.phase === "live"
      ? gt`Live`
      : data.phase === "joining"
        ? gt`Joining`
        : data.phase === "leaving"
          ? gt`Leaving`
          : data.phase === "ended"
            ? data.lines.length > 0
              ? gt`Saved`
              : gt`Completed`
            : data.phase === "failed"
              ? data.lines.length > 0
                ? gt`Interrupted`
                : gt`Failed`
              : data.phase === "partial"
                ? gt`Partial`
                : data.phase;
  const connected = data.phase === "live" || data.phase === "joining";

  const fullText = data.lines
    .map((line) => `${line.time ? `[${line.time}] ` : ""}${line.speaker}: ${line.text}`)
    .join("\n");

  const handleControl = async (action: "reconnect" | "leave") => {
    if (pendingAction) return;
    setPendingAction(action);
    if (onControl) {
      await Promise.resolve(onControl(action)).catch(() => undefined);
    } else if (onReply) {
      await Promise.resolve(
        onReply(
          action === "leave"
            ? `Leave Google Meet call${data.callId ? ` ${data.callId}` : ""}.`
            : `Reconnect to Google Meet call${data.callId ? ` ${data.callId}` : ""}.`,
        ),
      ).catch(() => undefined);
    }
    setPendingAction(null);
  };

  const subtitleParts = [
    data.progress,
    data.startedAt,
    data.guest,
    data.lines.length > 0 ? `${data.lines.length} lines` : undefined,
  ].filter((part): part is string => Boolean(part));

  return (
    <OpenBotChatCard
      icon={<AudioLinesIcon className="size-4" />}
      eyebrow={<T>Google Meet</T>}
      title={data.title ?? gt`Meet transcript`}
      subtitle={subtitleParts.length > 0 ? subtitleParts.join(" · ") : undefined}
      onOpen={onOpen}
      openLabel={gt`Open transcript panel`}
      headerActions={
        <div className="flex items-center gap-1">
          <Badge size="sm" variant={badge.variant}>
            {badge.spinning ? <Spinner className="size-3" /> : null}
            {badgeLabel}
          </Badge>
          {data.lines.length > 0 ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Copy transcript`}
              title={gt`Copy transcript`}
              onClick={() => copyToClipboard(fullText, undefined)}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            </Button>
          ) : null}
        </div>
      }
    >
      {data.notice ? (
        <div
          role="status"
          className="rounded-lg border border-border/60 bg-muted/35 px-2.5 py-1.5 text-xs text-muted-foreground"
        >
          {data.notice}
        </div>
      ) : null}

      {data.notes ? (
        <div className="rounded-lg border border-border/60 bg-muted/25 p-2.5 text-xs">
          <div className="mb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>Meeting notes</T>
          </div>
          <p className="whitespace-pre-wrap text-foreground">{data.notes}</p>
        </div>
      ) : null}

      {data.lines.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            className="inline-flex items-center gap-1 self-start text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <ChevronDownIcon className="size-3.5" aria-hidden />
            ) : (
              <ChevronRightIcon className="size-3.5" aria-hidden />
            )}
            {expanded ? <T>Hide transcript</T> : <T>Show transcript</T>} ({data.lines.length})
          </button>

          {expanded ? (
            <ol
              aria-live={data.phase === "live" ? "polite" : undefined}
              className="max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-border/60 bg-background/70 p-2.5 text-xs"
            >
              {data.lines.map((line) => (
                <li
                  key={line.id}
                  className={
                    line.isBotReply
                      ? "flex items-baseline gap-2 rounded-md bg-primary/5 px-2 py-1"
                      : "flex items-baseline gap-2 px-1 py-0.5"
                  }
                >
                  {line.time ? (
                    <time
                      dateTime={line.createdAt}
                      className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground"
                    >
                      {line.time}
                    </time>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    {line.speaker ? (
                      <strong className="mr-1.5 font-medium text-foreground">{line.speaker}</strong>
                    ) : null}
                    <span className="text-foreground/90">{line.text}</span>
                  </div>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}

      {(onControl || onReply) && data.phase !== "leaving" && data.phase !== "partial" ? (
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={pendingAction !== null}
            onClick={() => void handleControl("reconnect")}
          >
            {pendingAction === "reconnect" ? (
              <Spinner className="size-3" />
            ) : (
              <RefreshCwIcon aria-hidden />
            )}
            <T>Reconnect</T>
          </Button>
          {connected ? (
            <Button
              type="button"
              size="xs"
              variant="destructive"
              disabled={pendingAction !== null}
              onClick={() => void handleControl("leave")}
            >
              {pendingAction === "leave" ? (
                <Spinner className="size-3" />
              ) : (
                <LogOutIcon aria-hidden />
              )}
              {data.phase === "joining" ? <T>Cancel</T> : <T>Leave call</T>}
            </Button>
          ) : null}
        </div>
      ) : null}
    </OpenBotChatCard>
  );
}
