import { msg, part, plural, T, useGT, useLocale, useMessages, type Msg } from "gt-react";
import { ChevronDownIcon, ExternalLinkIcon, GiftIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { APP_BASE_NAME } from "../../branding";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  summarizeWhatsNew,
  whatsNewEntry,
  type WhatsNewGroup,
  type WhatsNewGroupType,
  type WhatsNewNotes,
  type WhatsNewRelease,
} from "./WhatsNewReleases";

const GROUP_LABELS: Readonly<Record<WhatsNewGroupType, string | Msg>> = {
  added: msg({ context: "release notes section" })`New`,
  changed: msg({ context: "release notes section" })`Improved`,
  fixed: msg({ context: "release notes section" })`Fixed`,
};

const GROUP_DOT_CLASSES: Readonly<Record<WhatsNewGroupType, string>> = {
  added: "bg-success",
  changed: "bg-info",
  fixed: "bg-warning",
};

const OPEN_FIX_LIMIT = 3;

export interface WhatsNewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly version: string;
  readonly previousVersion: string | null;
  readonly notes: WhatsNewNotes;
  readonly onRetry: () => void;
  readonly onOpenChangelog: () => void;
}

function formatReleaseDate(date: string, locale: string): string {
  const parts = date.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (!year || !month || !day) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(Date.UTC(year, month - 1, day));
  } catch {
    return date;
  }
}

function WhatsNewVersionLine({
  version,
  previousVersion,
  date,
}: {
  readonly version: string;
  readonly previousVersion: string | null;
  readonly date: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const formattedDate = formatReleaseDate(date, locale);
  const versionText = previousVersion
    ? gt`Updated from ${{ from: previousVersion }} to ${{ to: version }}`
    : gt`Version ${{ version }}`;

  return (
    <>
      {versionText}
      {formattedDate ? (
        <>
          <span aria-hidden="true"> · </span>
          <time dateTime={date}>{formattedDate}</time>
        </>
      ) : null}
    </>
  );
}

function WhatsNewItem({ text }: { readonly text: string }) {
  const entry = whatsNewEntry(text);
  return (
    <li className="text-sm leading-relaxed text-foreground">
      <span className="font-medium">{entry.headline}</span>
      {entry.detail ? <span className="text-muted-foreground"> {entry.detail}</span> : null}
    </li>
  );
}

function WhatsNewGroupSection({ group }: { readonly group: WhatsNewGroup }) {
  const gt = useGT();
  const m = useMessages();
  const collapsible = group.type === "fixed" && group.items.length > OPEN_FIX_LIMIT;
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const titleId = useId();

  return (
    <section className="space-y-2.5" aria-labelledby={titleId}>
      <h3 id={titleId} className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full", GROUP_DOT_CLASSES[group.type])}
        />
        <span>{m(GROUP_LABELS[group.type])}</span>
        <Badge variant="outline">{group.items.length}</Badge>
      </h3>
      {!collapsible || expanded ? (
        <ul id={listId} className="space-y-2 ps-4">
          {group.items.map((item) => (
            <WhatsNewItem key={item} text={item} />
          ))}
        </ul>
      ) : null}
      {collapsible ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded
            ? gt`Hide fixes`
            : gt`${plural(
                { count: group.items.length },
                {
                  one: part`Show ${{ count: group.items.length }} fix`,
                  other: part`Show ${{ count: group.items.length }} fixes`,
                },
              )}`}
          <ChevronDownIcon
            aria-hidden="true"
            className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
          />
        </Button>
      ) : null}
    </section>
  );
}

function WhatsNewBody({
  notes,
  releases,
  onRetry,
}: {
  readonly notes: WhatsNewNotes;
  readonly releases: readonly WhatsNewRelease[];
  readonly onRetry: () => void;
}) {
  const noticeTitleId = useId();
  const summary = summarizeWhatsNew(releases);

  if (notes.status === "loading") {
    return (
      <div className="flex min-h-36 flex-col items-center justify-center gap-2 py-8 text-center">
        <p className="text-sm text-muted-foreground">
          <T>Loading the release notes…</T>
        </p>
      </div>
    );
  }

  if (notes.status === "failed") {
    return (
      <div
        role="alert"
        className="flex min-h-36 flex-col items-center justify-center gap-2.5 py-8 text-center"
      >
        <TriangleAlertIcon aria-hidden="true" className="size-6 text-warning" />
        <h3 className="text-sm font-semibold text-foreground">
          <T>The release notes did not load</T>
        </h3>
        <p className="max-w-sm text-xs text-muted-foreground">
          <T>
            Make sure that you are online and try again. The full changelog also shows all changes.
          </T>
        </p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  if (summary.groups.length === 0 && summary.notices.length === 0) {
    return (
      <div className="flex min-h-36 flex-col items-center justify-center gap-2 py-8 text-center">
        <h3 className="text-sm font-semibold text-foreground">
          <T>No new features in this version</T>
        </h3>
        <p className="max-w-sm text-xs text-muted-foreground">
          <T>This version has no notes to show here. The full changelog shows all changes.</T>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {summary.notices.length > 0 ? (
        <section
          aria-labelledby={noticeTitleId}
          className="space-y-2 rounded-lg border border-warning/30 bg-warning-surface p-3.5"
        >
          <h3
            id={noticeTitleId}
            className="flex items-center gap-2 text-xs font-semibold tracking-wide text-warning-foreground uppercase"
          >
            <TriangleAlertIcon aria-hidden="true" className="size-3.5 text-warning" />
            <T>Do this after the update</T>
          </h3>
          <ul className="space-y-1.5 ps-4">
            {summary.notices.map((notice) => (
              <WhatsNewItem key={notice} text={notice} />
            ))}
          </ul>
        </section>
      ) : null}

      {summary.groups.map((group) => (
        <WhatsNewGroupSection key={group.type} group={group} />
      ))}
    </div>
  );
}

export function WhatsNewDialog({
  open,
  onOpenChange,
  version,
  previousVersion,
  notes,
  onRetry,
  onOpenChangelog,
}: WhatsNewDialogProps) {
  const gt = useGT();
  const releases: readonly WhatsNewRelease[] = notes.status === "ready" ? notes.releases : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup aria-busy={notes.status === "loading" ? "true" : undefined}>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-muted/60 text-foreground"
            >
              <GiftIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <DialogTitle>{gt`What’s new in ${{ appName: APP_BASE_NAME }}`}</DialogTitle>
              <DialogDescription>
                <WhatsNewVersionLine
                  version={version}
                  previousVersion={previousVersion}
                  date={releases[0]?.date ?? ""}
                />
              </DialogDescription>
            </div>
          </div>
          <p className="sr-only" role="status">
            {notes.status === "loading" ? gt`Loading the release notes…` : ""}
          </p>
        </DialogHeader>

        <DialogPanel>
          <WhatsNewBody notes={notes} releases={releases} onRetry={onRetry} />
        </DialogPanel>

        <DialogFooter className="sm:justify-between">
          <Button type="button" variant="ghost" onClick={onOpenChangelog}>
            <T>Full changelog</T>
            <ExternalLinkIcon aria-hidden="true" />
          </Button>
          <DialogAction type="button" onClick={() => onOpenChange(false)}>
            <T>Got it</T>
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
