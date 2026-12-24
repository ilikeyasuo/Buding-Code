import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotCustomWidget,
  OpenBotCustomWidgetAccent,
  OpenBotCustomWidgetBody,
  OpenBotCustomWidgetPicture,
  OpenBotCustomWidgetRefreshMinutes,
} from "@t3tools/contracts/openbotWidgets";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const WIDGET_ACCENT_CLASSES: Record<
  OpenBotCustomWidgetAccent,
  { readonly dot: string; readonly bar: string; readonly stroke: string }
> = {
  blue: { dot: "bg-blue-500", bar: "bg-blue-500", stroke: "stroke-blue-500" },
  green: { dot: "bg-emerald-500", bar: "bg-emerald-500", stroke: "stroke-emerald-500" },
  orange: { dot: "bg-orange-500", bar: "bg-orange-500", stroke: "stroke-orange-500" },
  purple: { dot: "bg-purple-500", bar: "bg-purple-500", stroke: "stroke-purple-500" },
  pink: { dot: "bg-pink-500", bar: "bg-pink-500", stroke: "stroke-pink-500" },
  teal: { dot: "bg-teal-500", bar: "bg-teal-500", stroke: "stroke-teal-500" },
  red: { dot: "bg-red-500", bar: "bg-red-500", stroke: "stroke-red-500" },
  gray: { dot: "bg-zinc-500", bar: "bg-zinc-500", stroke: "stroke-zinc-500" },
};

function formatRefreshInterval(
  minutes: OpenBotCustomWidgetRefreshMinutes,
  gt: ReturnType<typeof useGT>,
): string {
  if (minutes < 60) return gt`Every ${{ count: minutes }}m`;
  const hours = Math.round(minutes / 60);
  return gt`Every ${{ count: hours }}h`;
}

function sparklinePoints(points: readonly number[], width: number, height: number): string {
  if (points.length < 2) return "";
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  return points
    .map((value, idx) => {
      const x = (idx / (points.length - 1)) * width;
      const y = height - ((value - min) / span) * (height - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function DesignWidgetPreview({
  environmentId,
  widgetId,
  widgetName,
  design,
}: {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
  readonly widgetName: string;
  readonly design: Extract<OpenBotCustomWidgetBody, { readonly layout: "design" }>["design"];
}) {
  const gt = useGT();
  const runWidgetsAction = useAtomCommand(serverEnvironment.openbotWidgetsAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const pictures = design.pictures ?? [];
  const primaryPicture = pictures.find((entry) => entry.key === "preview") ?? pictures[0] ?? null;
  const pictureKey = primaryPicture?.key ?? null;
  const pictureHash = primaryPicture?.hash ?? "";
  const [loaded, setLoaded] = useState<{
    readonly cacheKey: string;
    readonly picture: OpenBotCustomWidgetPicture | null;
  } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const cacheKey = pictureKey ? `${widgetId}:${pictureKey}:${pictureHash}` : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch custom widget preview picture bytes via RPC whenever widget picture key or hash changes.
  useEffect(() => {
    if (!pictureKey || !cacheKey) return;
    let cancelled = false;
    void runWidgetsAction({
      environmentId,
      input: { _tag: "readPicture", widgetId, key: pictureKey },
    }).then((res) => {
      if (cancelled) return;
      if (res._tag === "Success" && res.value._tag === "picture" && res.value.picture) {
        setLoaded({ cacheKey, picture: res.value.picture });
      } else {
        setFailedKey(cacheKey);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, environmentId, pictureKey, runWidgetsAction, widgetId]);

  if (cacheKey && loaded?.cacheKey === cacheKey && loaded.picture) {
    const src = `data:${loaded.picture.type};base64,${loaded.picture.data}`;
    return (
      <div className="overflow-hidden rounded-lg border border-border/60 bg-muted/20">
        <img
          src={src}
          alt={gt`${{ widget: widgetName }} preview`}
          className="max-h-48 w-full object-contain"
        />
      </div>
    );
  }

  if (cacheKey && failedKey !== cacheKey) {
    return (
      <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border/60 bg-muted/20 text-xs text-muted-foreground">
        <T>Loading widget preview…</T>
      </div>
    );
  }

  const valueEntries = design.values ? Object.entries(design.values).slice(0, 4) : [];
  if (valueEntries.length > 0) {
    return (
      <div className="space-y-1 rounded-lg border border-border/60 bg-muted/20 p-2">
        {valueEntries.map(([key, val]) => (
          <div key={key} className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate text-muted-foreground">{key}</span>
            <span className="shrink-0 font-medium text-foreground tabular-nums">
              {typeof val === "string" || typeof val === "number" || typeof val === "boolean"
                ? String(val)
                : JSON.stringify(val)}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <p className="text-xs text-muted-foreground">
      <T>No preview image available yet.</T>
    </p>
  );
}

export function CustomWidgetBodyPreview({
  environmentId,
  widgetId,
  widgetName,
  body,
  accent,
}: {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
  readonly widgetName: string;
  readonly body: OpenBotCustomWidgetBody;
  readonly accent: OpenBotCustomWidgetAccent;
}) {
  const accentStyle = WIDGET_ACCENT_CLASSES[accent];

  if (body.layout === "number") {
    const points = body.trend?.points ?? [];
    return (
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {body.value}
          </div>
          {body.caption ? <p className="text-xs text-muted-foreground">{body.caption}</p> : null}
        </div>
        {points.length >= 2 ? (
          <svg viewBox="0 0 120 28" className="h-7 w-28 shrink-0" aria-hidden="true">
            <polyline
              fill="none"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={accentStyle.stroke}
              points={sparklinePoints(points, 120, 28)}
            />
          </svg>
        ) : null}
      </div>
    );
  }

  if (body.layout === "progress") {
    const percent = body.max > 0 ? Math.max(0, Math.min(100, (body.value / body.max) * 100)) : 0;
    const roundedPercent = Math.round(percent);
    return (
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="font-medium text-foreground tabular-nums">
            {body.value} / {body.max}
          </span>
          <span className="text-muted-foreground tabular-nums">{roundedPercent}%</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full ${accentStyle.bar}`}
            style={{ width: `${percent}%` }}
          />
        </div>
        {body.caption ? <p className="text-xs text-muted-foreground">{body.caption}</p> : null}
      </div>
    );
  }

  if (body.layout === "text") {
    return (
      <p className="line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
        {body.text}
      </p>
    );
  }

  if (body.layout === "list") {
    if (body.items.length === 0) {
      return (
        <p className="text-xs text-muted-foreground">
          <T>No items yet</T>
        </p>
      );
    }
    const visibleItems = body.items.slice(0, 5);
    const remainingCount = body.items.length - visibleItems.length;
    const keyCounts = new Map<string, number>();
    const keyedItems = visibleItems.map((item) => {
      const base = `${item.label}:${item.value}`;
      const count = (keyCounts.get(base) ?? 0) + 1;
      keyCounts.set(base, count);
      return { key: count === 1 ? base : `${base}#${count}`, item };
    });
    return (
      <div className="space-y-1">
        {keyedItems.map(({ key, item }) => (
          <div
            key={key}
            className="flex items-baseline justify-between gap-3 border-b border-border/40 pb-1 text-xs last:border-b-0 last:pb-0"
          >
            <span className="min-w-0 truncate text-muted-foreground">{item.label}</span>
            <span className="shrink-0 font-medium text-foreground tabular-nums">{item.value}</span>
          </div>
        ))}
        {remainingCount > 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              +<Var>{remainingCount}</Var> more
            </T>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <DesignWidgetPreview
      environmentId={environmentId}
      widgetId={widgetId}
      widgetName={widgetName}
      design={body.design}
    />
  );
}

export function DashboardCustomWidgetsSection({
  environmentId,
  label,
  showLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly showLabel: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const widgetsResult = useAtomValue(
    serverEnvironment.openbotWidgets({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotWidgetsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotWidgetsAction);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (AsyncResult.isFailure(widgetsResult)) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {formatEnvironmentQueryError(widgetsResult.cause, messages) ??
          gt`Could not load custom widgets.`}
      </p>
    );
  }

  const widgets: readonly OpenBotCustomWidget[] = AsyncResult.isSuccess(widgetsResult)
    ? widgetsResult.value.widgets
    : [];

  const handleRefresh = async (widget: OpenBotCustomWidget) => {
    setBusyId(widget.id);
    const res = await runAction({
      environmentId,
      input: { _tag: "refresh", widgetId: widget.id },
    });
    setBusyId(null);
    if (res._tag === "Success" && res.value._tag === "refreshed") {
      if (res.value.result._tag === "refreshed") {
        toastManager.add({ type: "success", title: gt`Refreshed ${{ widget: widget.name }}` });
      } else if (res.value.result._tag === "failed") {
        toastManager.add({
          type: "error",
          title: gt`Refresh failed for ${{ widget: widget.name }}`,
          description: res.value.result.detail,
        });
      }
    }
  };

  const handleToggleAutoRefresh = async (widget: OpenBotCustomWidget, on: boolean) => {
    setBusyId(widget.id);
    await runAction({
      environmentId,
      input: { _tag: "autoRefresh", widgetId: widget.id, on },
    });
    setBusyId(null);
  };

  const handleRemove = async (widget: OpenBotCustomWidget) => {
    setBusyId(widget.id);
    const res = await runAction({
      environmentId,
      input: { _tag: "remove", widgetId: widget.id },
    });
    setBusyId(null);
    if (res._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Removed widget ${{ widget: widget.name }}` });
    }
  };

  return (
    <section className="space-y-3">
      {showLabel ? <h3 className="text-sm font-medium text-foreground">{label}</h3> : null}
      {widgets.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          <T>No custom widgets yet. Ask a bot to create a custom widget to display it here.</T>
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {widgets.map((widget) => {
            const accentStyle = WIDGET_ACCENT_CLASSES[widget.accent];
            const isBusy = busyId === widget.id;
            return (
              <div
                key={widget.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`size-2.5 shrink-0 rounded-full ${accentStyle.dot}`} />
                      <span className="truncate text-sm font-medium text-foreground">
                        {widget.name}
                      </span>
                    </div>
                    <Badge size="sm" variant="outline">
                      {widget.body.layout}
                    </Badge>
                  </div>
                  <CustomWidgetBodyPreview
                    environmentId={environmentId}
                    widgetId={widget.id}
                    widgetName={widget.name}
                    body={widget.body}
                    accent={widget.accent}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                  <div className="flex items-center gap-2">
                    {widget.refresh?.source === "command" ? (
                      <>
                        <Switch
                          checked={widget.refresh.on}
                          disabled={!canManage || isBusy}
                          aria-label={gt`Auto-refresh ${{ widget: widget.name }}`}
                          onCheckedChange={(checked) =>
                            void handleToggleAutoRefresh(widget, checked)
                          }
                        />
                        <span>{formatRefreshInterval(widget.refresh.everyMinutes, gt)}</span>
                      </>
                    ) : (
                      <span>{new Date(widget.updatedAt).toLocaleDateString()}</span>
                    )}
                  </div>
                  {canManage ? (
                    <div className="flex items-center gap-1">
                      {widget.refresh ? (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={isBusy}
                          aria-label={gt`Refresh ${{ widget: widget.name }}`}
                          onClick={() => void handleRefresh(widget)}
                        >
                          <RefreshCwIcon className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label={gt`Remove ${{ widget: widget.name }}`}
                        onClick={() => void handleRemove(widget)}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
