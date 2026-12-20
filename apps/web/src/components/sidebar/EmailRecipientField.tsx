import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { type ClipboardEvent, type KeyboardEvent, useRef } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface EmailRecipientValue {
  readonly addresses: readonly string[];
  readonly pending: string;
}

const RECIPIENT_SEPARATORS = new Set([",", ";", "\n", "\r", "\t"]);

function isValidEmailAddress(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 254) return false;
  if (/\s|[<>]/u.test(trimmed)) return false;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at !== trimmed.lastIndexOf("@")) return false;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.length > 64 || domain.length < 3 || !domain.includes(".")) return false;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return false;
  return true;
}

function splitRecipients(text: string): Array<{ readonly text: string; readonly comma: boolean }> {
  const parts: Array<{ readonly text: string; readonly comma: boolean }> = [];
  let part = "";
  let quoted = false;
  let angled = false;
  for (const char of text) {
    if (char === '"' && !angled) quoted = !quoted;
    else if (char === "<" && !quoted) angled = true;
    else if (char === ">" && !quoted) angled = false;
    if (!quoted && !angled && RECIPIENT_SEPARATORS.has(char)) {
      parts.push({ text: part, comma: char === "," });
      part = "";
    } else {
      part += char;
    }
  }
  parts.push({ text: part, comma: false });
  return parts;
}

function isNameBeforeAngled(
  part: { readonly text: string; readonly comma: boolean },
  next: string | undefined,
): boolean {
  return (
    part.comma &&
    part.text.trim() !== "" &&
    !part.text.includes("@") &&
    next?.includes("<") === true
  );
}

function recipientParts(text: string): string[] {
  const split = splitRecipients(text);
  const parts: string[] = [];
  let name = "";
  for (const [index, part] of split.entries()) {
    if (isNameBeforeAngled(part, split[index + 1]?.text)) {
      name += `${part.text},`;
    } else {
      parts.push(name + part.text);
      name = "";
    }
  }
  return parts;
}

function mailtoAddress(value: string): string {
  const address = value.replace(/^mailto:/iu, "").split("?")[0] ?? "";
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

function bareRecipient(token: string): string {
  const trimmed = token.trim();
  const angled = (/<([^<>]*)>/u.exec(trimmed)?.[1] ?? trimmed).trim();
  const address = /^mailto:/iu.test(angled) ? mailtoAddress(angled) : angled;
  return address.replace(/^["']+|["']+$/gu, "").trim();
}

function recipientsOfPart(part: string): string[] {
  const trimmed = part.trim();
  if (trimmed === "") return [];
  if (/<[^<>]*>/u.test(trimmed)) return [bareRecipient(trimmed)];
  const words = trimmed.split(/\s+/u).map(bareRecipient).filter(Boolean);
  const addressWords = words.filter((word) => word.includes("@"));
  return addressWords.length === 0 ? [bareRecipient(trimmed)] : addressWords;
}

function recipientsIn(text: string): string[] {
  return recipientParts(text).flatMap(recipientsOfPart);
}

function typedRecipients(text: string): {
  readonly done: string[];
  readonly rest: string;
} {
  const parts = recipientParts(text);
  const rest = parts.pop() ?? "";
  const done = parts.flatMap(recipientsOfPart);
  const word = bareRecipient(rest);
  if (
    /\s$/u.test(rest) &&
    !rest.includes("<") &&
    !rest.includes('"') &&
    isValidEmailAddress(word)
  ) {
    return { done: [...done, word], rest: "" };
  }
  return { done, rest };
}

function withRecipients(list: readonly string[], added: readonly string[]): string[] {
  const seen = new Set(list.map((address) => address.toLowerCase()));
  const next = [...list];
  for (const address of added) {
    const key = address.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    next.push(address);
  }
  return next;
}

export function createRecipientValue(addresses: readonly string[] = []): EmailRecipientValue {
  return { addresses: withRecipients([], addresses), pending: "" };
}

export function recipientsOf(value: EmailRecipientValue): string[] {
  return withRecipients(value.addresses, recipientsIn(value.pending));
}

export function recipientsValid(value: EmailRecipientValue): boolean {
  return recipientsOf(value).every((address) => isValidEmailAddress(address));
}

export function hasInvalidRecipientChips(value: EmailRecipientValue): boolean {
  return value.addresses.some((address) => !isValidEmailAddress(address));
}

export function EmailRecipientField({
  label,
  value,
  placeholder,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: EmailRecipientValue;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange: (next: EmailRecipientValue) => void;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const focusInput = () => {
    queueMicrotask(() => inputRef.current?.focus());
  };

  const commit = (): boolean => {
    if (value.pending.trim() === "") {
      if (value.pending !== "") onChange({ addresses: [...value.addresses], pending: "" });
      return false;
    }
    onChange({
      addresses: withRecipients(value.addresses, recipientsIn(value.pending)),
      pending: "",
    });
    return true;
  };

  const remove = (address: string) => {
    onChange({
      addresses: value.addresses.filter((item) => item !== address),
      pending: value.pending,
    });
  };

  const edit = (address: string) => {
    const rest = value.pending.trim();
    onChange({
      addresses: value.addresses.filter((item) => item !== address),
      pending: rest === "" ? address : `${rest}, ${address}`,
    });
    focusInput();
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!/[\n\r\t,;]/u.test(text)) return;
    event.preventDefault();
    const field = event.currentTarget;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    const merged = `${field.value.slice(0, start)}${text}${field.value.slice(end)}`;
    onChange({
      addresses: withRecipients(value.addresses, recipientsIn(merged)),
      pending: "",
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && commit()) {
      event.preventDefault();
    } else if (event.key === "Tab" && !event.shiftKey && value.pending.trim() !== "") {
      commit();
    } else if (
      event.key === "Backspace" &&
      event.currentTarget.value === "" &&
      value.addresses.length > 0
    ) {
      event.preventDefault();
      onChange({
        addresses: value.addresses.slice(0, -1),
        pending: "",
      });
    }
  };

  const invalidField = hasInvalidRecipientChips(value);

  return (
    <div
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-1 rounded-lg border bg-background px-2.5 py-1 text-xs shadow-xs/5 transition-colors focus-within:ring-2 focus-within:ring-ring/30 focus-within:ring-inset",
        invalidField ? "border-destructive/70" : "border-input",
        disabled && "opacity-64",
      )}
      onClick={(event) => {
        if (event.target === event.currentTarget) inputRef.current?.focus();
      }}
    >
      <span className="me-1 shrink-0 select-none text-xs font-medium text-muted-foreground">
        {label}
      </span>
      {value.addresses.map((address) => {
        const valid = isValidEmailAddress(address);
        return (
          <span
            key={address}
            data-invalid={valid ? undefined : ""}
            className={cn(
              "inline-flex max-w-full items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-xs",
              valid
                ? "border-border/80 bg-secondary/70 text-foreground"
                : "border-destructive/60 bg-destructive/12 text-destructive-foreground",
            )}
          >
            <SharedTooltipTrigger
              label={valid ? address : gt`Invalid email address: ${{ address }}`}
              render={
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={gt`Edit recipient ${{ address }}`}
                  className="max-w-52 truncate text-left outline-none hover:underline focus-visible:underline"
                  onClick={() => edit(address)}
                  onKeyDown={(event) => {
                    if (event.key !== "Backspace" && event.key !== "Delete") return;
                    event.preventDefault();
                    remove(address);
                    focusInput();
                  }}
                >
                  {address}
                </button>
              }
            />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={disabled}
              aria-label={gt`Remove recipient ${{ address }}`}
              onClick={() => {
                remove(address);
                focusInput();
              }}
            >
              <XIcon className="size-3" aria-hidden />
            </Button>
          </span>
        );
      })}
      <input
        ref={inputRef}
        type="text"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-invalid={invalidField}
        disabled={disabled}
        value={value.pending}
        placeholder={value.addresses.length === 0 ? placeholder : undefined}
        className="min-w-28 flex-1 bg-transparent py-0.5 text-xs text-foreground outline-none placeholder:text-muted-foreground"
        onChange={(event) => {
          const { done, rest } = typedRecipients(event.target.value);
          onChange({
            addresses: withRecipients(value.addresses, done),
            pending: rest,
          });
        }}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        onBlur={commit}
      />
    </div>
  );
}
