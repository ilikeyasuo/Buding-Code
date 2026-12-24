import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBotDisplay } from "@t3tools/contracts/ipc";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  GripHorizontalIcon,
  InboxIcon,
  MessageSquareIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PanelsTopLeftIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  ScanIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { useViewportSize } from "../../../hooks/useViewportSize";
import { useOwnerWindow } from "../../../lib/ownerWindow";
import { cn } from "../../../lib/utils";
import { ChannelAvatar, MemberAvatar } from "../../channels/ChannelAvatar";
import { useOpenBotMessage } from "../../chat/citationProcedure";
import { environmentThreadDetails } from "../../../state/threads";
import { popOutThread } from "../../../threadPopoutActions";
import { revealThreadPopout } from "../../../threadPopoutStore";
import { useBotsSidebarStore } from "../../sidebar/botsSidebarStore";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { BotPanelWindow } from "./BotPanelWindow";
import type { BotActivity, DockSeat, PanelEnvironment } from "./activity";
import { dockDisplays, dockOffset, type DockPreference, useDockSeats } from "./preferences";
import { openScreenAsk } from "./screenAskStore";

const DockChat = lazy(() => import("./DockChat"));

const FLOATING_SHELF_SHOWN = 3;
const FLOATING_SHELF_LIFE_MS = 8_000;

function FloatingResultsShelf({
  environment,
  conversations,
  hovered,
  hidden,
  open,
}: {
  readonly environment: PanelEnvironment;
  readonly conversations: readonly {
    seat: Extract<DockSeat, { kind: "bot" }>;
    thread: BotActivity["thread"];
  }[];
  readonly hovered: boolean;
  readonly hidden: boolean;
  readonly open: (seat: DockSeat, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const [expanded, setExpanded] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<readonly string[]>([]);
  const [expiredIds, setExpiredIds] = useState<readonly string[]>([]);

  const items = conversations.map(({ seat, thread }) => {
    const id = `${seat.key}:${thread.id}:${thread.updatedAt}`;
    return { id, seat, thread };
  });
  const dismissedSet = new Set(dismissedIds);
  const expiredSet = new Set(expiredIds);
  const live = items.filter((item) => !dismissedSet.has(item.id) && !expiredSet.has(item.id));
  const liveIdsKey = live.map((item) => item.id).join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-fade floating result chips after 8 seconds unless the user is hovering the dock or shelf.
  useEffect(() => {
    if (hidden || hovered || liveIdsKey.length === 0) return;
    const ids = liveIdsKey.split("\n");
    const timer = ownerWindow.setTimeout(() => {
      setExpiredIds((prev) => [...new Set([...prev, ...ids])]);
    }, FLOATING_SHELF_LIFE_MS);
    return () => ownerWindow.clearTimeout(timer);
  }, [hidden, hovered, liveIdsKey, ownerWindow]);

  if (hidden || live.length === 0) return null;

  const shownItems =
    expanded && live.length > FLOATING_SHELF_SHOWN ? live : live.slice(0, FLOATING_SHELF_SHOWN);
  const foldedCount = live.length - shownItems.length;

  return (
    <ul
      data-dock-region
      aria-label={gt`Recent replies`}
      className="pointer-events-auto flex max-w-48 flex-col gap-1"
    >
      {foldedCount > 0 ? (
        <li>
          <Button type="button" size="xs" variant="outline" onClick={() => setExpanded(true)}>
            <T>
              +<Var>{foldedCount}</Var> more
            </T>
          </Button>
        </li>
      ) : null}
      {shownItems.map(({ id, seat, thread }) => (
        <li
          key={id}
          className="flex items-center gap-1 rounded-xl border bg-background/95 p-1 shadow-sm"
        >
          <button
            type="button"
            onClick={() => open(seat, thread.id)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 py-0.5 text-start text-xs hover:bg-muted"
          >
            <SeatAvatar seat={seat} environment={environment} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{seat.name}</span>
              <span className="block truncate text-2xs text-muted-foreground">
                {thread.title || gt`New reply`}
              </span>
            </span>
          </button>
          <Button
            type="button"
            size="icon-micro"
            variant="ghost"
            aria-label={gt`Dismiss reply`}
            onClick={() => setDismissedIds((prev) => [...prev, id])}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        </li>
      ))}
    </ul>
  );
}

type View = { readonly displayId: number | null } & (
  | { readonly kind: "manage" | "results" }
  | { readonly kind: "chat"; readonly key: string; readonly threadId: ThreadId | null }
);

function SeatAvatar({
  seat,
  environment,
}: {
  readonly seat: DockSeat;
  readonly environment: PanelEnvironment;
}) {
  if (seat.kind == "channel")
    return (
      <ChannelAvatar
        environmentId={seat.environmentId}
        channel={seat.channel}
        bots={environment.bots}
        className="size-8"
      />
    );
  const { bot } = seat;
  return (
    <MemberAvatar
      id={bot.id}
      name={bot.name}
      environmentId={seat.environmentId}
      avatarHue={bot.avatarHue}
      avatarSeed={bot.avatarSeed}
      avatarUrl={bot.avatarUrl}
      className="size-8"
    />
  );
}

function needsAttention(seat: DockSeat) {
  return seat.activities.find(
    ({ mode }) =>
      mode == "approval" || mode == "question" || mode == "takeover" || mode == "limited",
  );
}

function statusColor(seat: DockSeat) {
  if (needsAttention(seat)) return "bg-warning";
  if (seat.activities.some(({ mode }) => mode == "failed")) return "bg-destructive";
  if (
    (seat.kind == "channel" && seat.channel.activeTasks > 0) ||
    seat.activities.some(({ mode }) => mode == "working")
  )
    return "bg-success";
  if (seat.unread) return "bg-primary";
  return "bg-muted-foreground/50";
}

function Results({
  environment,
  conversations,
  open,
}: {
  readonly environment: PanelEnvironment;
  readonly conversations: readonly {
    seat: Extract<DockSeat, { kind: "bot" }>;
    thread: BotActivity["thread"];
  }[];
  readonly open: (seat: DockSeat, threadId: ThreadId) => void;
}) {
  const jump = useOpenBotMessage();
  // Keep full message and file data out of the idle rail. Only an open inbox reads unread conversations.
  const { rows, loading } = useAtomValue(
    Atom.make((get) => {
      let loading = false;
      const rows = conversations
        .flatMap(({ seat, thread }) => {
          const detail = get(
            environmentThreadDetails.quietThreadAtom({
              environmentId: seat.environmentId,
              threadId: thread.id,
            }),
          );
          if (!detail) {
            loading = true;
            return [];
          }
          const messages = detail.projection.messages.slice(-60);
          const marker = seat.markers.find((entry) => entry.threadId == thread.id);
          const first = marker
            ? messages.findIndex((message) => message.id == marker.messageId)
            : -1;
          const visited = thread.source.lastVisitedAt;
          return messages.flatMap((message, index) => {
            if (message.role != "assistant" || message.streaming) return [];
            const at = DateTime.toEpochMillis(message.createdAt);
            if (
              marker
                ? index < first
                : visited &&
                  DateTime.toEpochMillis(message.updatedAt) <= DateTime.toEpochMillis(visited)
            )
              return [];
            const file = message.attachments[0];
            const label = file
              ? file.name
              : message.text
                  .trim()
                  .split("\n", 1)[0]
                  ?.replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "");
            return label
              ? [
                  {
                    seat,
                    threadId: thread.id,
                    messageId: message.id,
                    at,
                    label: label.slice(0, 120),
                  },
                ]
              : [];
          });
        })
        .sort((a, b) => b.at - a.at)
        .slice(0, 24);
      return { rows, loading };
    }),
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-1">
      {rows.length == 0 && (
        <p className="p-3 text-xs text-muted-foreground">
          {loading ? <T>Loading chat…</T> : <T>No unread replies</T>}
        </p>
      )}
      {rows.map(({ seat, threadId, messageId, label }) => (
        <button
          key={messageId}
          type="button"
          onClick={() => {
            jump({ environmentId: seat.environmentId, threadId, messageId });
            open(seat, threadId);
          }}
          className="flex w-full items-center gap-2 rounded-lg p-2 text-start text-xs hover:bg-muted"
        >
          <SeatAvatar seat={seat} environment={environment} />
          <span className="min-w-0">
            <span className="block truncate font-medium">{seat.name}</span>
            <span className="line-clamp-2 break-words text-muted-foreground">{label}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

type DockProps = {
  readonly environments: readonly PanelEnvironment[];
  readonly displays: readonly DesktopBotDisplay[];
  readonly preference: DockPreference;
  readonly update: (patch: Partial<DockPreference>) => void;
};

function DockSurface({
  environments,
  displays,
  preference,
  update,
  environment,
  select,
  display,
  view,
  show,
  pinnedOpen,
  onTogglePin,
  saved,
  save,
}: DockProps & {
  readonly environment: PanelEnvironment;
  readonly select: (environmentId: EnvironmentId) => void;
  readonly display: DesktopBotDisplay | null;
  readonly view: View | null;
  readonly show: (view: View | null) => void;
  readonly pinnedOpen: boolean;
  readonly onTogglePin: () => void;
  readonly saved: readonly string[];
  readonly save: (keys: readonly string[]) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const startDraft = useNewThreadHandler();
  const ownerWindow = useOwnerWindow();
  const displayId = display ? display.id : null;
  const viewport = useViewportSize();
  const [hovered, setHovered] = useState(false);
  const [hint, setHint] = useState<{ label: string; top: number } | null>(null);
  const [seatMenu, setSeatMenu] = useState<{
    readonly seatKey: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [drag, setDrag] = useState<{
    startY: number;
    offset: number;
    travel: number;
    next: number;
  } | null>(null);
  const dragging = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const rail = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const seats = environment.seats;
  const pinned = saved.flatMap((key) => seats.filter((seat) => seat.key == key));
  const chat = view?.kind == "chat" ? seats.find((seat) => seat.key == view.key) : undefined;
  const shown = [
    ...pinned,
    ...seats.filter(
      (seat) =>
        !saved.includes(seat.key) &&
        (seat == chat || (preference.activeSeats && (seat.unread || needsAttention(seat)))),
    ),
  ].slice(0, 24);
  const results = shown
    .flatMap((seat) => {
      if (seat.kind != "bot" || seat.activities.some((item) => item.mode == "working")) return [];
      return seat.unreadThreads.map((thread) => ({ seat, thread }));
    })
    .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))
    .slice(0, 24);
  const close = () => {
    if (view) show(null);
  };
  const hide = () => update({ enabled: false });
  const offset = display ? dockOffset(displays, display, preference.offsets) : 0.5;
  const zoom = preference.size / 100;
  const height = display
    ? Math.floor(Math.min(display.workArea.height, 1200) / zoom)
    : Math.floor((viewport.height - 32) / zoom);
  const width = Math.floor((display ? display.workArea.width : viewport.width - 32) / zoom) - 60;
  const collapsed = preference.autoHide && !hovered && !drag && !view && !seatMenu;
  const showHint = (node: HTMLElement, label: string) => {
    const item = node.getBoundingClientRect();
    const bounds = rail.current?.getBoundingClientRect();
    if (bounds)
      setHint({
        label,
        top: Math.round((item.top + (item.height - bounds.height) / 2 - bounds.top) / zoom),
      });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- In-window mode shares the app's focus, so outside clicks replace native window blur.
  useEffect(() => {
    if (display || !view || pinnedOpen) return;
    const outside = (event: PointerEvent) => {
      if (
        surface.current &&
        event.target instanceof Node &&
        !surface.current.contains(event.target) &&
        !event
          .composedPath()
          .some(
            (node) =>
              node instanceof Element &&
              node.closest(
                "[role=dialog],[role=listbox],[role=menu],[role=toolbar],[data-composer-floating-layer]",
              ),
          )
      )
        show(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [display, view, pinnedOpen, show]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The pointer may leave when a display is disconnected.
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the matching bot seat in Agent Dock when main routes a Screen Ask reply to the Dock.
  useEffect(() => {
    const onRoute = (event: Event) => {
      const detail = (event as CustomEvent<{ serverId?: string; agentId?: string }>).detail;
      if (!detail?.agentId) return;
      const targetSeat = seats.find(
        (seat): seat is Extract<DockSeat, { kind: "bot" }> =>
          seat.kind === "bot" &&
          seat.bot.id === detail.agentId &&
          (!detail.serverId || seat.environmentId === detail.serverId),
      );
      if (!targetSeat) return;
      useBotsSidebarStore.getState().clearUnread(targetSeat.key);
      const preferred =
        needsAttention(targetSeat) ?? targetSeat.activities.find((item) => item.mode == "message");
      const targetThread = preferred?.thread.id ?? targetSeat.threads[0]?.id ?? null;
      show({ displayId, kind: "chat", key: targetSeat.key, threadId: targetThread });
    };
    window.addEventListener("bud:openbot-route-screen-ask-dock", onRoute);
    return () => window.removeEventListener("bud:openbot-route-screen-ask-dock", onRoute);
  }, [displayId, seats, show]);
  const toggle = (key: string) =>
    save(saved.includes(key) ? saved.filter((id) => id != key) : [...saved, key]);
  const open = (seat: DockSeat, threadId?: ThreadId) => {
    if (!threadId && chat == seat) return close();
    useBotsSidebarStore.getState().clearUnread(seat.key);
    const preferred =
      needsAttention(seat) ?? seat.activities.find((item) => item.mode == "message");
    const target =
      seat.kind == "bot" ? (threadId ?? preferred?.thread.id ?? seat.threads[0]?.id ?? null) : null;
    show({ displayId, kind: "chat", key: seat.key, threadId: target });
  };
  const openInMain = (seat: DockSeat) => {
    close();
    useBotsSidebarStore.getState().clearUnread(seat.key);
    if (seat.kind == "channel") {
      void window.desktopBridge?.revealWindow();
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: seat.environmentId, channelId: seat.channel.id },
      });
      return;
    }
    const preferred =
      needsAttention(seat) ?? seat.activities.find((item) => item.mode == "message");
    const targetThreadId = preferred?.thread.id ?? seat.threads[0]?.id ?? null;
    if (
      targetThreadId &&
      revealThreadPopout({ environmentId: seat.environmentId, threadId: targetThreadId })
    ) {
      return;
    }
    void window.desktopBridge?.revealWindow();
    if (targetThreadId) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: seat.environmentId, threadId: targetThreadId },
      });
    } else {
      void startDraft(scopeProjectRef(seat.environmentId, seat.bot.projectId));
    }
  };
  const contextSeat = seatMenu
    ? (seats.find((entry) => entry.key === seatMenu.seatKey) ?? null)
    : null;
  const contextSeatThreadId =
    contextSeat?.kind === "bot"
      ? ((
          needsAttention(contextSeat) ??
          contextSeat.activities.find((item) => item.mode == "message")
        )?.thread.id ??
        contextSeat.threads[0]?.id ??
        null)
      : null;
  const toggleEdgeStrip = () => {
    const nextEdgeStrip = !preference.edgeStrip;
    update({
      edgeStrip: nextEdgeStrip,
      autoHide: nextEdgeStrip ? true : preference.autoHide,
    });
  };
  const toggleFloatingShelf = () => {
    update({ results: !preference.results });
  };
  const summary = gt`Agent Dock`;
  const manage = gt`Manage shortcuts`;
  const resultsTitle = gt`Unread replies`;
  const screenAskTitle = gt`Screen Ask`;
  const edgeStripTitle = preference.edgeStrip ? gt`Disable edge strip` : gt`Collapse to edge strip`;
  const dock = (
    <div
      ref={surface}
      className={cn(
        "pointer-events-none flex w-max items-center gap-1 text-foreground",
        preference.edge == "left" && "flex-row-reverse",
        !display && "fixed top-1/2 z-40 -translate-y-1/2",
        !display && (preference.edge == "left" ? "left-0" : "right-0"),
      )}
      style={{ zoom }}
      onMouseEnter={() => {
        window.clearTimeout(timer.current);
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHint(null);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setHovered(false), 900);
      }}
      onKeyDown={(event) => {
        if (event.key == "Escape") close();
      }}
    >
      {view && (
        <section
          data-dock-region
          className="pointer-events-auto flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-background shadow-lg"
          style={{
            width: Math.min(view.kind == "chat" ? 450 : 300, width),
            height: Math.min(view.kind == "chat" ? 640 : 400, height),
          }}
        >
          {view.kind == "chat" && chat ? (
            <Suspense
              fallback={
                <p className="p-3 text-xs" role="status">
                  <T>Loading chat…</T>
                </p>
              }
            >
              <DockChat
                key={JSON.stringify([chat.key, view.threadId])}
                seat={chat}
                initialThread={view.threadId}
                pinned={pinnedOpen}
                onTogglePin={onTogglePin}
                close={close}
              />
            </Suspense>
          ) : (
            <>
              <header className="flex items-center gap-1 border-b p-2">
                <h3 className="flex-1 pl-1 text-sm font-medium">
                  {view.kind == "results" ? resultsTitle : manage}
                </h3>
                <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={close}>
                  <XIcon aria-hidden />
                </Button>
              </header>
              {view.kind == "results" ? (
                <Results environment={environment} conversations={results} open={open} />
              ) : (
                <>
                  {environments.length > 1 && (
                    <div className="p-2">
                      <Select
                        value={environment.environmentId}
                        onValueChange={(id) => {
                          if (id) select(id);
                        }}
                      >
                        <SelectTrigger size="xs" aria-label={gt`Environment`}>
                          <SelectValue>{environment.label}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {environments.map(({ environmentId, label }) => (
                            <SelectItem key={environmentId} value={environmentId}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  )}
                  <div className="min-h-0 flex-1 overflow-y-auto p-1">
                    {seats.length == 0 && (
                      <p className="p-3 text-xs text-muted-foreground">
                        <T>Add a bot or channel to get started.</T>
                      </p>
                    )}
                    {seats.map((seat) => (
                      <button
                        key={seat.key}
                        type="button"
                        onClick={() => toggle(seat.key)}
                        aria-pressed={saved.includes(seat.key)}
                        disabled={!saved.includes(seat.key) && saved.length >= 24}
                        className="flex w-full items-center gap-2 rounded-lg p-1.5 text-start text-sm hover:bg-muted disabled:opacity-50"
                      >
                        <SeatAvatar seat={seat} environment={environment} />
                        <span className="min-w-0 flex-1 truncate">
                          {seat.kind == "channel" && "#"}
                          {seat.name}
                        </span>
                        {saved.includes(seat.key) && <CheckIcon className="size-4" aria-hidden />}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <footer className="flex flex-wrap items-center justify-between gap-1 border-t p-2">
                <Button
                  size="xs"
                  variant={preference.edgeStrip ? "secondary" : "ghost"}
                  aria-pressed={preference.edgeStrip}
                  onClick={toggleEdgeStrip}
                >
                  {preference.edgeStrip ? (
                    <PanelRightOpenIcon aria-hidden />
                  ) : (
                    <PanelRightCloseIcon aria-hidden />
                  )}
                  <T>Edge strip</T>
                </Button>
                <Button
                  size="xs"
                  variant={preference.results ? "secondary" : "ghost"}
                  aria-pressed={preference.results}
                  onClick={toggleFloatingShelf}
                >
                  <InboxIcon aria-hidden />
                  <T>Shelf</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    close();
                    void window.desktopBridge?.revealWindow();
                    void navigate({ to: "/settings/appearance", hash: "agent-dock" });
                  }}
                >
                  <SettingsIcon aria-hidden />
                  <T>Settings</T>
                </Button>
                <Button size="xs" variant="ghost" onClick={hide}>
                  <EyeOffIcon aria-hidden />
                  <T>Hide Dock</T>
                </Button>
              </footer>
            </>
          )}
        </section>
      )}
      {/* Keep a fixed transparent gutter while expanded so hovering never resizes the native window. */}
      {!view && !collapsed && (
        <div
          className={cn(
            "pointer-events-none flex w-48 shrink-0 flex-col justify-center gap-1.5",
            preference.edge == "left" ? "items-start" : "items-end",
          )}
        >
          {!drag && hint ? (
            <span
              role="tooltip"
              className="pointer-events-none max-w-48 truncate rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-sm"
              style={{ transform: `translateY(${hint.top}px)` }}
            >
              {hint.label}
            </span>
          ) : preference.results ? (
            <FloatingResultsShelf
              environment={environment}
              conversations={results}
              hovered={hovered}
              hidden={Boolean(drag)}
              open={(seat, threadId) => open(seat, threadId)}
            />
          ) : null}
        </div>
      )}
      {collapsed ? (
        <button
          data-dock-region
          aria-label={summary}
          type="button"
          onClick={() => setHovered(true)}
          className={cn(
            "pointer-events-auto flex min-h-20 flex-col items-center justify-center gap-1 overflow-hidden py-2",
            preference.edgeStrip ? "w-3 rounded-full border bg-background" : "w-1",
          )}
          style={{ height: Math.min(height, Math.max(80, shown.length * 44)) }}
        >
          {preference.edgeStrip &&
            shown.map((seat) => (
              <span
                key={seat.key}
                className={cn("size-1.5 shrink-0 rounded-full", statusColor(seat))}
              />
            ))}
        </button>
      ) : (
        <div
          data-dock-region
          ref={rail}
          role="toolbar"
          aria-label={summary}
          aria-orientation="vertical"
          onPointerLeave={() => setHint(null)}
          className="pointer-events-auto flex w-13 flex-col items-center gap-1 overflow-hidden rounded-2xl border bg-background p-1 shadow-sm"
          style={{ maxHeight: height }}
        >
          {display && (
            <div
              className="grid w-full shrink-0 cursor-ns-resize touch-none place-items-center text-muted-foreground"
              onPointerEnter={(event) => showHint(event.currentTarget, gt`Drag to move Dock`)}
              onPointerLeave={() => setHint(null)}
              onPointerDown={(event) => {
                const rect = rail.current?.getBoundingClientRect();
                if (!rect) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({
                  startY: event.screenY,
                  offset,
                  travel: Math.max(1, display.workArea.height - rect.height),
                  next: offset,
                });
              }}
              onPointerMove={(event) => {
                if (!drag) return;
                const next = Math.max(
                  0,
                  Math.min(1, drag.offset + (event.screenY - drag.startY) / drag.travel),
                );
                setDrag({ ...drag, next });
              }}
              onLostPointerCapture={() => {
                if (drag)
                  update({
                    offsets: [
                      ...preference.offsets
                        .filter((item) => item.displayId != display.id)
                        .slice(-15),
                      { displayId: display.id, bounds: display.bounds, offset: drag.next },
                    ],
                  });
                setDrag(null);
              }}
            >
              <GripHorizontalIcon className="size-4" aria-hidden />
            </div>
          )}
          {preference.results && (
            <Button
              size="icon-sm"
              variant={view?.kind == "results" ? "secondary" : "ghost"}
              onPointerEnter={(event) => showHint(event.currentTarget, resultsTitle)}
              onPointerLeave={() => setHint(null)}
              aria-label={resultsTitle}
              onClick={() =>
                view?.kind == "results" ? close() : show({ displayId, kind: "results" })
              }
            >
              <InboxIcon aria-hidden />
              {results.length > 0 && <span className="text-xs">{results.length}</span>}
            </Button>
          )}
          <div className="flex min-h-0 w-full flex-col gap-0.5 overflow-y-auto">
            {shown.map((seat) => (
              <button
                key={seat.key}
                type="button"
                onPointerEnter={(event) => showHint(event.currentTarget, seat.name)}
                onPointerLeave={() => setHint(null)}
                aria-label={seat.name}
                className={cn(
                  "relative grid size-10 shrink-0 place-items-center rounded-xl hover:bg-muted",
                  chat == seat && "bg-accent",
                  !saved.includes(seat.key) && "border border-dashed",
                )}
                aria-pressed={chat == seat}
                onClick={() => open(seat)}
                draggable
                onDragStart={(event) => {
                  dragging.current = seat.key;
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => {
                  dragging.current = null;
                }}
                onDragOver={(event) => {
                  if (dragging.current && dragging.current !== seat.key) event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const key = dragging.current;
                  if (!key || key === seat.key) return;
                  const reordered = saved.filter((entry) => entry != key);
                  const to = reordered.indexOf(seat.key);
                  if (to < 0) {
                    reordered.push(key);
                  } else {
                    reordered.splice(to, 0, key);
                  }
                  save(reordered);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setHint(null);
                  setSeatMenu({ seatKey: seat.key, x: event.clientX, y: event.clientY });
                }}
              >
                <SeatAvatar seat={seat} environment={environment} />
                <span
                  className={cn(
                    "absolute right-0 bottom-0 rounded-full ring-2 ring-background",
                    statusColor(seat),
                    seat.unread
                      ? "min-w-3.5 px-0.5 text-2xs leading-3.5 font-semibold text-primary-foreground"
                      : "size-2.5",
                  )}
                >
                  {seat.unread ? Math.min(99, seat.unread) : null}
                </span>
              </button>
            ))}
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            onPointerEnter={(event) => showHint(event.currentTarget, screenAskTitle)}
            onPointerLeave={() => setHint(null)}
            aria-label={screenAskTitle}
            onClick={() => {
              void window.desktopBridge?.revealWindow();
              openScreenAsk({
                environmentId: environment.environmentId,
                agentId: chat?.kind == "bot" ? chat.bot.id : null,
              });
            }}
          >
            <ScanIcon aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant={preference.edgeStrip ? "secondary" : "ghost"}
            onPointerEnter={(event) => showHint(event.currentTarget, edgeStripTitle)}
            onPointerLeave={() => setHint(null)}
            aria-label={edgeStripTitle}
            aria-pressed={preference.edgeStrip}
            onClick={toggleEdgeStrip}
          >
            {preference.edgeStrip ? (
              <PanelRightOpenIcon aria-hidden />
            ) : (
              <PanelRightCloseIcon aria-hidden />
            )}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            onPointerEnter={(event) => showHint(event.currentTarget, manage)}
            onPointerLeave={() => setHint(null)}
            aria-label={manage}
            onClick={() => (view?.kind == "manage" ? close() : show({ displayId, kind: "manage" }))}
          >
            <PlusIcon aria-hidden />
          </Button>
        </div>
      )}
      <Menu
        open={contextSeat !== null && seatMenu !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setSeatMenu(null);
        }}
      >
        {contextSeat && seatMenu ? (
          <MenuPopup
            anchor={{
              getBoundingClientRect: () => new DOMRect(seatMenu.x, seatMenu.y, 0, 0),
            }}
            side={preference.edge == "left" ? "right" : "left"}
            align="start"
          >
            <MenuItem
              onClick={() => {
                setSeatMenu(null);
                open(contextSeat);
              }}
            >
              <MessageSquareIcon aria-hidden />
              <T context="verb, opens a chat in the dock">Open</T>
            </MenuItem>
            <MenuItem
              onClick={() => {
                setSeatMenu(null);
                openInMain(contextSeat);
              }}
            >
              <ExternalLinkIcon aria-hidden />
              <T>Open in main window</T>
            </MenuItem>
            {contextSeat.kind === "bot" ? (
              <MenuItem
                onClick={() => {
                  setSeatMenu(null);
                  void window.desktopBridge?.revealWindow();
                  openScreenAsk({
                    environmentId: contextSeat.environmentId,
                    agentId: contextSeat.bot.id,
                  });
                }}
              >
                <ScanIcon aria-hidden />
                <T>Screen Ask</T>
              </MenuItem>
            ) : null}
            {contextSeat.kind === "bot" && contextSeatThreadId ? (
              <MenuItem
                onClick={() => {
                  setSeatMenu(null);
                  close();
                  popOutThread(
                    { environmentId: contextSeat.environmentId, threadId: contextSeatThreadId },
                    m,
                  );
                }}
              >
                <PanelsTopLeftIcon aria-hidden />
                <T>Pop out window</T>
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                setSeatMenu(null);
                toggle(contextSeat.key);
              }}
            >
              {saved.includes(contextSeat.key) ? (
                <>
                  <PinOffIcon aria-hidden />
                  <T>Remove from Dock</T>
                </>
              ) : (
                <>
                  <PinIcon aria-hidden />
                  <T>Keep in Dock</T>
                </>
              )}
            </MenuItem>
            <MenuItem
              onClick={() => {
                setSeatMenu(null);
                toggleEdgeStrip();
              }}
            >
              {preference.edgeStrip ? (
                <>
                  <PanelRightOpenIcon aria-hidden />
                  <T>Disable edge strip</T>
                </>
              ) : (
                <>
                  <PanelRightCloseIcon aria-hidden />
                  <T>Collapse to edge strip</T>
                </>
              )}
            </MenuItem>
            <MenuItem
              onClick={() => {
                setSeatMenu(null);
                hide();
              }}
            >
              <EyeOffIcon aria-hidden />
              <T>Hide Dock</T>
            </MenuItem>
          </MenuPopup>
        ) : null}
      </Menu>
    </div>
  );
  return display ? (
    <BotPanelWindow
      surface="dock"
      displayId={display.id}
      edge={preference.edge}
      offset={drag ? drag.next : offset}
      keyboard={Boolean(view || seatMenu)}
      onBlur={() => {
        setSeatMenu(null);
        if (!pinnedOpen) close();
      }}
      onClose={hide}
    >
      {dock}
    </BotPanelWindow>
  ) : (
    createPortal(dock, ownerWindow.document.body)
  );
}

export default function AgentDock(props: DockProps) {
  const { environments, displays, preference } = props;
  const [selected, select] = useState<EnvironmentId | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [pinned, setPinned] = useState(false);
  const show = (next: View | null) => {
    setView(next);
    if (!next) setPinned(false);
  };
  const environment = environments.find((env) => env.environmentId == selected) ?? environments[0]!;
  const { saved, save } = useDockSeats(
    environment.environmentId,
    environment.seats.filter((seat) => seat.kind == "bot").map((seat) => seat.key),
  );
  const targets =
    preference.placement == "screen" ? dockDisplays(displays, preference.display) : [null];
  return targets.map((display) => (
    <DockSurface
      key={display ? display.id : "window"}
      display={display}
      environment={environment}
      select={select}
      view={view && view.displayId == (display ? display.id : null) ? view : null}
      show={show}
      pinnedOpen={pinned}
      onTogglePin={() => setPinned((value) => !value)}
      saved={saved}
      save={save}
      {...props}
    />
  ));
}
