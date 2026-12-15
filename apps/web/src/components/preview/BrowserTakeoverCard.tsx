import { useAtomValue } from "@effect/atom-react";
import {
  findBrowserTakeover,
  type BrowserTakeoverTarget,
} from "@t3tools/client-runtime/state/preview";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";

const Browser = lazy(async () => ({ default: (await import("./PreviewView")).PreviewView }));

export function BrowserTakeoverCard({
  target,
  dialog,
}: {
  readonly target: BrowserTakeoverTarget;
  /** An island action opens only this pending request in the main window. */
  readonly dialog?: { readonly requestId: string; readonly close: () => void };
}) {
  const gt = useGT();
  const { environmentId } = target;
  const pending = useAtomValue(previewEnvironment.pendingTakeovers(environmentId));
  const request = findBrowserTakeover(pending, target);
  const respond = useAtomCommand(previewEnvironment.respondToTakeover, "browser takeover");
  const [opened, setOpened] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  if (!request || (dialog && request.card.requestId != dialog.requestId)) return null;

  const { card, member } = request;
  const { requestId, threadId, tabId } = card;
  const finish = async (decision: "complete" | "cancel") => {
    setSending(true);
    const result = await respond({
      environmentId,
      input: { requestId, threadId, tabId, decision },
    });
    setSending(false);
    if (result._tag == "Failure")
      toastManager.add({ type: "error", title: gt`Could not respond to the browser request` });
  };
  const title =
    card.reason == "sign-in-blocked" ? gt`Sign-in blocked` : gt`Browser takeover requested`;
  const cancel = (
    <Button size="sm" variant="ghost" disabled={sending} onClick={() => void finish("cancel")}>
      <T>Cancel</T>
    </Button>
  );
  const popup = (
    <Dialog
      open={!!dialog || opened == requestId}
      onOpenChange={(open) => {
        if (!open && dialog) dialog.close();
        else setOpened(open ? requestId : null);
      }}
    >
      <DialogPopup className="flex h-[90dvh] flex-col sm:max-w-[95vw]">
        <DialogHeader>
          <DialogTitle>
            {title} · {card.origin}
          </DialogTitle>
        </DialogHeader>
        <div className="relative min-h-0 flex-1">
          <Suspense>
            <Browser threadRef={{ environmentId, threadId }} tabId={tabId} visible />
          </Suspense>
        </div>
        <DialogFooter>
          {cancel}
          <Button disabled={sending} onClick={() => void finish("complete")}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
  if (dialog) return popup;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">
          {member && <span>{member} · </span>}
          {title}
        </div>
        <div className="truncate text-xs text-muted-foreground">{card.origin}</div>
      </div>
      {cancel}
      <Button size="sm" onClick={() => setOpened(requestId)}>
        <T>Take over</T>
      </Button>
      {popup}
    </div>
  );
}
