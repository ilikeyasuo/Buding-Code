import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { readPairingAppLink, resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { Link2Icon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { type FormEvent, useEffect, useId, useState } from "react";

import { connectPairing } from "../../connection/onboarding";
import { useAtomCommand } from "../../state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  closeJoinSharedSessionDialog,
  joinSharedSessionDialogOpenAtom,
} from "./joinSharedSessionDialogState";

export function normalizeSharedSessionLink(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = readPairingAppLink(trimmed) ?? trimmed;
  try {
    const resolved = resolveRemotePairingTarget({ pairingUrl: candidate });
    return resolved.credential ? candidate : null;
  } catch {
    return null;
  }
}

export function JoinSharedSessionDialogHost() {
  const open = useAtomValue(joinSharedSessionDialogOpenAtom);
  if (!open) return null;
  return (
    <DialogWindow onWindowClosed={closeJoinSharedSessionDialog}>
      <JoinSharedSessionDialog onClose={closeJoinSharedSessionDialog} />
    </DialogWindow>
  );
}

function JoinSharedSessionDialog(props: { readonly onClose: () => void }) {
  const m = useMessages();
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });

  return (
    <JoinSharedSessionDialogView
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      readClipboardText={async () => {
        try {
          return (await navigator.clipboard?.readText()) ?? "";
        } catch {
          return "";
        }
      }}
      onConnect={async (pairingUrl) => {
        const result = await connectPairingEnvironment({ pairingUrl });
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) return { _tag: "Failure", error: null };
          const err = squashAtomCommandFailure(result);
          return { _tag: "Failure", error: thrownErrorMessage(err, m) ?? "" };
        }
        return { _tag: "Success" };
      }}
    />
  );
}

export function JoinSharedSessionDialogView(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly readClipboardText?: () => Promise<string>;
  readonly onConnect: (
    pairingUrl: string,
  ) => Promise<
    { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly error: string | null }
  >;
}) {
  const gt = useGT();
  const inputId = useId();
  const formId = useId();
  const [linkInput, setLinkInput] = useState("");
  const [joining, setJoining] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const readClipboard = props.readClipboardText;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prefill clipboard pairing URL once on open so joining takes one click
  useEffect(() => {
    if (!props.open || !readClipboard) return;
    let cancelled = false;
    void readClipboard().then((text) => {
      if (cancelled) return;
      const detected = normalizeSharedSessionLink(text);
      if (detected) {
        setLinkInput((current) => (current.trim().length === 0 ? detected : current));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [props.open, readClipboard]);

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (joining) return;
    const normalized = normalizeSharedSessionLink(linkInput);
    if (!normalized) {
      setErrorText(gt`Paste a valid shared session link (https://.../pair#token=...).`);
      return;
    }
    setJoining(true);
    setErrorText(null);
    const result = await props.onConnect(normalized);
    setJoining(false);
    if (result._tag === "Failure") {
      if (result.error !== null) {
        setErrorText(result.error || gt`Could not join this shared session.`);
      }
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Joined shared session`,
        description: gt`The shared session now appears under Shared in your sidebar.`,
      }),
    );
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Join shared session</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Paste a shared session link to open it in your Shared sidebar section without leaving
              your own workspace.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form id={formId} onSubmit={(event) => void handleSubmit(event)}>
            <div className="flex flex-col gap-2">
              <Label htmlFor={inputId}>
                <T>Shared session link</T>
              </Label>
              <Input
                id={inputId}
                dir="ltr"
                autoFocus
                spellCheck={false}
                autoComplete="off"
                value={linkInput}
                onChange={(event) => {
                  setLinkInput(event.currentTarget.value);
                  if (errorText) setErrorText(null);
                }}
                placeholder="https://.../pair#token=..."
                disabled={joining}
              />
              {errorText ? (
                <p className="text-destructive-foreground text-xs">{errorText}</p>
              ) : null}
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={joining || linkInput.trim().length === 0}>
            <Link2Icon />
            {joining ? gt`Joining…` : gt`Join`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
