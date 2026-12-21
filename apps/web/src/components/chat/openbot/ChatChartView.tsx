import { useGT } from "gt-react";
import { BarChart3Icon, Maximize2Icon } from "lucide-react";
import { useState } from "react";

import {
  ExtendedChatChart,
  type ChatChartFit,
  type ExtendedChatChartPayload,
} from "../../charts/ChatChart";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";

export interface OpenBotChartCardData {
  readonly kind: "chart";
  readonly title?: string | undefined;
  readonly chartType: string;
  readonly payload: ExtendedChatChartPayload;
}

export interface ChatChartViewProps {
  readonly data: OpenBotChartCardData;
  readonly fit?: ChatChartFit | undefined;
}

export function ChatChartView({ data, fit }: ChatChartViewProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);

  const title =
    data.title ??
    (data.payload.kind === "spec" ? data.payload.spec.title : data.payload.title) ??
    "";
  const displayTitle = title || data.chartType;

  return (
    <section
      aria-label={displayTitle}
      className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm text-card-foreground"
      data-openbot-chart={data.chartType}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BarChart3Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {title ? (
            <span className="truncate text-xs font-medium text-foreground">{title}</span>
          ) : null}
          <Badge size="sm" variant="secondary">
            {data.chartType}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Expand chart`}
            title={gt`Expand chart`}
            onClick={() => setExpanded(true)}
          >
            <Maximize2Icon aria-hidden />
          </Button>
        </div>
      </header>

      <div className="p-3">
        <ExtendedChatChart payload={data.payload} fit={fit} showExport />
      </div>

      {expanded ? (
        <Dialog open onOpenChange={setExpanded}>
          <DialogPopup className="sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle>{displayTitle}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="p-2">
                <ExtendedChatChart
                  payload={data.payload}
                  fit={{ height: 420, legend: true, narrow: false }}
                  showExport
                />
              </div>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </section>
  );
}
