import { T, useGT } from "gt-react";
import { LockIcon, Maximize2Icon, MonitorIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { OpenBotChatCard } from "./OpenBotChatCard";

export interface BrowserSecretVaultInfo {
  readonly server: string | null;
  readonly blocked?: "role" | "version" | undefined;
}

export interface BrowserSecretDecisionPayload {
  readonly requestId: string;
  readonly agentId?: string | undefined;
  readonly decision: "submit" | "cancel" | "takeover";
  readonly secret?: string | undefined;
  readonly saveToVault?: true | undefined;
}

export interface OpenBotBrowserSecretCardData {
  readonly kind: "browser-secret";
  readonly requestId: string;
  readonly agentId?: string | undefined;
  readonly tabId?: string | undefined;
  readonly method: string;
  readonly origin?: string | undefined;
  readonly digits?: number | undefined;
  readonly vaultSkip?: string | undefined;
  readonly previewUrl?: string | undefined;
  readonly vault?: BrowserSecretVaultInfo | undefined;
}

const VAULT_SKIP_MESSAGES: Readonly<Record<string, string>> = {
  "agent-script": "Skipped vault auto-fill because the page uses a custom sign-in script.",
  "field-kind": "Skipped vault auto-fill because the field type requires manual verification.",
  "login-choice": "Multiple vault entries matched this origin; enter the credential once.",
  "no-secret": "No saved credential found in the vault for this origin.",
  "vault-unreadable": "The credential vault is currently locked or unreadable.",
};

export interface BrowserSecretCardProps {
  readonly data: OpenBotBrowserSecretCardData;
  readonly variant?: "card" | "island" | undefined;
  readonly onOpenBrowser?: (() => void) | undefined;
  readonly onRespond?: ((input: BrowserSecretDecisionPayload) => Promise<void> | void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

export function BrowserSecretCard({
  data,
  variant = "card",
  onOpenBrowser,
  onRespond,
  onReply,
}: BrowserSecretCardProps) {
  const gt = useGT();
  const formId = useId();
  const saveId = useId();
  const [value, setValue] = useState("");
  const [saveToVault, setSaveToVault] = useState(!data.vault?.blocked);
  const [pending, setPending] = useState(false);
  const [settled, setSettled] = useState<"submit" | "cancel" | "takeover" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);

  const isPassword = data.method === "password";
  const digits =
    typeof data.digits === "number" && Number.isInteger(data.digits) && data.digits > 0
      ? data.digits
      : null;
  const saveBlocked = Boolean(data.vault?.blocked);

  const title =
    data.method === "password"
      ? gt`Enter password`
      : data.method === "authenticator"
        ? gt`Enter authenticator code`
        : data.method === "code"
          ? gt`Enter verification code`
          : data.method;

  const isValid = isPassword || digits === null ? value.length > 0 : value.length === digits;

  const vaultSkipNote = data.vaultSkip
    ? (VAULT_SKIP_MESSAGES[data.vaultSkip] ?? data.vaultSkip)
    : null;

  const submitDecision = async (decision: "submit" | "cancel" | "takeover") => {
    if (pending || settled) return;
    if (decision === "submit" && !isValid) return;

    if (decision === "submit" && !onRespond) {
      setError(gt`Private credential submission is unavailable in this view.`);
      return;
    }
    if (decision !== "submit" && !onRespond && !onReply) {
      setError(gt`Unable to send response.`);
      return;
    }

    setPending(true);
    setError(null);
    const secretValue = value;
    const payload: BrowserSecretDecisionPayload = {
      requestId: data.requestId,
      ...(data.agentId ? { agentId: data.agentId } : {}),
      decision,
      ...(decision === "submit" ? { secret: secretValue } : {}),
      ...(decision === "submit" && data.vault && isPassword && saveToVault && !saveBlocked
        ? { saveToVault: true }
        : {}),
    };

    let ok = true;
    let errText: string | null = null;

    if (onRespond) {
      await Promise.resolve(onRespond(payload)).catch((cause: unknown) => {
        ok = false;
        errText = cause instanceof Error ? cause.message : gt`Failed to submit browser credential.`;
      });
    } else if (onReply && decision !== "submit") {
      const label =
        decision === "takeover"
          ? `Taking over browser sign-in for request ${data.requestId}.`
          : `Cancelled browser credential request ${data.requestId}.`;
      const sent = await Promise.resolve(onReply(label)).catch(() => false);
      if (!sent) {
        ok = false;
        errText = gt`Unable to send response.`;
      }
    } else {
      ok = false;
      errText = gt`Unable to send response.`;
    }

    if (ok && decision === "submit") {
      setValue("");
    }
    setPending(false);
    if (ok) {
      setSettled(decision);
    } else {
      setError(errText ?? gt`Request failed.`);
    }
  };

  const handleOtpDigit = (index: number, raw: string) => {
    if (digits === null) return;
    const cleaned = raw.replace(/\D/gu, "");
    if (cleaned.length > 1) {
      const next = cleaned.slice(0, digits);
      setValue(next);
      setError(null);
      const focusIdx = Math.min(digits - 1, next.length);
      otpRefs.current[focusIdx]?.focus();
      return;
    }
    const chars = Array.from({ length: digits }, (_, i) => value[i] ?? "");
    chars[index] = cleaned;
    const joined = chars.join("").slice(0, digits);
    setValue(joined);
    setError(null);
    if (cleaned && index + 1 < digits) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (digits === null) return;
    if (event.key === "Backspace" && !value[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowLeft" && index > 0) {
      otpRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index + 1 < digits) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const statusObj = error
    ? ({ kind: "error", text: error } as const)
    : pending
      ? ({ kind: "busy", text: gt`Submitting…` } as const)
      : settled === "submit"
        ? ({ kind: "done", text: gt`Credential submitted privately` } as const)
        : settled === "takeover"
          ? ({ kind: "done", text: gt`Browser takeover requested` } as const)
          : settled === "cancel"
            ? ({ kind: "note", text: gt`Cancelled` } as const)
            : undefined;

  const inputSection = (
    <form
      id={formId}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submitDecision("submit");
      }}
    >
      {vaultSkipNote ? <p className="text-xs text-muted-foreground">{vaultSkipNote}</p> : null}

      {isPassword ? (
        <div className="flex flex-col gap-2">
          <Input
            type="password"
            autoComplete="off"
            maxLength={4096}
            aria-label={gt`Password`}
            placeholder={gt`Password`}
            value={value}
            disabled={pending || settled !== null}
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
            }}
          />
          {data.vault ? (
            <label
              htmlFor={saveId}
              className="flex items-center gap-2 text-xs text-muted-foreground"
            >
              <Checkbox
                id={saveId}
                checked={!saveBlocked && saveToVault}
                disabled={pending || settled !== null || saveBlocked}
                onCheckedChange={(checked) => setSaveToVault(checked === true)}
              />
              <span>
                {data.vault.server ? (
                  <>
                    <T>Save to vault on</T>{" "}
                    <strong className="text-foreground">{data.vault.server}</strong>
                  </>
                ) : (
                  <T>Save to local vault</T>
                )}
              </span>
            </label>
          ) : null}
        </div>
      ) : digits !== null ? (
        <div className="flex items-center gap-1.5" role="group" aria-label={gt`Verification code`}>
          {Array.from({ length: digits }, (_, index) => (
            <input
              key={index}
              ref={(el) => {
                otpRefs.current[index] = el;
              }}
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={digits}
              aria-label={gt`Digit ${index + 1}`}
              disabled={pending || settled !== null}
              value={value[index] ?? ""}
              onChange={(event) => handleOtpDigit(index, event.target.value)}
              onKeyDown={(event) => handleOtpKeyDown(index, event)}
              className="h-9 w-9 rounded-md border border-input bg-background text-center font-mono text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
            />
          ))}
        </div>
      ) : (
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={64}
          aria-label={gt`Verification code`}
          placeholder={gt`Verification code`}
          value={value}
          disabled={pending || settled !== null}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
        />
      )}
    </form>
  );

  const actionsRow =
    settled === null ? (
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground">
          <ShieldCheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
          <T>Not added to chat history</T>
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={pending}
            onClick={() => void submitDecision("cancel")}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant={variant === "card" ? "secondary" : "ghost"}
            disabled={pending}
            onClick={() => void submitDecision("takeover")}
          >
            <T>Take over</T>
          </Button>
          <Button type="submit" size="xs" form={formId} disabled={!isValid || pending}>
            <T>Submit</T>
          </Button>
        </div>
      </div>
    ) : null;

  if (variant === "island") {
    return (
      <div className="flex w-full max-w-md flex-col gap-2.5 rounded-xl border border-border/80 bg-card p-3 text-sm shadow-sm">
        <header className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <LockIcon className="size-4 text-muted-foreground" aria-hidden />
            <div>
              <h3 className="text-xs font-medium text-foreground">{title}</h3>
              {data.origin ? <p className="text-2xs text-muted-foreground">{data.origin}</p> : null}
            </div>
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Cancel`}
            disabled={pending}
            onClick={() => void submitDecision("cancel")}
          >
            <XIcon aria-hidden />
          </Button>
        </header>
        {inputSection}
        {actionsRow}
      </div>
    );
  }

  return (
    <OpenBotChatCard
      icon={<LockIcon className="size-4" />}
      eyebrow={<T>Browser credential</T>}
      title={title}
      subtitle={
        data.origin ? (
          <span>
            <T>Submit once to</T> <strong className="text-foreground">{data.origin}</strong>
          </span>
        ) : undefined
      }
      status={statusObj}
    >
      {inputSection}

      {data.previewUrl && settled === null ? (
        <figure className="overflow-hidden rounded-lg border border-border/70 bg-muted/20">
          <figcaption className="flex items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <MonitorIcon className="size-3.5" aria-hidden />
              <T>Sign-in page</T>
              {data.origin ? <span>· {data.origin}</span> : null}
            </span>
            {onOpenBrowser ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenBrowser}>
                <Maximize2Icon aria-hidden />
                <T>Open in browser</T>
              </Button>
            ) : null}
          </figcaption>
          <img
            src={data.previewUrl}
            alt={gt`Browser sign-in preview`}
            className="max-h-44 w-full object-cover object-top"
          />
        </figure>
      ) : null}

      {actionsRow}
    </OpenBotChatCard>
  );
}
