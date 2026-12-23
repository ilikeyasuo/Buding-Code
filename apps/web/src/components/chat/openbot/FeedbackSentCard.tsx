import { T, Var, msg, useGT, useMessages } from "gt-react";
import { CheckIcon, ExternalLinkIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

export type WithdrawFeedbackStatus =
  | "withdrawn"
  | "signedOut"
  | "notYours"
  | "unavailable"
  | "limited"
  | "notFound"
  | "moved";

export interface OpenBotFeedbackSentCardData {
  readonly kind: "feedback-sent";
  readonly messageId?: string | undefined;
  readonly title: string;
  readonly number: number;
  readonly url: string;
  readonly withdrawn?: boolean | undefined;
}

type FailureKey = Exclude<WithdrawFeedbackStatus, "withdrawn"> | "failed";

const WITHDRAW_FAILURE_MESSAGES: Record<FailureKey, string> = {
  signedOut: msg("Sign in to OpenBot to remove it."),
  notYours: msg(
    "OpenBot cannot remove this report. It was sent before reports could be removed, or with another account.",
  ),
  unavailable: msg("OpenBot cannot remove reports now. Try again later."),
  limited: msg("Too many tries. Wait one minute, then try again."),
  notFound: msg("OpenBot cannot find this report in the chat."),
  moved: msg(
    "OpenBot cannot remove this report. It moved to another place on GitHub. Ask the OpenBot team to remove it.",
  ),
  failed: msg("OpenBot could not remove it. Check your connection, then try again."),
};

type Step = "closed" | "choosing" | "confirming";

function safeExternalUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "#";
  } catch {
    return "#";
  }
}

export interface FeedbackSentCardProps {
  readonly title: string;
  readonly number: number;
  readonly url: string;
  readonly withdrawn?: boolean | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onFix?: (() => void) | undefined;
  readonly onWithdraw?: (() => Promise<WithdrawFeedbackStatus>) | undefined;
  readonly onAskRemove?: (() => void) | undefined;
}

export function FeedbackSentCard({
  title,
  number,
  url,
  withdrawn: withdrawnProp,
  onOpenLink,
  onFix,
  onWithdraw,
  onAskRemove,
}: FeedbackSentCardProps) {
  const gt = useGT();
  const m = useMessages();
  const panelId = useId();
  const [step, setStep] = useState<Step>("closed");
  const [removing, setRemoving] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [composerFilled, setComposerFilled] = useState(false);
  const [failure, setFailure] = useState<FailureKey | null>(null);

  const withdrawn = withdrawnProp === true || removed;
  const canChange = onFix !== undefined && (onWithdraw ?? onAskRemove) !== undefined;
  const safeUrl = safeExternalUrl(url);

  const fillComposer = (fill: () => void) => {
    fill();
    setStep("closed");
    setComposerFilled(true);
  };

  const chooseRemove = () => {
    setFailure(null);
    if (onWithdraw) {
      setStep("confirming");
    } else if (onAskRemove) {
      fillComposer(onAskRemove);
    }
  };

  const remove = async () => {
    if (!onWithdraw || removing) return;
    setRemoving(true);
    setFailure(null);
    try {
      const status = await onWithdraw();
      if (status === "withdrawn") {
        setRemoved(true);
        setStep("closed");
      } else {
        setFailure(status);
      }
    } catch {
      setFailure("failed");
    }
    setRemoving(false);
  };

  const heading = withdrawn ? gt`Report removed` : gt`Thank you for your feedback`;

  return (
    <section
      aria-label={heading}
      className="flex w-full max-w-2xl flex-col gap-2.5 rounded-xl border border-border/80 bg-card p-3 text-sm text-card-foreground"
    >
      <header className="flex items-center justify-between gap-2">
        <strong className="font-medium text-foreground">{heading}</strong>
        {withdrawn ? (
          <Badge size="sm" variant="secondary">
            <T context="status badge, feedback report removed">Removed</T>
          </Badge>
        ) : (
          <Badge size="sm" variant="success">
            <CheckIcon className="size-3" aria-hidden />
            <T context="status badge, feedback report sent">Sent</T>
          </Badge>
        )}
      </header>

      <p className="text-xs text-muted-foreground">
        {withdrawn ? (
          <T>Your report is not on GitHub anymore. To send a corrected report, ask the agent.</T>
        ) : (
          <T>The OpenBot team will read it and take care of it.</T>
        )}
      </p>

      {composerFilled && !withdrawn ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>The request is in your message box. Complete it, then send it.</T>
        </p>
      ) : null}

      {step !== "closed" && !withdrawn ? (
        <div
          id={panelId}
          className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/30 p-2"
        >
          {step === "confirming" ? (
            <div className="flex flex-col gap-2 p-1">
              <p className="text-xs text-foreground">
                <T>
                  Remove this report from GitHub? It is removed for everyone, and you cannot undo
                  this.
                </T>
              </p>
              {failure ? (
                <p role="alert" className="text-xs text-destructive">
                  {m(WITHDRAW_FAILURE_MESSAGES[failure])}
                </p>
              ) : null}
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={removing}
                  onClick={() => setStep("choosing")}
                >
                  <T>Keep it</T>
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={removing}
                  onClick={() => void remove()}
                >
                  {removing ? <Spinner className="size-3" /> : null}
                  {removing ? <T>Removing…</T> : <T context="verb, removes report">Remove</T>}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  if (onFix) fillComposer(onFix);
                }}
                className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-muted"
              >
                <PencilIcon
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">
                    <T>Send a corrected report</T>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>
                      The agent removes this report and sends it again without the parts that you
                      choose.
                    </T>
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={chooseRemove}
                className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-muted"
              >
                <Trash2Icon className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">
                    <T>Remove it</T>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>Take it off GitHub. You cannot undo this.</T>
                  </span>
                </span>
              </button>
            </>
          )}
        </div>
      ) : null}

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
        {title ? (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{title}</span>
        ) : (
          <span />
        )}
        {!withdrawn ? (
          <span className="flex shrink-0 items-center gap-1.5">
            {canChange ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={step !== "closed"}
                aria-controls={step !== "closed" ? panelId : undefined}
                disabled={removing}
                onClick={() => {
                  setFailure(null);
                  setComposerFilled(false);
                  setStep((current) => (current === "closed" ? "choosing" : "closed"));
                }}
              >
                <T>Fix or remove</T>
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              render={
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    if (!onOpenLink || safeUrl === "#") return;
                    event.preventDefault();
                    onOpenLink(safeUrl);
                  }}
                  aria-label={gt`Open issue #${{ number: String(number) }} on GitHub`}
                />
              }
            >
              <T>
                #<Var>{number}</Var>
              </T>
              <ExternalLinkIcon className="size-3.5" aria-hidden />
            </Button>
          </span>
        ) : null}
      </footer>
    </section>
  );
}
