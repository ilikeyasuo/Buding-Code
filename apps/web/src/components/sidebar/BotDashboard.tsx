import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  OpenBotDashboardAction,
  OpenBotDashboardCard,
  OpenBotDashboardPage,
  OpenBotDashboardPageAction,
  OpenBotDashboardPageSummary,
} from "@t3tools/contracts";
import {
  dashboardActions,
  dashboardPrompt,
  dashboardStatus,
} from "@t3tools/shared/openbotDashboard";
import { dashboardChart } from "@t3tools/shared/openbotDashboardChart";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  ExternalLinkIcon,
  FileTextIcon,
  GlobeIcon,
  LayoutGridIcon,
  LockIcon,
  MoreHorizontalIcon,
  PlusIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { create } from "zustand";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useTheme } from "../../hooks/useTheme";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export type BotDashboardTab = "cards" | "pages";

interface BotDashboardRequest {
  readonly open: boolean;
  readonly tab: BotDashboardTab;
  readonly session: number;
}

const useBotDashboardStore = create<BotDashboardRequest>(() => ({
  open: false,
  tab: "cards",
  session: 0,
}));

export function openBotDashboard(tab: BotDashboardTab = "cards") {
  useBotDashboardStore.setState((state) => ({
    open: true,
    tab,
    session: state.session + 1,
  }));
}

function closeBotDashboard() {
  useBotDashboardStore.setState((state) => ({ ...state, open: false }));
}

export function BotDashboardHost() {
  const { open, tab, session } = useBotDashboardStore();
  const environments = useOpenBotEnvironments();
  if (!open || environments.length === 0) return null;
  return (
    <BotDashboard
      key={session}
      environments={environments}
      initialTab={tab}
      close={closeBotDashboard}
    />
  );
}

export default function BotDashboard({
  environments,
  close,
  initialTab = "cards",
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
  initialTab?: BotDashboardTab;
}) {
  const gt = useGT();
  const [tab, setTab] = useState<BotDashboardTab>(initialTab);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pe-10">
            <DialogTitle>
              <T>Dashboard</T>
            </DialogTitle>
            <ToggleGroup
              aria-label={gt`Dashboard view`}
              value={[tab]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "cards" || value === "pages") setTab(value);
              }}
            >
              <Toggle value="cards">
                <LayoutGridIcon aria-hidden />
                <T>Cards</T>
              </Toggle>
              <Toggle value="pages">
                <FileTextIcon aria-hidden />
                <T>Pages</T>
              </Toggle>
            </ToggleGroup>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {tab === "cards"
              ? environments.map((environment) => (
                  <DashboardGrid
                    key={environment.environmentId}
                    environment={environment}
                    showLabel={environments.length > 1}
                    close={close}
                  />
                ))
              : environments.map((environment) => (
                  <DashboardPagesSection
                    key={environment.environmentId}
                    environment={environment}
                    showLabel={environments.length > 1}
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

function formatPageUpdatedAt(iso: string, locale: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return iso;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

function DashboardPagesSection({
  environment,
  showLabel,
}: {
  readonly environment: OpenBotEnvironment;
  readonly showLabel: boolean;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const titleId = useId();
  const bodyId = useId();
  const passwordId = useId();
  const snapshot = useAtomValue(
    serverEnvironment.openbotDashboardPages({ environmentId, input: {} }),
  );
  const canEdit = useAtomValue(
    serverEnvironment.openbotDashboardPagesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotDashboardPagesAction);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [loadedPage, setLoadedPage] = useState<OpenBotDashboardPage | null>(null);
  const [readingPageId, setReadingPageId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [protectionDraft, setProtectionDraft] = useState<{
    readonly pageId: string;
    readonly mode: "public" | "password";
    readonly password: string;
  } | null>(null);
  const readSeq = useRef(0);

  if (AsyncResult.isFailure(snapshot)) {
    return <p role="alert">{formatEnvironmentQueryError(snapshot.cause, m)}</p>;
  }
  if (!AsyncResult.isSuccess(snapshot)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading pages…</T>
      </p>
    );
  }

  const list = snapshot.value;
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const ownerOptions = [
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
    ...(bots.some((bot) => bot.id === "code") ? [] : [{ id: "code", name: gt`Code` }]),
  ];
  const effectiveAgentId = ownerOptions.some((owner) => owner.id === selectedAgentId)
    ? selectedAgentId
    : (ownerOptions[0]?.id ?? "code");
  const selectedSummary = list.pages.find((page) => page.id === selectedPageId) ?? null;
  const activePage =
    selectedSummary !== null && loadedPage?.id === selectedSummary.id ? loadedPage : null;
  const botNameOf = (agentId: string) =>
    ownerOptions.find((owner) => owner.id === agentId)?.name ?? agentId;

  const dispatch = async (actionKey: string, input: OpenBotDashboardPageAction) => {
    setBusyAction(actionKey);
    const result = await runAction({ environmentId, input });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update dashboard page`,
        description: formatEnvironmentQueryError(result.cause, m) ?? undefined,
      });
    }
    return result;
  };

  const readPage = async (pageId: string) => {
    setSelectedPageId(pageId);
    setReadingPageId(pageId);
    const seq = ++readSeq.current;
    const result = await runAction({ environmentId, input: { _tag: "read", pageId } });
    if (readSeq.current !== seq) return;
    setReadingPageId(null);
    if (result._tag === "Success" && result.value._tag === "page") {
      setLoadedPage(result.value.page);
    }
  };

  const handleCreate = async () => {
    const title = newTitle.trim();
    if (!title || !effectiveAgentId || busyAction !== null) return;
    const result = await dispatch("create", {
      _tag: "create",
      agentId: effectiveAgentId,
      title,
      markdown: newBody,
    });
    if (result._tag === "Success" && result.value._tag === "saved") {
      setNewTitle("");
      setNewBody("");
      setCreating(false);
      await readPage(result.value.pageId);
    }
  };

  const handleSetMain = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    await dispatch(`setMain:${page.id}`, { _tag: "setMain", pageId: page.id });
  };

  const handlePublish = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    const result = await dispatch(`publish:${page.id}`, {
      _tag: "publish",
      pageId: page.id,
      expectedUpdatedAt: page.updatedAt,
      expectedPublishedAt: page.publishedAt ?? null,
    });
    if (result._tag === "Success") {
      await readPage(page.id);
    }
  };

  const handleUnpublish = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    const result = await dispatch(`unpublish:${page.id}`, {
      _tag: "unpublish",
      pageId: page.id,
    });
    if (result._tag === "Success") {
      setProtectionDraft(null);
      await readPage(page.id);
    }
  };

  const handleSetProtection = async (
    page: OpenBotDashboardPageSummary,
    password: string | null,
  ) => {
    if (busyAction !== null) return;
    const result = await dispatch(`protection:${page.id}`, {
      _tag: "setProtection",
      pageId: page.id,
      password,
      expectedUpdatedAt: page.updatedAt,
      expectedPublishedAt: page.publishedAt ?? null,
    });
    if (result._tag === "Success") {
      setProtectionDraft(null);
      await readPage(page.id);
    }
  };

  const handleDelete = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    const confirmed = await requestConfirmDialog(gt`Delete page "${{ title: page.title }}"?`, {
      variant: "destructive",
    });
    if (!confirmed) return;
    const result = await dispatch(`delete:${page.id}`, {
      _tag: "delete",
      pageId: page.id,
    });
    if (result._tag === "Success") {
      if (selectedPageId === page.id) {
        setSelectedPageId(null);
        setLoadedPage(null);
        setProtectionDraft(null);
      }
    }
  };

  const currentProtectionMode: "public" | "password" =
    selectedSummary !== null && protectionDraft?.pageId === selectedSummary.id
      ? protectionDraft.mode
      : selectedSummary?.protected
        ? "password"
        : "public";
  const currentPasswordValue =
    selectedSummary !== null && protectionDraft?.pageId === selectedSummary.id
      ? protectionDraft.password
      : "";

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          {showLabel ? <h3 className="font-medium">{environment.label}</h3> : null}
          <p className="text-xs text-muted-foreground">
            <T>
              <Var>{list.pages.length}</Var> saved pages
            </T>
          </p>
        </div>
        {canEdit ? (
          <Button
            type="button"
            size="sm"
            variant={creating ? "outline" : "default"}
            onClick={() => setCreating((open) => !open)}
          >
            {creating ? <XIcon aria-hidden /> : <PlusIcon aria-hidden />}
            {creating ? <T>Cancel</T> : <T>New page</T>}
          </Button>
        ) : null}
      </div>

      {creating && canEdit ? (
        <form
          className="grid gap-3 rounded-xl border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={titleId}>
                <T>Page title</T>
              </Label>
              <Input
                id={titleId}
                value={newTitle}
                maxLength={80}
                placeholder={gt`Weekly operations summary`}
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">
                <T>Owner</T>
              </span>
              <Select
                value={effectiveAgentId}
                onValueChange={(value) => {
                  if (value) setSelectedAgentId(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Owner`}>
                  <SelectValue>{(value: string) => botNameOf(value)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  {ownerOptions.map((owner) => (
                    <SelectItem key={owner.id} value={owner.id}>
                      {owner.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={bodyId}>
              <T>Markdown or blocks body</T>
            </Label>
            <Textarea
              id={bodyId}
              rows={6}
              value={newBody}
              placeholder={gt`# Overview\n\nWrite markdown or dashboard blocks…`}
              onChange={(event) => setNewBody(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyAction !== null}
              onClick={() => setCreating(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={
                busyAction !== null || newTitle.trim().length === 0 || effectiveAgentId.length === 0
              }
            >
              <T>Create page</T>
            </Button>
          </div>
        </form>
      ) : null}

      {list.pages.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          <T>No dashboard pages saved yet. Create one here or ask an agent to build a page.</T>
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <div className="space-y-2">
            {list.pages.map((page) => {
              const isSelected = selectedSummary?.id === page.id;
              const isMain = list.mainPageId === page.id;
              return (
                <button
                  key={page.id}
                  type="button"
                  onClick={() => void readPage(page.id)}
                  className={
                    isSelected
                      ? "flex w-full flex-col gap-1.5 rounded-xl border border-ring bg-accent/50 p-3 text-start transition-colors"
                      : "flex w-full flex-col gap-1.5 rounded-xl border bg-card p-3 text-start transition-colors hover:bg-accent/30"
                  }
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {page.title}
                    </span>
                    {isMain ? (
                      <Badge variant="info" size="sm">
                        <StarIcon aria-hidden />
                        <T>Main</T>
                      </Badge>
                    ) : null}
                    {page.publicUrl ? (
                      <Badge variant="success" size="sm">
                        <GlobeIcon aria-hidden />
                        <T>Published</T>
                      </Badge>
                    ) : null}
                    {page.protected ? (
                      <Badge variant="secondary" size="sm">
                        <LockIcon aria-hidden />
                        <T>Password</T>
                      </Badge>
                    ) : page.publicUrl ? (
                      <Badge variant="outline" size="sm">
                        <T>Public</T>
                      </Badge>
                    ) : null}
                    {page.publicOutdated ? (
                      <Badge variant="warning" size="sm">
                        <T>Outdated</T>
                      </Badge>
                    ) : null}
                  </div>
                  {page.publicUrl ? (
                    <span className="truncate text-xs text-muted-foreground">{page.publicUrl}</span>
                  ) : null}
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="truncate">{botNameOf(page.agentId)}</span>
                    <span className="shrink-0">{formatPageUpdatedAt(page.updatedAt, locale)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 rounded-xl border bg-card p-4">
            {selectedSummary === null ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                <T>Select a dashboard page to preview and manage it.</T>
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h4 className="truncate text-base font-semibold">{selectedSummary.title}</h4>
                      {list.mainPageId === selectedSummary.id ? (
                        <Badge variant="info" size="sm">
                          <StarIcon aria-hidden />
                          <T>Main</T>
                        </Badge>
                      ) : null}
                      {selectedSummary.protected ? (
                        <Badge variant="secondary" size="sm">
                          <LockIcon aria-hidden />
                          <T>Password</T>
                        </Badge>
                      ) : selectedSummary.publicUrl ? (
                        <Badge variant="outline" size="sm">
                          <GlobeIcon aria-hidden />
                          <T>Public</T>
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{botNameOf(selectedSummary.agentId)}</span>
                      <span aria-hidden>·</span>
                      <span>{formatPageUpdatedAt(selectedSummary.updatedAt, locale)}</span>
                    </div>
                    {selectedSummary.publicUrl ? (
                      <a
                        href={selectedSummary.publicUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-full items-center gap-1 truncate text-xs text-foreground underline underline-offset-2"
                      >
                        <span className="truncate">{selectedSummary.publicUrl}</span>
                        <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
                      </a>
                    ) : null}
                  </div>

                  {canEdit ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyAction !== null || list.mainPageId === selectedSummary.id}
                        onClick={() => void handleSetMain(selectedSummary)}
                      >
                        <StarIcon aria-hidden />
                        <T>Set as main</T>
                      </Button>
                      {selectedSummary.publicUrl ? (
                        <>
                          {selectedSummary.publicOutdated ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busyAction !== null || list.canPublish !== true}
                              onClick={() => void handlePublish(selectedSummary)}
                            >
                              <UploadIcon aria-hidden />
                              <T>Republish</T>
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busyAction !== null}
                            onClick={() => void handleUnpublish(selectedSummary)}
                          >
                            <T>Unpublish</T>
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busyAction !== null || list.canPublish !== true}
                          onClick={() => void handlePublish(selectedSummary)}
                        >
                          <UploadIcon aria-hidden />
                          <T>Publish</T>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive-outline"
                        disabled={busyAction !== null}
                        onClick={() => void handleDelete(selectedSummary)}
                      >
                        <Trash2Icon aria-hidden />
                        <T>Delete</T>
                      </Button>
                    </div>
                  ) : null}
                </div>

                {canEdit && (selectedSummary.publicUrl || list.canPublish === true) ? (
                  <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border bg-muted/30 p-3">
                    <div className="space-y-1">
                      <span className="text-xs font-medium">
                        <T>Access protection</T>
                      </span>
                      <ToggleGroup
                        aria-label={gt`Page access protection`}
                        size="sm"
                        value={[currentProtectionMode]}
                        onValueChange={(next) => {
                          const mode = next[0];
                          if (mode !== "public" && mode !== "password") return;
                          if (mode === "public") {
                            setProtectionDraft({
                              pageId: selectedSummary.id,
                              mode: "public",
                              password: "",
                            });
                            if (selectedSummary.protected) {
                              void handleSetProtection(selectedSummary, null);
                            }
                          } else {
                            setProtectionDraft({
                              pageId: selectedSummary.id,
                              mode: "password",
                              password: "",
                            });
                          }
                        }}
                      >
                        <Toggle value="public">
                          <GlobeIcon aria-hidden />
                          <T>Public</T>
                        </Toggle>
                        <Toggle value="password">
                          <LockIcon aria-hidden />
                          <T>Password</T>
                        </Toggle>
                      </ToggleGroup>
                    </div>
                    {currentProtectionMode === "password" ? (
                      <form
                        className="flex min-w-0 flex-1 flex-wrap items-end justify-end gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const trimmed = currentPasswordValue.trim();
                          if (trimmed.length > 0) {
                            void handleSetProtection(selectedSummary, trimmed);
                          }
                        }}
                      >
                        <div className="grid min-w-44 flex-1 gap-1">
                          <Label htmlFor={passwordId}>
                            <T>Page password</T>
                          </Label>
                          <Input
                            id={passwordId}
                            type="password"
                            size="sm"
                            value={currentPasswordValue}
                            placeholder={gt`Enter a password`}
                            onChange={(event) =>
                              setProtectionDraft({
                                pageId: selectedSummary.id,
                                mode: "password",
                                password: event.target.value,
                              })
                            }
                          />
                        </div>
                        <Button
                          type="submit"
                          size="sm"
                          disabled={busyAction !== null || currentPasswordValue.trim().length === 0}
                        >
                          <T>Save password</T>
                        </Button>
                      </form>
                    ) : null}
                  </div>
                ) : null}

                {readingPageId === selectedSummary.id ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    <T>Loading page content…</T>
                  </p>
                ) : activePage === null ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    <T>Could not load this page's content.</T>
                  </p>
                ) : activePage.html !== undefined ? (
                  <iframe
                    className="min-h-80 w-full rounded-lg border bg-background"
                    title={activePage.title}
                    sandbox=""
                    srcDoc={activePage.html}
                  />
                ) : (
                  <div className="max-h-96 overflow-auto rounded-lg border bg-background p-4 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                    {activePage.markdown && activePage.markdown.length > 0 ? (
                      activePage.markdown
                    ) : (
                      <span className="text-muted-foreground">
                        <T>This page has no content yet.</T>
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
