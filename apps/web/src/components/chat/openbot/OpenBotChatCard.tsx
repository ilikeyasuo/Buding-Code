import { T } from "gt-react";
import { AlertTriangleIcon, CheckIcon, ChevronRightIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createDeferredStorage } from "../../../lib/storage";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

export interface OpenBotCardStatusAction {
  readonly label: string;
  readonly onClick: () => void;
}

export type OpenBotCardStatus =
  | { readonly kind: "note"; readonly text: string; readonly action?: OpenBotCardStatusAction }
  | { readonly kind: "busy"; readonly text: string }
  | { readonly kind: "done"; readonly text: string }
  | { readonly kind: "error"; readonly text: string };

interface SuggestionDismissalState {
  readonly dismissed: Readonly<Record<string, boolean>>;
  readonly setDismissed: (key: string, value: boolean) => void;
}

const dismissalStorage = createDeferredStorage<string>(globalThis.localStorage, (value) => value);

const useSuggestionDismissalStore = create<SuggestionDismissalState>()(
  persist(
    (set) => ({
      dismissed: {},
      setDismissed: (key, value) =>
        set((state) => ({
          dismissed: {
            ...state.dismissed,
            [key]: value,
          },
        })),
    }),
    {
      name: "t3code:openbot-suggestion-dismissals:v1",
      storage: createJSONStorage(() => dismissalStorage),
      partialize: (state) => ({ dismissed: state.dismissed }),
    },
  ),
);

export function useSuggestionDismissed(key: string): readonly [boolean, (value: boolean) => void] {
  const dismissed = useSuggestionDismissalStore((state) => state.dismissed[key] === true);
  const setDismissed = useSuggestionDismissalStore((state) => state.setDismissed);
  return [dismissed, (value: boolean) => setDismissed(key, value)];
}

export function OpenBotChatCard({
  icon,
  eyebrow,
  title,
  subtitle,
  removed = false,
  headerActions,
  onOpen,
  openLabel,
  status,
  className,
  children,
}: {
  readonly icon: ReactNode;
  readonly eyebrow?: ReactNode;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly removed?: boolean;
  readonly headerActions?: ReactNode;
  readonly onOpen?: (() => void) | undefined;
  readonly openLabel?: string | undefined;
  readonly status?: OpenBotCardStatus | undefined;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "flex w-full max-w-2xl flex-col gap-2.5 rounded-xl border border-border/80 bg-card p-3 text-sm text-card-foreground",
        removed && "opacity-65",
        className,
      )}
    >
      <header className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            aria-hidden
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-muted-foreground"
          >
            {icon}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            {eyebrow ? (
              <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                {eyebrow}
              </div>
            ) : null}
            <h3 id={titleId} className="truncate font-medium text-foreground">
              {title}
            </h3>
            {subtitle ? <div className="text-xs text-muted-foreground">{subtitle}</div> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {headerActions}
          {onOpen && !removed ? (
            <Button type="button" size="xs" variant="ghost" aria-label={openLabel} onClick={onOpen}>
              <T context="verb, opens a linked item">Open</T>
              <ChevronRightIcon className="rtl:rotate-180" aria-hidden />
            </Button>
          ) : null}
        </div>
      </header>

      {children}

      {status ? (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs">
          {status.kind === "error" ? (
            <span role="alert" className="flex items-center gap-1.5 text-destructive">
              <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
              <span>{status.text}</span>
            </span>
          ) : status.kind === "busy" ? (
            <span role="status" className="flex items-center gap-1.5 text-muted-foreground">
              <Spinner className="size-3 shrink-0" />
              <span>{status.text}</span>
            </span>
          ) : status.kind === "done" ? (
            <span role="status" className="flex items-center gap-1.5 text-success">
              <CheckIcon className="size-3.5 shrink-0" aria-hidden />
              <span>{status.text}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">{status.text}</span>
          )}
          {status.kind === "note" && status.action ? (
            <Button type="button" size="xs" variant="outline" onClick={status.action.onClick}>
              {status.action.label}
            </Button>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
}
