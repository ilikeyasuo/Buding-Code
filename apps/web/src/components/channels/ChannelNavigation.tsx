import { Plural, T, useGT, Var } from "gt-react";
import { ArrowDownIcon, CornerDownLeftIcon, XIcon } from "lucide-react";

import { Button } from "../ui/button";

export function preferredChannelScrollBehavior(view: Window = window): ScrollBehavior {
  return view.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

export function UnreadMessagesBanner(props: {
  readonly count: number;
  readonly busy?: boolean | undefined;
  readonly onJumpToUnread: () => void;
  readonly onMarkRead: () => void;
}) {
  const gt = useGT();
  const countLabel =
    props.count === 1
      ? gt`${{ count: props.count }} new message`
      : gt`${{ count: props.count }} new messages`;

  return (
    <div
      role="status"
      aria-label={countLabel}
      className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-border/80 bg-popover/95 p-1 text-popover-foreground shadow-md backdrop-blur-sm"
    >
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label={
          props.count === 1
            ? gt`Jump to ${{ count: props.count }} new message`
            : gt`Jump to ${{ count: props.count }} new messages`
        }
        onClick={props.onJumpToUnread}
      >
        <T>
          <Plural
            n={props.count}
            one={
              <>
                <Var>{props.count}</Var> new message
              </>
            }
          >
            <Var>{props.count}</Var> new messages
          </Plural>
        </T>
      </Button>
      <span aria-hidden className="h-3.5 w-px bg-border" />
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={props.busy}
        onClick={props.onMarkRead}
      >
        {props.busy ? <T>Marking…</T> : <T>Mark as read</T>}
      </Button>
    </div>
  );
}

export function ScrollToLatestButton(props: {
  readonly newMessageCount: number;
  readonly onClick: () => void;
  readonly onDismiss?: (() => void) | undefined;
}) {
  const gt = useGT();
  const showCount = props.newMessageCount > 0;
  const label = showCount
    ? props.newMessageCount === 1
      ? gt`Jump to ${{ count: props.newMessageCount }} new message`
      : gt`Jump to ${{ count: props.newMessageCount }} new messages`
    : gt`Scroll to latest message`;

  return (
    <div
      data-scroll-to-latest="true"
      aria-live="off"
      className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-border/80 bg-popover/95 p-1 text-popover-foreground shadow-md backdrop-blur-sm"
    >
      <Button
        type="button"
        size={showCount ? "xs" : "icon-xs"}
        variant="ghost"
        aria-label={label}
        onClick={props.onClick}
      >
        <ArrowDownIcon aria-hidden />
        {showCount ? (
          <T>
            <Plural
              n={props.newMessageCount}
              one={
                <>
                  <Var>{props.newMessageCount}</Var> new message
                </>
              }
            >
              <Var>{props.newMessageCount}</Var> new messages
            </Plural>
          </T>
        ) : null}
      </Button>
      {showCount && props.onDismiss ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss new message count`}
          onClick={props.onDismiss}
        >
          <XIcon aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

export function ReplyReturnButton(props: {
  readonly onBack: () => void;
  readonly onStay: () => void;
}) {
  const gt = useGT();
  return (
    <div
      data-reply-return="true"
      aria-live="off"
      className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-border/80 bg-popover/95 p-1 text-popover-foreground shadow-md backdrop-blur-sm"
    >
      <Button type="button" size="xs" variant="ghost" onClick={props.onBack}>
        <CornerDownLeftIcon aria-hidden />
        <T>Back to the reply</T>
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Stay here`}
        onClick={props.onStay}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}
