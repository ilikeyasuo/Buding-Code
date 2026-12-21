import { T, useGT } from "gt-react";
import { CheckIcon, FileTextIcon, Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { OpenBotChatCard } from "./OpenBotChatCard";

export interface AgentInstructionsFileCalls {
  readonly read: (agentId: string) => Promise<{ text: string }>;
  readonly save: (agentId: string, nextText: string, expectedText: string) => Promise<void>;
}

export interface OpenBotInstructionsChangeCardData {
  readonly kind: "instructions-change";
  readonly agentId?: string | undefined;
  readonly filePath?: string | undefined;
  readonly summary?: string | undefined;
  readonly before: string;
  readonly after: string;
  readonly status?: "proposed" | "applied" | "rejected" | "undone" | string | undefined;
}

export interface InstructionsChangeActionsProps {
  readonly data: OpenBotInstructionsChangeCardData;
  readonly calls?: AgentInstructionsFileCalls | undefined;
  readonly onView?: ((agentId: string) => void) | undefined;
  readonly onAccept?:
    | ((data: OpenBotInstructionsChangeCardData) => Promise<void> | void)
    | undefined;
  readonly onReject?:
    | ((data: OpenBotInstructionsChangeCardData) => Promise<void> | void)
    | undefined;
  readonly onUndo?: ((data: OpenBotInstructionsChangeCardData) => Promise<void> | void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

function previewDiffLines(
  before: string,
  after: string,
): ReadonlyArray<{ kind: "del" | "add" | "ctx"; text: string }> {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const diff: Array<{ kind: "del" | "add" | "ctx"; text: string }> = [];
  for (const line of beforeLines) {
    if (!afterSet.has(line)) diff.push({ kind: "del", text: line });
  }
  for (const line of afterLines) {
    if (!beforeSet.has(line)) diff.push({ kind: "add", text: line });
  }
  return diff.slice(0, 24);
}

export function InstructionsChangeActions({
  data,
  calls,
  onView,
  onAccept,
  onReject,
  onUndo,
  onReply,
}: InstructionsChangeActionsProps) {
  const gt = useGT();
  const [status, setStatus] = useState<string | undefined>(data.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);

  const diffLines = previewDiffLines(data.before, data.after);
  const fileName = data.filePath ?? "";
  const fileSuffix = fileName ? ` to ${fileName}` : "";

  const runAction = async (kind: "accept" | "reject" | "undo") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    let ok = true;
    let errMsg: string | null = null;

    if (kind === "accept") {
      if (onAccept) {
        await Promise.resolve(onAccept(data)).catch((cause: unknown) => {
          ok = false;
          errMsg = cause instanceof Error ? cause.message : gt`Failed to apply instructions edit.`;
        });
      } else if (calls && data.agentId) {
        await calls.save(data.agentId, data.after, data.before).catch((cause: unknown) => {
          ok = false;
          errMsg = cause instanceof Error ? cause.message : gt`Failed to apply instructions edit.`;
        });
      } else if (onReply) {
        const sent = await Promise.resolve(
          onReply(`Approved proposed instructions update${fileSuffix}.`),
        ).catch(() => false);
        if (!sent) ok = false;
      } else {
        ok = false;
        errMsg = gt`Failed to apply instructions edit.`;
      }
      if (ok) setStatus("applied");
    } else if (kind === "reject") {
      if (onReject) {
        await Promise.resolve(onReject(data)).catch((cause: unknown) => {
          ok = false;
          errMsg = cause instanceof Error ? cause.message : gt`Failed to reject instructions edit.`;
        });
      } else if (onReply) {
        const sent = await Promise.resolve(
          onReply(`Rejected proposed instructions update${fileSuffix}.`),
        ).catch(() => false);
        if (!sent) ok = false;
      } else {
        ok = false;
        errMsg = gt`Failed to reject instructions edit.`;
      }
      if (ok) setStatus("rejected");
    } else {
      if (onUndo) {
        await Promise.resolve(onUndo(data)).catch((cause: unknown) => {
          ok = false;
          errMsg = cause instanceof Error ? cause.message : gt`Failed to undo instructions edit.`;
        });
      } else if (calls && data.agentId) {
        await calls.save(data.agentId, data.before, data.after).catch((cause: unknown) => {
          ok = false;
          errMsg = cause instanceof Error ? cause.message : gt`Failed to undo instructions edit.`;
        });
      } else if (onReply) {
        const sent = await Promise.resolve(
          onReply(`Reverted instructions update${fileSuffix}.`),
        ).catch(() => false);
        if (!sent) ok = false;
      } else {
        ok = false;
        errMsg = gt`Failed to undo instructions edit.`;
      }
      if (ok) setStatus("undone");
    }

    setBusy(false);
    if (!ok) setError(errMsg ?? gt`Operation failed.`);
  };

  const badgeVariant =
    status === "applied"
      ? "success"
      : status === "rejected" || status === "undone"
        ? "secondary"
        : "info";

  const statusObj = error
    ? ({ kind: "error", text: error } as const)
    : busy
      ? ({ kind: "busy", text: gt`Saving instructions…` } as const)
      : status === "applied"
        ? ({ kind: "done", text: gt`Instructions updated` } as const)
        : status === "undone"
          ? ({ kind: "note", text: gt`Instructions change undone` } as const)
          : status === "rejected"
            ? ({ kind: "note", text: gt`Proposed edit rejected` } as const)
            : undefined;

  return (
    <OpenBotChatCard
      icon={<FileTextIcon className="size-4" />}
      eyebrow={<T>Instructions</T>}
      title={fileName}
      subtitle={data.summary}
      headerActions={
        <div className="flex items-center gap-1">
          {status ? (
            <Badge size="sm" variant={badgeVariant}>
              {status}
            </Badge>
          ) : null}
          {onView && data.agentId ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => onView(data.agentId!)}>
              <FileTextIcon aria-hidden />
              <T>View</T>
            </Button>
          ) : null}
        </div>
      }
      status={statusObj}
    >
      {diffLines.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-border/70 bg-muted/20">
          <div className="flex items-center justify-between border-b border-border/60 px-2.5 py-1 text-2xs text-muted-foreground">
            <span>
              {diffLines.filter((l) => l.kind === "add").length} <T>additions</T>,{" "}
              {diffLines.filter((l) => l.kind === "del").length} <T>deletions</T>
            </span>
            <button
              type="button"
              className="text-2xs font-medium text-foreground hover:underline"
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? <T>Hide diff</T> : <T>Show diff</T>}
            </button>
          </div>
          {expanded ? (
            <pre className="max-h-48 overflow-auto p-2 font-mono text-2xs leading-relaxed">
              {diffLines.map((line) => (
                <div
                  key={`${line.kind}:${line.text}`}
                  className={
                    line.kind === "add"
                      ? "bg-success/10 px-1.5 text-success"
                      : line.kind === "del"
                        ? "bg-destructive/10 px-1.5 text-destructive"
                        : "px-1.5 text-muted-foreground"
                  }
                >
                  {line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}
                  {line.text}
                </div>
              ))}
            </pre>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
        {status === "applied" ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void runAction("undo")}
          >
            <Undo2Icon aria-hidden />
            <T>Undo</T>
          </Button>
        ) : status !== "rejected" && status !== "undone" ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => void runAction("reject")}
            >
              <XIcon aria-hidden />
              <T>Reject</T>
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={busy}
              onClick={() => void runAction("accept")}
            >
              <CheckIcon aria-hidden />
              <T>Accept</T>
            </Button>
          </>
        ) : null}
      </div>
    </OpenBotChatCard>
  );
}
