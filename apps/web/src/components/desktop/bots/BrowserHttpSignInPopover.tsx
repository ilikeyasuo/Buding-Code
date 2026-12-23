import { T, useGT } from "gt-react";
import { EyeIcon, EyeOffIcon, LockIcon, XIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";

export interface BrowserHttpSignInPopoverProps {
  readonly site: string;
  readonly refused: boolean;
  readonly username: string;
  readonly onUsernameChange: (username: string) => void;
  readonly onSubmit: (username: string, password: string) => Promise<void>;
  readonly onCancel: () => Promise<void>;
}

function focusIsFree(doc: Document): boolean {
  const active = doc.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return false;
  return !(active instanceof HTMLElement && active.isContentEditable);
}

function errorMessageOf(failure: unknown, fallback: string): string {
  if (failure instanceof Error && failure.message.trim().length > 0) return failure.message;
  if (typeof failure === "string" && failure.trim().length > 0) return failure;
  return fallback;
}

export function BrowserHttpSignInPopover({
  site,
  refused,
  username: initialUsername,
  onUsernameChange,
  onSubmit,
  onCancel,
}: BrowserHttpSignInPopoverProps) {
  const gt = useGT();
  const id = useId();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus username field on mount when no other input holds focus.
  useEffect(() => {
    const input = usernameInputRef.current;
    if (!input) return;
    if (
      (typeof input.checkVisibility !== "function" || input.checkVisibility()) &&
      focusIsFree(input.ownerDocument)
    ) {
      input.focus();
    }
  }, []);

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(errorMessageOf(failure, gt`Sign-in failed. Please try again.`));
    }
    setPassword("");
    setPending(false);
  };

  const cancel = () => {
    if (!pending) void run(onCancel);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || (!username && !password)) return;
    void run(() => onSubmit(username, password));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };

  const fieldError = error ?? (refused ? gt`Username or password was not accepted.` : undefined);

  return (
    <form
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      noValidate
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      className="flex w-full max-w-xs flex-col gap-3 rounded-2xl border border-border/80 bg-popover p-3.5 text-popover-foreground shadow-xl"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <LockIcon className="size-3.5" aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <strong id={`${id}-title`} className="truncate text-xs font-semibold text-foreground">
            {gt`Sign in to ${{ site }}`}
          </strong>
          <span id={`${id}-description`} className="text-2xs text-muted-foreground">
            <T>This site requires HTTP authentication.</T>
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Cancel`}
          title={gt`Cancel`}
          disabled={pending}
          onClick={cancel}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-username`}>
          <T>Username</T>
        </Label>
        <Input
          ref={usernameInputRef}
          id={`${id}-username`}
          size="sm"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          disabled={pending}
          onValueChange={(value) => {
            setUsername(value);
            onUsernameChange(value);
          }}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-password`}>
          <T>Password</T>
        </Label>
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <Input
              id={`${id}-password`}
              type={shown ? "text" : "password"}
              size="sm"
              autoComplete="off"
              value={password}
              disabled={pending}
              onValueChange={setPassword}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={shown ? gt`Hide password` : gt`Show password`}
            aria-pressed={shown}
            onClick={() => setShown((value) => !value)}
          >
            {shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          </Button>
        </div>
        {fieldError ? (
          <p role="alert" className="text-2xs text-destructive">
            {fieldError}
          </p>
        ) : null}
      </div>

      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={cancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={pending || (!username && !password)}>
          {pending ? <T>Signing in…</T> : <T>Sign in</T>}
        </Button>
      </div>
    </form>
  );
}
