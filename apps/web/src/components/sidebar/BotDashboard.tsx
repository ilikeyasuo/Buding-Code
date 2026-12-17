import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { OpenBotDashboardCard, OpenBotDashboardAction } from "@t3tools/contracts";
import {
  dashboardActions,
  dashboardStatus,
  dashboardPrompt,
} from "@t3tools/shared/openbotDashboard";
import { dashboardChart } from "@t3tools/shared/openbotDashboardChart";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, useLocale } from "gt-react";
import { MoreHorizontalIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useTheme } from "../../hooks/useTheme";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export default function BotDashboard({
  environments,
  close,
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>
            <T>Dashboard</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {environments.map((environment) => (
              <DashboardGrid
                key={environment.environmentId}
                environment={environment}
                showLabel={environments.length > 1}
                close={close}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function DashboardGrid({
  environment,
  showLabel,
  close,
}: {
  environment: OpenBotEnvironment;
  showLabel: boolean;
  close: () => void;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { resolvedTheme } = useTheme();
  const create = useNewThreadHandler();
  const snapshot = useAtomValue(serverEnvironment.openbotDashboard({ environmentId, input: {} }));
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotDashboard.permissionAtom(environmentId),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotDashboard);
  const [dragging, setDragging] = useState<string | null>(null);
  if (AsyncResult.isFailure(snapshot))
    return <p role="alert">{formatEnvironmentQueryError(snapshot.cause, m)}</p>;
  if (!AsyncResult.isSuccess(snapshot)) return <T>Loading…</T>;
  const cards = snapshot.value.cards;
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots;
  const act = async (input: OpenBotDashboardAction) => {
    if (
      input.type == "remove" &&
      !(await requestConfirmDialog(gt`Remove card?`, { variant: "destructive" }))
    )
      return;
    await change({ environmentId, input });
  };
  return (
    <section className="@container">
      {showLabel ? <h3 className="mb-2 font-medium">{environment.label}</h3> : null}
      {!cards.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          <T>Ask a bot to add a number, note or chart to your dashboard.</T>
        </p>
      ) : null}
      <div className="grid auto-rows-[9rem] grid-cols-1 gap-3 @md:grid-cols-2 @3xl:grid-cols-4">
        {cards.map((card) => {
          const bot = bots?.find((bot) => bot.id == card.agentId);
          const ask = async () => {
            if (!bot) return;
            const draft = await create(scopeProjectRef(environmentId, bot.projectId), {
              prompt: dashboardPrompt(card, m),
            });
            if (draft) close();
          };
          return (
            <article
              key={card.id}
              className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 @md:col-span-(--medium) @3xl:col-span-(--wide)"
              style={
                {
                  gridRow: "span " + card.rows,
                  "--medium": Math.min(2, card.cols),
                  "--wide": card.cols,
                } as React.CSSProperties
              }
              onDragOver={(event) => {
                if (dragging && dragging != card.id) event.preventDefault();
              }}
              onDrop={(event) => {
                if (!dragging || dragging == card.id) return;
                event.preventDefault();
                void act({ type: "move", cardId: dragging, beforeCardId: card.id });
                setDragging(null);
              }}
            >
              <header
                className="flex items-center gap-2"
                draggable={canEdit}
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", card.id);
                  setDragging(card.id);
                }}
                onDragEnd={() => setDragging(null)}
              >
                <h4 className="min-w-0 flex-1 truncate text-sm font-medium">
                  {card.request ? (
                    <Tooltip>
                      <TooltipTrigger render={<span />}>{card.title}</TooltipTrigger>
                      <TooltipPopup>{card.request}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    card.title
                  )}
                </h4>
                {canEdit ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button variant="ghost" size="icon-xs" aria-label={card.title}>
                          <MoreHorizontalIcon aria-hidden />
                        </Button>
                      }
                    />
                    <MenuPopup align="end">
                      {bot ? (
                        <MenuItem onClick={() => void ask()}>
                          <T>Ask bot to update</T>
                        </MenuItem>
                      ) : null}
                      {dashboardActions(cards, card, m).map(({ label, input }) => (
                        <MenuItem key={label} onClick={() => void act(input)}>
                          {label}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </header>
              <DashboardBody card={card} locale={locale} dark={resolvedTheme == "dark"} />
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">{bot?.name}</span>
                <span className={card.refresh?.failure ? "text-destructive" : undefined}>
                  {dashboardStatus(card, m, locale)}
                </span>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function DashboardBody({
  card,
  locale,
  dark,
}: {
  card: OpenBotDashboardCard;
  locale: string;
  dark: boolean;
}) {
  const { body } = card;
  if (body.kind == "chart")
    return (
      <iframe
        loading="lazy"
        className="min-h-0 w-full flex-1 border-0"
        title={card.title}
        sandbox="allow-scripts"
        srcDoc={dashboardChart(body.source, card.title, card.rows * 156 - 96, locale, dark)}
      />
    );
  if (body.kind == "text")
    return (
      <p className="min-h-0 flex-1 overflow-auto text-sm wrap-anywhere whitespace-pre-wrap">
        {body.text}
      </p>
    );
  if (body.kind == "numbers")
    return (
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 overflow-auto">
        {body.items.map((item) => (
          <div key={`${item.label}:${item.value}`} className="min-w-0">
            <div className="text-xl font-semibold tracking-tight wrap-anywhere tabular-nums">
              {item.value}
            </div>
            <div className="text-xs text-muted-foreground wrap-anywhere">{item.label}</div>
          </div>
        ))}
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="text-2xl font-semibold tracking-tight wrap-anywhere tabular-nums">
        {body.value}
      </div>
      {body.change ? (
        <div
          className={
            body.change.tone == "good"
              ? "text-xs font-medium text-success-foreground"
              : body.change.tone == "bad"
                ? "text-xs font-medium text-destructive"
                : "text-xs text-muted-foreground"
          }
        >
          {body.change.text}
        </div>
      ) : null}
      <div className="text-xs text-muted-foreground">{body.caption}</div>
    </div>
  );
}
