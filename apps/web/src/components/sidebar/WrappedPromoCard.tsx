import { T, useGT } from "gt-react";
import { PlayIcon, TrophyIcon, XIcon } from "lucide-react";
import { Button } from "../ui/button";

export interface WrappedPromoCardProps {
  readonly year: number;
  readonly onOpen: () => void;
  readonly onDismiss: () => void;
}

export function WrappedPromoCard({ year, onOpen, onDismiss }: WrappedPromoCardProps) {
  const gt = useGT();
  return (
    <section
      aria-label={gt`OpenBot Wrapped`}
      className="relative overflow-hidden rounded-xl border border-primary/25 bg-gradient-to-br from-primary/12 via-card to-card p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <TrophyIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span>
            <T>OpenBot Wrapped</T>
          </span>
          <span className="rounded bg-primary/15 px-1.5 py-0.5 text-2xs font-medium text-primary tabular-nums">
            {year}
          </span>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss Wrapped recap`}
          onClick={onDismiss}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        <T>Replay your top bots, streaks, routines, and daily rhythm.</T>
      </p>
      <div className="mt-2.5">
        <Button type="button" size="xs" onClick={onOpen}>
          <PlayIcon aria-hidden />
          <T>Watch recap</T>
        </Button>
      </div>
    </section>
  );
}
