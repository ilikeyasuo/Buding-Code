import { T, useGT } from "gt-react";
import { LogInIcon } from "lucide-react";

import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";

export interface BrowserLocalSignInDialogProps {
  readonly open: boolean;
  readonly site: string;
  readonly server: string;
  readonly windowOpen: boolean;
  readonly pending: boolean;
  readonly error?: string | undefined;
  readonly onReopen: () => void;
  readonly onCancel: () => void;
  readonly onDone: () => Promise<void>;
}

export function BrowserLocalSignInDialog({
  open,
  site,
  server,
  windowOpen,
  pending,
  error,
  onReopen,
  onCancel,
  onDone,
}: BrowserLocalSignInDialogProps) {
  const gt = useGT();

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onCancel();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
              <LogInIcon className="size-4" aria-hidden="true" />
            </span>
            <DialogTitle>{gt`Sign in to ${{ site }}`}</DialogTitle>
          </div>
          <DialogDescription>
            {gt`Sign in to ${{ site }} in the local browser window, then click Done to send your session to ${{ server }}.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm text-muted-foreground">
            {windowOpen ? (
              <p>
                <T>Complete sign-in in the open browser window, then return here and click Done.</T>
              </p>
            ) : (
              <div className="flex flex-col items-start gap-2.5">
                <p>
                  <T>
                    The sign-in window closed. Click Done if you finished signing in, or reopen it
                    to continue.
                  </T>
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={onReopen}
                >
                  <T>Reopen window</T>
                </Button>
              </div>
            )}

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button type="button" size="sm" disabled={pending} onClick={() => void onDone()}>
            {pending ? gt`Sending to ${{ server }}…` : <T>Done</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
