import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { hasUnseenCompletion, openBotReadState } from "@t3tools/client-runtime/state/thread-status";
import {
  OPENBOT_FOLDER_LEVELS,
  openBotChannelIsUnread,
  openBotChannelReadAll,
  type ContextMenuItem,
  type EnvironmentId,
  type OpenBotBot,
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import {
  ArchiveIcon,
  ArrowUpDownIcon,
  BellIcon,
  BellOffIcon,
  BotIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  Code2Icon,
  EyeOffIcon,
  FileSpreadsheetIcon,
  FilterIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  HashIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  ListTodoIcon,
  MailIcon,
  PlugIcon,
  SearchIcon,
  StoreIcon,
  TableIcon,
  Trash2Icon,
  TrophyIcon,
  UsersIcon,
  VideoIcon,
  WorkflowIcon,
  MoreHorizontalIcon,
  PinIcon,
  PlayIcon,
  PlusIcon,
  ServerIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { type MouseEvent, useContext, useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useBotDirectMessages } from "./botDirectMessages";
import { isPersonDirectChannel, SidebarPeopleSection } from "./SidebarPeopleSection";
import { SidebarPinSync } from "./SidebarPinSync";
import { sidebarDropIndicator, useOpenBotSidebarDrag } from "./useOpenBotSidebarDrag";
import { useBotLayoutMenu } from "./useBotLayoutMenu";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import {
  type BotAttentionKind,
  type SidebarBotAttentionItem,
  resolveThreadAttentionKind,
  useBotActivitySummary,
} from "../../state/botActivitySummary";
import { threadEnvironment } from "../../state/threads";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTime } from "../../timestampFormat";
import { useFirstBotOnboardingStore } from "../bots/FirstBotOnboarding";
import { openBotDialog, useRemoveBot } from "../BotDialog";
import { openBotMemoriesDialog } from "../settings/BotMemoriesDialog";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { openChannelDialog } from "../channels/ChannelDialog";
import {
  type OpenBotFolder,
  openBotSidebarFolders,
  openBotFolderMove,
  openBotFolderTargets,
  openBotChatRanks,
  duplicateOpenBotFolder,
  compareHiddenBots,
  sortChannels,
} from "@t3tools/shared/openbotChannelPresentation";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SidebarContent, SidebarGroup, SidebarInput, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import {
  type SidebarChatSortOrder,
  type SidebarFolder,
  botItemKey,
  channelItemKey,
  duplicateFolderName,
  useBotsSidebarStore,
  pinForHost,
} from "./botsSidebarStore";
import { ChannelRow, type ListedChannel, SidebarChannels } from "./SidebarChannels";
import { ExternalBridgeBadges } from "./ExternalBridgeBadges";
import { OpenBotSafeModeBanner } from "./OpenBotSafeModeBanner";
import {
  type OpenBotWorkspaceModal,
  openOpenBotWorkspaceModal,
  useActiveOpenBotWorkspaceModal,
} from "./OpenBotWorkspaceModalsHost";
import { SidebarFolderDialog, type SidebarFolderDialogRequest } from "./SidebarFolderDialog";

export const WORKSPACE_RAIL_ITEMS: ReadonlyArray<{
  readonly modal: OpenBotWorkspaceModal;
  readonly shortcutDigit: number;
}> = [
  { modal: "dashboard", shortcutDigit: 1 },
  { modal: "tasks", shortcutDigit: 2 },
  { modal: "workflows", shortcutDigit: 3 },
  { modal: "email", shortcutDigit: 4 },
  { modal: "crm", shortcutDigit: 5 },
  { modal: "library", shortcutDigit: 6 },
  { modal: "schedule", shortcutDigit: 7 },
  { modal: "vault", shortcutDigit: 8 },
  { modal: "marketplace", shortcutDigit: 9 },
];

const SidebarSection = Schema.Literals(["code", "bots"]);
type SidebarSection = typeof SidebarSection.Type;

const UNASSIGNED_FOLDER_FILTER = "__unassigned__";

interface SidebarFilter {
  readonly show: "all" | "bots" | "channels";
  readonly unread: boolean;
  readonly working: boolean;
  readonly folders: ReadonlyArray<string>;
}

const EMPTY_FILTER: SidebarFilter = {
  show: "all",
  unread: false,
  working: false,
  folders: [],
};

/**
 * Which half of the sidebar is open, kept per device. Without an OpenBot server there is
 * nothing under Bots, so the tabs hide and Code shows.
 */
export function useSidebarSection() {
  const [stored, setSection] = useLocalStorage<SidebarSection, SidebarSection>(
    "t3code:sidebar-section",
    "code",
    SidebarSection,
  );
  const environments = useOpenBotEnvironments();
  const showTabs = environments.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile persisted layout with complete server snapshots, including deletions on other devices.
  useEffect(() => {
    for (const { environmentId, channels, layout } of environments) {
      if (layout)
        useBotsSidebarStore
          .getState()
          .syncFolders(
            environmentId,
            layout.agentAssignments,
            new Set(layout.sections.map((section) => section.id)),
          );
      if (channels._tag != "Success" || channels.waiting) continue;
      const prefix = channelItemKey(environmentId, "");
      const listed = new Set(
        channels.value.channels.map((channel) => channelItemKey(environmentId, channel.id)),
      );
      useBotsSidebarStore
        .getState()
        .removeChannels((key) => key.startsWith(prefix) && !listed.has(key));
    }
  }, [environments]);
  return { section: showTabs ? stored : "code", setSection, showTabs } as const;
}

function formatTabBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export function SidebarSectionTabs(props: {
  readonly value: SidebarSection;
  readonly onChange: (value: SidebarSection) => void;
}) {
  const gt = useGT();
  const {
    botsAttentionCount,
    botsUnreadCount,
    botsWorkingCount,
    codeAttentionCount,
    codeUnreadCount,
  } = useBotActivitySummary();
  return (
    <div className="px-2 pt-2">
      <ToggleGroup
        aria-label={gt`Sidebar section`}
        className="w-full *:flex-1"
        size="default"
        value={[props.value]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "code" || value === "bots") props.onChange(value);
        }}
      >
        <Toggle value="code">
          <Code2Icon aria-hidden />
          <T context="sidebar section: projects and their threads">Code</T>
          {codeAttentionCount > 0 ? (
            <span className="shrink-0 rounded-full bg-warning/18 px-1.5 text-3xs leading-4 font-semibold text-warning-foreground ring-1 ring-warning/35 ring-inset tabular-nums">
              <span className="sr-only">
                <T>Needs attention:</T>{" "}
              </span>
              {formatTabBadgeCount(codeAttentionCount)}
            </span>
          ) : codeUnreadCount > 0 ? (
            <span className="shrink-0 rounded-full bg-primary px-1.5 text-3xs leading-4 font-semibold text-primary-foreground tabular-nums">
              <span className="sr-only">
                <T>Unread:</T>{" "}
              </span>
              {formatTabBadgeCount(codeUnreadCount)}
            </span>
          ) : null}
        </Toggle>
        <Toggle value="bots">
          <BotIcon aria-hidden />
          <T context="sidebar section: bots, their DMs and channels">Bots</T>
          {botsAttentionCount > 0 ? (
            <span className="shrink-0 rounded-full bg-warning/18 px-1.5 text-3xs leading-4 font-semibold text-warning-foreground ring-1 ring-warning/35 ring-inset tabular-nums">
              <span className="sr-only">
                <T>Needs attention:</T>{" "}
              </span>
              {formatTabBadgeCount(botsAttentionCount)}
            </span>
          ) : botsUnreadCount > 0 ? (
            <span className="shrink-0 rounded-full bg-primary px-1.5 text-3xs leading-4 font-semibold text-primary-foreground tabular-nums">
              <span className="sr-only">
                <T>Unread:</T>{" "}
              </span>
              {formatTabBadgeCount(botsUnreadCount)}
            </span>
          ) : botsWorkingCount > 0 ? (
            <span aria-label={gt`Working`} className="size-1.5 shrink-0 rounded-full bg-success" />
          ) : null}
        </Toggle>
      </ToggleGroup>
    </div>
  );
}

export function SidebarBotAttentionStrip(props: { readonly onOpenBots: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { attentionItems } = useBotActivitySummary();
  const [collapsed, setCollapsed] = useState(false);

  if (attentionItems.length === 0) return null;

  const blocking = attentionItems.filter((item) => item.status !== "unread");
  const unread = attentionItems.filter((item) => item.status === "unread");
  const shown = [...blocking, ...unread.slice(0, 2)].slice(0, 3);
  const remaining = attentionItems.length - shown.length;
  const leadDotClass = attentionItems.some(
    (item) => item.status === "approval" || item.status === "input",
  )
    ? "bg-warning"
    : attentionItems.some((item) => item.status === "failed")
      ? "bg-destructive"
      : "bg-primary";

  const openItem = (item: SidebarBotAttentionItem) => {
    useBotsSidebarStore.getState().clearUnread(item.key);
    if (isMobile) setOpenMobile(false);
    if (item.kind === "channel") {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: item.environmentId, channelId: item.targetId },
      });
      return;
    }
    if (item.threadId) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: item.environmentId, threadId: item.threadId },
      });
      return;
    }
    props.onOpenBots();
  };

  return (
    <div className="mx-2 mt-1.5 rounded-lg border border-sidebar-border/80 bg-accent/35 p-1">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((value) => !value)}
        className="flex h-6 w-full items-center gap-1.5 rounded-md px-1.5 text-2xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", leadDotClass)} />
        <span className="min-w-0 flex-1 truncate text-left">
          {gt`${plural(
            { count: attentionItems.length },
            {
              one: part`${{ count: attentionItems.length }} bot update`,
              other: part`${{ count: attentionItems.length }} bot updates`,
            },
          )}`}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
        />
      </button>
      {!collapsed ? (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          {shown.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => openItem(item)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    item.status === "approval" || item.status === "input"
                      ? "bg-warning"
                      : item.status === "failed"
                        ? "bg-destructive"
                        : "bg-primary",
                  )}
                />
                <span
                  dir="auto"
                  className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground"
                >
                  {item.label}
                </span>
                {item.status === "approval" ? (
                  <span className="shrink-0 text-2xs font-medium text-warning-foreground">
                    <T>Needs approval</T>
                  </span>
                ) : item.status === "input" ? (
                  <span className="shrink-0 text-2xs font-medium text-warning-foreground">
                    <T>Needs input</T>
                  </span>
                ) : item.status === "failed" ? (
                  <span className="shrink-0 text-2xs font-medium text-destructive-foreground">
                    <T>Failed</T>
                  </span>
                ) : (
                  <span className="shrink-0 text-2xs text-sidebar-muted-foreground">
                    <T>Replied</T>
                  </span>
                )}
              </button>
            </li>
          ))}
          {remaining > 0 ? (
            <li>
              <button
                type="button"
                onClick={props.onOpenBots}
                className="flex h-6 w-full items-center justify-center rounded-md px-1.5 text-2xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <T>
                  +<Var>{remaining}</Var> more
                </T>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

type ThreadShell = ReturnType<ReturnType<typeof useBotDirectMessages>["list"]>[number];

type DisplayFolder = SidebarFolder & {
  host?: { environment: OpenBotEnvironment; section: OpenBotFolder };
};
const folderKey = (environment: OpenBotEnvironment, id: string) =>
  `${environment.environmentId}:${id}`;
const chatId = (entry: ListedBot | ListedChannel) =>
  "bot" in entry ? entry.bot.id : entry.channel.id;

interface ListedBot {
  readonly environment: OpenBotEnvironment;
  readonly bot: OpenBotBot;
  readonly readState: ReturnType<typeof openBotReadState>;
  readonly dms: ReadonlyArray<ThreadShell>;
  readonly itemKey: string;
  readonly needsAttention: BotAttentionKind | null;
  readonly working: boolean;
  readonly unread: boolean;
  readonly muted: boolean;
  readonly hidden: boolean;
}

/** Bots and channels: everything OpenBot adds, apart from the code projects. */
export function BotsSidebar() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const environments = useOpenBotEnvironments();
  const [envFilter, setEnvFilter] = useState<EnvironmentId | null>(null);
  const [listFilter, setListFilter] = useState<SidebarFilter>(EMPTY_FILTER);
  const [searchQuery, setSearchQuery] = useState("");
  const botsExpanded = useBotsSidebarStore((state) => state.botsExpanded);
  const setBotsExpanded = useBotsSidebarStore((state) => state.setBotsExpanded);
  const [hiddenExpanded, setHiddenExpanded] = useState(false);
  const [folderDialog, setFolderDialog] = useState<SidebarFolderDialogRequest | null>(null);

  const localFolders = useBotsSidebarStore((state) => state.folders);
  const collapsedKeys = useBotsSidebarStore((state) => state.collapsedFolderKeys);
  const changeLayout = useAtomCommand(serverEnvironment.changeOpenBotSidebar);
  const assignments = useBotsSidebarStore((state) => state.assignments);
  const unreadKeys = useBotsSidebarStore((state) => state.unreadKeys);
  const mutedBotKeys = useBotsSidebarStore((state) => state.mutedBotKeys);
  const hiddenBotKeys = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const toggleFolderCollapsed = useBotsSidebarStore((state) => state.toggleFolderCollapsed);
  const moveFolder = useBotsSidebarStore((state) => state.moveFolder);
  const duplicateFolder = useBotsSidebarStore((state) => state.duplicateFolder);
  const deleteFolder = useBotsSidebarStore((state) => state.deleteFolder);
  const assignItem = useBotsSidebarStore((state) => state.assignItem);
  const clearUnreadItems = useBotsSidebarStore((state) => state.clearUnreadItems);
  const pinnedKeys = useBotsSidebarStore((state) => state.pinnedKeys);
  const folderPinnedKeys = useBotsSidebarStore((state) => state.folderPinnedKeys);
  const chatSortOrder = useBotsSidebarStore((state) => state.chatSortOrder);
  const setChatSortOrder = useBotsSidebarStore((state) => state.setChatSortOrder);
  const workspaceRailPinned = useBotsSidebarStore((state) => state.workspaceRailPinned);
  const setWorkspaceRailPinned = useBotsSidebarStore((state) => state.setWorkspaceRailPinned);
  const activeWorkspaceModal = useActiveOpenBotWorkspaceModal();
  const registry = useContext(RegistryContext);
  const changePin = useAtomCommand(serverEnvironment.changeOpenBotSidebarPin);
  const movePin = (key: string, before: string) => {
    for (const { environmentId } of environments) {
      const item = pinForHost(environmentId, key);
      if (!item) continue;
      const target = pinForHost(environmentId, before);
      if (
        !target ||
        !registry.get(serverEnvironment.changeOpenBotSidebarPin.permissionAtom(environmentId))
      )
        break;
      void changePin({ environmentId, input: { change: { _tag: "move", item, target } } });
      return;
    }
    useBotsSidebarStore.getState().movePin(key, before);
  };
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);
  const visitThread = useAtomCommand(threadEnvironment.visit);

  const markChannelRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead, {
    reportFailure: false,
  });
  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot, { reportFailure: false });
  const selected = environments.find((environment) => environment.environmentId === envFilter);
  const shown = selected === undefined ? environments : [selected];
  const createIn = selected ?? environments[0];

  const { list, open: openDm } = useBotDirectMessages();
  const allBots: ListedBot[] = shown.flatMap((environment) =>
    (AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? []).map((bot) => {
      const dms = list(environment.environmentId, bot);
      const itemKey = botItemKey(environment.environmentId, bot.id);
      const working = dms.some((thread) => resolveThreadWorkingStartedAt(thread) !== null);
      let needsAttention: BotAttentionKind | null = null;
      for (const thread of dms) {
        const kind = resolveThreadAttentionKind(thread);
        if (kind === "approval") {
          needsAttention = "approval";
          break;
        }
        if (kind === "input") needsAttention = "input";
        else if (kind === "failed" && needsAttention === null) needsAttention = "failed";
      }
      const readState = openBotReadState(dms, bot.id, environment.unreadMarkers);
      const unread = unreadKeys.includes(itemKey) || readState.unread;
      return {
        environment,
        bot,
        dms,
        readState,
        itemKey,
        needsAttention,
        working,
        unread,
        muted: bot.notificationLevel == "nothing" || mutedBotKeys.includes(itemKey),
        hidden: bot.hiddenAt === undefined ? hiddenBotKeys.includes(itemKey) : bot.hiddenAt != null,
      };
    }),
  );

  const allChannelsListed: ListedChannel[] = shown.flatMap((environment) => {
    const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
    const channels = (
      AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? []
    ).filter((channel) => !isPersonDirectChannel(channel));
    return channels.map((channel) => ({
      environment,
      channel,
      bots,
      itemKey: channelItemKey(environment.environmentId, channel.id),
    }));
  });
  const channelOrder = sortChannels(allChannelsListed.map((entry) => entry.channel));
  const byChannel = new Map(allChannelsListed.map((entry) => [entry.channel, entry]));
  const allLiveChannels = channelOrder.live.map((channel) => byChannel.get(channel)!);
  const archivedChannels = channelOrder.archived.map((channel) => byChannel.get(channel)!);

  const botFailures = shown.flatMap((environment) =>
    environment.bots._tag === "Failure"
      ? [
          {
            environment,
            message: formatEnvironmentQueryError(environment.bots.cause, messages),
          },
        ]
      : [],
  );
  const channelFailures = shown.flatMap((environment) =>
    environment.channels._tag === "Failure"
      ? [
          {
            environment,
            message: formatEnvironmentQueryError(environment.channels.cause, messages),
          },
        ]
      : [],
  );
  const botsLoading = shown.some((environment) => environment.bots._tag === "Initial");
  const channelsLoading = shown.some((environment) => environment.channels._tag === "Initial");

  const folders: DisplayFolder[] = [
    ...localFolders,
    ...shown.flatMap((environment) =>
      openBotSidebarFolders(environment.layout).map((section) => {
        const id = folderKey(environment, section.id);
        return {
          id,
          name: section.name,
          collapsed: collapsedKeys.includes(id),
          host: { environment, section },
        };
      }),
    ),
  ];
  const hostAssignments = new Map<string, string>();
  for (const { layout, environmentId } of shown) {
    if (!layout) continue;
    for (const [id, sectionId] of Object.entries(layout.agentAssignments)) {
      const destination = `${environmentId}:${sectionId}`;
      hostAssignments.set(botItemKey(environmentId, id), destination);
      hostAssignments.set(channelItemKey(environmentId, id), destination);
    }
  }
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const folderOf = (key: string): string | null => {
    const assigned = hostAssignments.get(key) ?? assignments[key];
    return assigned !== undefined && folderById.has(assigned) ? assigned : null;
  };

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const isSearching = normalizedSearch.length > 0;
  const activeFilterCount =
    (listFilter.show !== "all" ? 1 : 0) +
    (listFilter.unread ? 1 : 0) +
    (listFilter.working ? 1 : 0) +
    (listFilter.folders.length > 0 ? 1 : 0);
  const isFiltered = activeFilterCount > 0 || isSearching;

  const matchesFolder = (folderId: string | null) => {
    if (listFilter.folders.length === 0) return true;
    const key = folderId ?? UNASSIGNED_FOLDER_FILTER;
    const host = folderById.get(key)?.host;
    return (
      listFilter.folders.includes(key) ||
      (host != null &&
        host.section.ancestors.some((id) =>
          listFilter.folders.includes(folderKey(host.environment, id)),
        ))
    );
  };

  const visibleBots = allBots.filter((entry) => {
    if (entry.hidden) return false;
    if (listFilter.show === "channels") return false;
    if (listFilter.unread && !entry.unread) return false;
    if (listFilter.working && !entry.working) return false;
    if (
      isSearching &&
      !entry.bot.name.toLowerCase().includes(normalizedSearch) &&
      !entry.bot.title.toLowerCase().includes(normalizedSearch)
    ) {
      return false;
    }
    return matchesFolder(folderOf(entry.itemKey));
  });
  const hiddenBots = allBots
    .filter((entry) => entry.hidden)
    .sort((a, b) => compareHiddenBots(a.bot, b.bot));

  const visibleChannels = allLiveChannels.filter((entry) => {
    if (listFilter.show === "bots") return false;
    const key = entry.itemKey;
    const unread = openBotChannelIsUnread(entry.channel) || unreadKeys.includes(key);
    if (listFilter.unread && !unread) return false;
    if (listFilter.working && entry.channel.activeTasks === 0) return false;
    if (
      isSearching &&
      !entry.channel.name.toLowerCase().includes(normalizedSearch) &&
      !entry.channel.title.toLowerCase().includes(normalizedSearch)
    ) {
      return false;
    }
    return matchesFolder(folderOf(key));
  });

  const duplicateOneBot = async (
    environmentId: EnvironmentId,
    bot: OpenBotBot,
    existingNames: ReadonlyArray<string>,
  ): Promise<OpenBotBot | null> => {
    const copyName = duplicateFolderName(bot.name, existingNames);
    const created = await createBot({
      environmentId,
      input: {
        name: copyName,
        copyFromBotId: bot.id,
      },
    });
    if (created._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: gt`Could not duplicate ${{ bot: bot.name }}`,
      });
      return null;
    }
    return created.value;
  };

  const handleDuplicateFolder = async (folder: DisplayFolder) => {
    if (folder.host) {
      const { environment, section } = folder.host;
      const { environmentId, layout } = environment;
      if (!layout) return;
      return duplicateOpenBotFolder(
        section,
        layout,
        allBots.filter((entry) => entry.environment == environment).map((entry) => entry.bot),
        async (input) => {
          const result = await changeLayout({ environmentId, input });
          return result._tag == "Success" ? result.value : null;
        },
        async (bot, name, sectionId) => {
          const result = await createBot({
            environmentId,
            input: { name, sectionId, copyFromBotId: bot.id },
          });
          if (result._tag == "Success") return result.value;
          toastManager.add({ type: "error", title: gt`Could not duplicate ${{ bot: bot.name }}` });
          return null;
        },
      );
    }
    const copy = duplicateFolder(folder.id);
    if (!copy) return;
    const botsInFolder = allBots.filter(
      (entry) => !entry.hidden && folderOf(entry.itemKey) === folder.id,
    );
    const names = allBots.map((entry) => entry.bot.name);
    for (const entry of botsInFolder) {
      const cloned = await duplicateOneBot(entry.environment.environmentId, entry.bot, names);
      if (cloned) {
        names.push(cloned.name);
        assignItem(botItemKey(entry.environment.environmentId, cloned.id), copy.id);
      }
    }
  };

  const handleDeleteFolder = async (folder: DisplayFolder) => {
    const message = folder.host?.section.parentId
      ? gt`Delete ${{ folder: folder.name }}?`
      : `${gt`Delete ${{ folder: folder.name }}?`}\n${gt`The bots and channels in this folder move back to the main list. Nothing is deleted.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    if (folder.host)
      await changeLayout({
        environmentId: folder.host.environment.environmentId,
        input: { type: "delete", sectionId: folder.host.section.id },
      });
    else deleteFolder(folder.id);
  };

  const showFolderMenu = async (event: MouseEvent, folder: DisplayFolder) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const { host } = folder;
    if (host && !host.environment.canEditLayout) return;
    const sections = host ? openBotSidebarFolders(host.environment.layout) : [];
    const move = (direction: "up" | "down") =>
      host ? openBotFolderMove(sections, host.section, direction) : null;
    const items: ContextMenuItem[] = [
      { id: "rename", label: gt`Rename folder`, icon: "pencil" },
      {
        id: "move-up",
        label: gt`Move up`,
        icon: "arrow-up",
        disabled: host ? !move("up") : folder === localFolders[0],
      },
      {
        id: "move-down",
        label: gt`Move down`,
        icon: "arrow-down",
        disabled: host ? !move("down") : folder === localFolders.at(-1),
      },
      { id: "duplicate", label: gt`Duplicate folder`, icon: "copy" },
      {
        id: "delete",
        label: gt`Delete folder`,
        icon: "trash",
        destructive: true,
        separatorBefore: true,
      },
    ];
    if (host) {
      const { section } = host;
      const children: ContextMenuItem[] = openBotFolderTargets(sections, section).map((target) => ({
        id: "nest:" + target.id,
        label: target.path,
      }));
      if (section.parentId) children.push({ id: "root", label: gt`Remove from folder` });
      if (children.length)
        items.splice(1, 0, { id: "move-to", label: gt`Move to`, icon: "folder", children });
      if (section.ancestors.length + 1 < OPENBOT_FOLDER_LEVELS)
        items.unshift({ id: "child", label: gt`New folder`, icon: "folder" });
    }
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        items,
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure") return;
    if (host) {
      const { section, environment } = host;
      const choice = clicked.value;
      if (choice == "rename")
        return setFolderDialog({ kind: "rename", environment, folder: section });
      if (choice == "child")
        return setFolderDialog({ kind: "create", environment, parentId: section.id });
      if (choice == "move-up" || choice == "move-down") {
        const input = move(choice == "move-up" ? "up" : "down");
        if (input) await changeLayout({ environmentId: environment.environmentId, input });
        return;
      }
      if (choice == "root" || choice?.startsWith("nest:")) {
        await changeLayout({
          environmentId: environment.environmentId,
          input: {
            type: "nest",
            sectionId: section.id,
            parentId: choice == "root" ? null : choice.slice(5),
            beforeSectionId: null,
          },
        });
        return;
      }
    }
    switch (clicked.value) {
      case "rename":
        return setFolderDialog({ kind: "rename", folder });
      case "move-up":
        return moveFolder(folder.id, "up");
      case "move-down":
        return moveFolder(folder.id, "down");
      case "duplicate":
        return void handleDuplicateFolder(folder);
      case "delete":
        return void handleDeleteFolder(folder);
    }
  };

  const unreadChannels = allLiveChannels.filter(
    (entry) => openBotChannelIsUnread(entry.channel) || unreadKeys.includes(entry.itemKey),
  );
  const unreadBots = allBots.filter((entry) => entry.unread);
  const markBotRead = (entry: ListedBot) => {
    for (const marker of entry.readState.marked) {
      void changeUnread({
        environmentId: entry.environment.environmentId,
        input: {
          _tag: "read",
          botId: marker.botId,
          threadId: marker.threadId,
          token: marker.token,
          lastReadMessageId: marker.messageId,
        },
      });
    }
    for (const dm of entry.readState.unseen) {
      void visitThread({
        environmentId: dm.environmentId,
        input: { threadId: dm.id, visitedAt: dm.updatedAt },
      });
    }
  };
  const markAllRead = () => {
    clearUnreadItems(new Set([...unreadBots, ...unreadChannels].map((entry) => entry.itemKey)));
    for (const entry of unreadBots) markBotRead(entry);
    for (const entry of unreadChannels) {
      if (openBotChannelIsUnread(entry.channel)) {
        void markChannelRead({
          environmentId: entry.environment.environmentId,
          input: openBotChannelReadAll(entry.channel),
        });
      }
    }
  };

  const toggleFilterFolder = (id: string) => {
    setListFilter((current) => ({
      ...current,
      folders: current.folders.includes(id)
        ? current.folders.filter((entry) => entry !== id)
        : [...current.folders, id],
    }));
  };

  const pinned = new Set(pinnedKeys);
  const unassigned = (entry: ListedBot | ListedChannel) =>
    !pinned.has(entry.itemKey) && folderOf(entry.itemKey) === null;
  const ranks = new Map(
    shown.map((environment) => [environment, openBotChatRanks(environment.layout)]),
  );
  const drag = useOpenBotSidebarDrag(shown, isFiltered);
  const mainRows = <T extends ListedBot | ListedChannel>(rows: readonly T[]) => {
    const groups = new Map<OpenBotEnvironment, T[]>();
    const ordered = rows.filter(unassigned);
    for (const entry of ordered) {
      const group = groups.get(entry.environment);
      if (group) group.push(entry);
      else groups.set(entry.environment, [entry]);
    }
    const entryUnread = (entry: ListedBot | ListedChannel): boolean =>
      "bot" in entry
        ? entry.unread
        : openBotChannelIsUnread(entry.channel) || unreadKeys.includes(entry.itemKey);
    const entryActivityMs = (entry: ListedBot | ListedChannel): number => {
      if ("bot" in entry) {
        let latest = 0;
        for (const dm of entry.dms) {
          const ts = Date.parse(dm.updatedAt || dm.createdAt);
          if (Number.isFinite(ts) && ts > latest) latest = ts;
        }
        return latest;
      }
      const raw = entry.channel.lastMessage?.at ?? "";
      const ts = Date.parse(raw);
      return Number.isFinite(ts) ? ts : 0;
    };
    const ids = new Map<OpenBotEnvironment, string[]>();
    for (const [host, group] of groups) {
      const rank = ranks.get(host)!;
      group.sort((a, b) => {
        if (chatSortOrder === "unread") {
          const unreadDelta = Number(entryUnread(b)) - Number(entryUnread(a));
          if (unreadDelta !== 0) return unreadDelta;
          const timeDelta = entryActivityMs(b) - entryActivityMs(a);
          if (timeDelta !== 0) return timeDelta;
        } else if (chatSortOrder === "recent") {
          const timeDelta = entryActivityMs(b) - entryActivityMs(a);
          if (timeDelta !== 0) return timeDelta;
        }
        return rank(chatId(a)) - rank(chatId(b));
      });
      ids.set(host, group.map(chatId));
    }
    const positions = new Map<OpenBotEnvironment, number>();
    return ordered.map((entry) => {
      const host = entry.environment;
      const index = positions.get(host) ?? 0;
      positions.set(host, index + 1);
      return { ...groups.get(host)![index]!, siblings: ids.get(host)! };
    });
  };
  const unassignedBots = mainRows(visibleBots);
  const unassignedChannels = mainRows(visibleChannels);
  const chats = [...visibleBots, ...visibleChannels];
  const byKey = new Map(chats.map((entry) => [entry.itemKey, entry]));
  const pinnedChats = pinnedKeys.flatMap((key) => {
    const entry = byKey.get(key);
    return entry ? [entry] : [];
  });
  const allBotNames = allBots.map((entry) => entry.bot.name);
  const chatDrag = (entry: ListedBot | ListedChannel, siblings?: readonly string[]) => {
    if (!siblings || pinned.has(entry.itemKey)) return {};
    const id = chatId(entry);
    const sectionId = entry.environment.layout?.agentAssignments[id] ?? null;
    if (!sectionId && folderOf(entry.itemKey)) return {};
    return drag(
      { kind: "chat", chatType: "bot" in entry ? "bot" : "channel", sectionId, id, siblings },
      entry.environment,
    );
  };
  const renderChat = (entry: ListedBot | ListedChannel, siblings?: readonly string[]) =>
    "bot" in entry ? (
      <BotCard
        key={entry.itemKey}
        entry={entry}
        dragProps={chatDrag(entry, siblings)}
        siblings={siblings}
        onOpen={openDm}
        onMarkRead={markBotRead}
        allBotNames={allBotNames}
        onDuplicate={duplicateOneBot}
      />
    ) : (
      <ChannelRow
        key={entry.itemKey}
        {...entry}
        dragProps={chatDrag(entry, siblings)}
        siblings={siblings}
      />
    );
  const grouped = new Map<string, typeof chats>();
  const parents = new Set(
    folders.flatMap(({ host }) =>
      host?.section.parentId ? [folderKey(host.environment, host.section.parentId)] : [],
    ),
  );
  for (const entry of chats) {
    const id = folderOf(entry.itemKey);
    if (!id || pinned.has(entry.itemKey)) continue;
    const list = grouped.get(id);
    if (list) list.push(entry);
    else grouped.set(id, [entry]);
  }
  const visibleFolders = folders.filter(({ id, host }) => {
    if (isFiltered) return matchesFolder(id);
    return !host?.section.ancestors.some((parent) =>
      collapsedKeys.includes(folderKey(host.environment, parent)),
    );
  });
  const waitingBots = !isFiltered
    ? visibleBots.filter((entry) => entry.needsAttention !== null && !pinned.has(entry.itemKey))
    : [];
  const waitingKeys = new Set(waitingBots.map((entry) => entry.itemKey));
  const remainingUnassignedBots = unassignedBots.filter((entry) => !waitingKeys.has(entry.itemKey));
  // Compute recursive chat & unread counts so collapsed parent folders match expanded children.
  const folderRecursiveStats = new Map<
    string,
    { readonly count: number; readonly unread: number }
  >();
  for (const folder of folders) {
    const direct = (grouped.get(folder.id) ?? []).filter(
      (entry) => !waitingKeys.has(entry.itemKey),
    );
    const directUnread = direct.filter((entry) =>
      "bot" in entry
        ? entry.unread || entry.needsAttention !== null
        : openBotChannelIsUnread(entry.channel) || unreadKeys.includes(entry.itemKey),
    ).length;
    folderRecursiveStats.set(folder.id, { count: direct.length, unread: directUnread });
  }
  for (const folder of folders) {
    const host = folder.host;
    if (!host) continue;
    const own = folderRecursiveStats.get(folder.id);
    if (!own || (own.count === 0 && own.unread === 0)) continue;
    for (const ancestorId of host.section.ancestors) {
      const ancestorKey = folderKey(host.environment, ancestorId);
      const prev = folderRecursiveStats.get(ancestorKey);
      if (prev) {
        folderRecursiveStats.set(ancestorKey, {
          count: prev.count + own.count,
          unread: prev.unread + own.unread,
        });
      }
    }
  }
  const noFilterMatches = isFiltered && visibleBots.length === 0 && visibleChannels.length === 0;
  const showBots = isFiltered || botsExpanded;

  return (
    <>
      {environments.map(({ environmentId }) => (
        <SidebarPinSync key={environmentId} environmentId={environmentId} />
      ))}
      {environments.map((env) => (
        <OpenBotSafeModeBanner
          key={`safe-mode:${env.environmentId}`}
          environmentId={env.environmentId}
          label={environments.length > 1 ? env.label : null}
          compact
        />
      ))}
      <div className="flex flex-col gap-1.5 px-2 pt-2">
        <div className="isolate flex items-center gap-0.5">
          <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
            <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" aria-hidden />
            <SidebarInput
              nativeInput
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.currentTarget.value)}
              placeholder={gt({ context: "search field placeholder" })`Search`}
              aria-label={gt`Search bots and channels`}
              className="min-w-0 flex-1"
            />
            {isSearching ? (
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                className="shrink-0"
                aria-label={gt`Clear search`}
                onClick={() => setSearchQuery("")}
              >
                <XIcon className="size-3" aria-hidden />
              </Button>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center">
            {shown.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={
                    <SidebarHeaderIconButton label={gt`Workspace tools`}>
                      <LayoutGridIcon aria-hidden />
                    </SidebarHeaderIconButton>
                  }
                />
                <MenuPopup align="end">
                  <MenuGroup>
                    <MenuGroupLabel>
                      <T>Workspace</T>
                    </MenuGroupLabel>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("dashboard")}>
                      <LayoutDashboardIcon aria-hidden />
                      <T>Dashboard</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("tasks")}>
                      <ListTodoIcon aria-hidden />
                      <T>Tasks</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("followUps")}>
                      <BellIcon aria-hidden />
                      <T>Follow-ups</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("archivedThreads")}>
                      <ArchiveIcon aria-hidden />
                      <T>Archived threads</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("schedule")}>
                      <CalendarDaysIcon aria-hidden />
                      <T>Schedule</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("routineFeed")}>
                      <CalendarClockIcon aria-hidden />
                      <T>Routine feed</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("workflows")}>
                      <WorkflowIcon aria-hidden />
                      <T>Workflows</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("library")}>
                      <FolderOpenIcon aria-hidden />
                      <T>Library</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("spreadsheet")}>
                      <FileSpreadsheetIcon aria-hidden />
                      <T>Spreadsheet editor</T>
                    </MenuItem>
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuGroup>
                    <MenuGroupLabel>
                      <T>Tools</T>
                    </MenuGroupLabel>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("email")}>
                      <MailIcon aria-hidden />
                      <T>Email</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("meet")}>
                      <VideoIcon aria-hidden />
                      <T>Google Meet</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("crm")}>
                      <UsersIcon aria-hidden />
                      <T>CRM</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("vault")}>
                      <KeyRoundIcon aria-hidden />
                      <T>Vault</T>
                    </MenuItem>
                    <MenuItem
                      onClick={() =>
                        openOpenBotWorkspaceModal("integrations", { integrationsTab: "messaging" })
                      }
                    >
                      <PlugIcon aria-hidden />
                      <T>Connectors</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("tables")}>
                      <TableIcon aria-hidden />
                      <T>Shared tables</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("marketplace")}>
                      <StoreIcon aria-hidden />
                      <T>Marketplace</T>
                    </MenuItem>
                    <MenuItem onClick={() => openOpenBotWorkspaceModal("wrapped")}>
                      <TrophyIcon aria-hidden />
                      <T>Wrapped recap</T>
                    </MenuItem>
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuCheckboxItem
                    checked={workspaceRailPinned}
                    closeOnClick={false}
                    onCheckedChange={(checked) => setWorkspaceRailPinned(checked === true)}
                  >
                    <PinIcon aria-hidden />
                    <T>Pin workspace switcher rail</T>
                  </MenuCheckboxItem>
                </MenuPopup>
              </Menu>
            ) : null}
            {unreadChannels.length > 0 || unreadBots.length > 0 ? (
              <SidebarHeaderIconButton label={gt`Mark all as read`} onClick={markAllRead}>
                <CheckCheckIcon aria-hidden />
              </SidebarHeaderIconButton>
            ) : null}
            <SidebarHeaderIconButton
              label={gt`Search all bot and channel conversations`}
              onClick={() => openOpenBotWorkspaceModal("search")}
            >
              <SearchIcon aria-hidden />
            </SidebarHeaderIconButton>
            <Menu>
              <MenuTrigger
                render={
                  <SidebarHeaderIconButton
                    label={
                      activeFilterCount > 0
                        ? gt`Filter chats, ${{ count: activeFilterCount }} set`
                        : gt`Filter chats`
                    }
                  >
                    <FilterIcon aria-hidden />
                    {activeFilterCount > 0 ? (
                      <span
                        aria-hidden
                        className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
                      />
                    ) : null}
                  </SidebarHeaderIconButton>
                }
              />
              <MenuPopup align="end">
                <MenuRadioGroup
                  value={listFilter.show}
                  onValueChange={(value) => {
                    if (value === "all" || value === "bots" || value === "channels") {
                      setListFilter((current) => ({ ...current, show: value }));
                    }
                  }}
                >
                  <MenuRadioItem value="all" closeOnClick={false}>
                    <T>All chats</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="bots" closeOnClick={false}>
                    <T>Bots</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="channels" closeOnClick={false}>
                    <T>Channels</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuSub>
                  <MenuSubTrigger>
                    <ArrowUpDownIcon aria-hidden />
                    <T>Sort order</T>
                  </MenuSubTrigger>
                  <MenuSubPopup>
                    <MenuRadioGroup
                      value={chatSortOrder}
                      onValueChange={(value) => {
                        if (value === "recent" || value === "unread" || value === "manual") {
                          setChatSortOrder(value as SidebarChatSortOrder);
                        }
                      }}
                    >
                      <MenuRadioItem value="recent" closeOnClick={false}>
                        <T>Recent activity</T>
                      </MenuRadioItem>
                      <MenuRadioItem value="unread" closeOnClick={false}>
                        <T>Unread first</T>
                      </MenuRadioItem>
                      <MenuRadioItem value="manual" closeOnClick={false}>
                        <T>Manual order</T>
                      </MenuRadioItem>
                    </MenuRadioGroup>
                  </MenuSubPopup>
                </MenuSub>
                <MenuSeparator />
                <MenuCheckboxItem
                  checked={listFilter.unread}
                  closeOnClick={false}
                  onCheckedChange={(unread) =>
                    setListFilter((current) => ({ ...current, unread: unread === true }))
                  }
                >
                  <T>Unread</T>
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={listFilter.working}
                  closeOnClick={false}
                  onCheckedChange={(working) =>
                    setListFilter((current) => ({ ...current, working: working === true }))
                  }
                >
                  <T>Working</T>
                </MenuCheckboxItem>
                {folders.length > 0 ? (
                  <>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>
                        <T>Folders</T>
                      </MenuGroupLabel>
                      {folders.map((folder) => (
                        <MenuCheckboxItem
                          key={folder.id}
                          checked={listFilter.folders.includes(folder.id)}
                          closeOnClick={false}
                          onCheckedChange={() => toggleFilterFolder(folder.id)}
                        >
                          {folder.host ? folder.host.section.path : folder.name}
                        </MenuCheckboxItem>
                      ))}
                      <MenuCheckboxItem
                        checked={listFilter.folders.includes(UNASSIGNED_FOLDER_FILTER)}
                        closeOnClick={false}
                        onCheckedChange={() => toggleFilterFolder(UNASSIGNED_FOLDER_FILTER)}
                      >
                        <T>Unassigned</T>
                      </MenuCheckboxItem>
                    </MenuGroup>
                  </>
                ) : null}
                {isFiltered ? (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      onClick={() => {
                        setListFilter(EMPTY_FILTER);
                        setSearchQuery("");
                      }}
                    >
                      <T>Clear filters</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
            <Menu>
              <MenuTrigger
                render={
                  <SidebarHeaderIconButton
                    label={gt({ context: "open menu to create a bot, channel or folder" })`New`}
                  >
                    <PlusIcon aria-hidden />
                  </SidebarHeaderIconButton>
                }
              />
              <MenuPopup align="end">
                <MenuItem
                  disabled={createIn === undefined}
                  onClick={() => {
                    if (createIn !== undefined) {
                      openBotDialog({ kind: "create", environmentId: createIn.environmentId });
                    }
                  }}
                >
                  <BotIcon aria-hidden />
                  <T context="create a new bot">New bot</T>
                </MenuItem>
                <MenuItem
                  disabled={createIn === undefined}
                  onClick={() => {
                    if (createIn !== undefined) openChannelDialog(createIn.environmentId);
                  }}
                >
                  <HashIcon aria-hidden />
                  <T>New channel</T>
                </MenuItem>
                <MenuSeparator />
                {shown.length > 1 ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <FolderPlusIcon aria-hidden />
                      <T>New folder</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      {shown.map((environment) => (
                        <MenuItem
                          key={environment.environmentId}
                          disabled={!environment.canEditLayout || !environment.layout}
                          onClick={() => setFolderDialog({ kind: "create", environment })}
                        >
                          {environment.label}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                ) : (
                  <MenuItem
                    disabled={!createIn?.canEditLayout || !createIn.layout}
                    onClick={() =>
                      createIn && setFolderDialog({ kind: "create", environment: createIn })
                    }
                  >
                    <FolderPlusIcon aria-hidden />
                    <T>New folder</T>
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
          </div>
        </div>
        {shown.length > 0 && workspaceRailPinned ? (
          <nav
            aria-label={gt`Workspace rail`}
            className="flex flex-wrap items-center gap-0.5 rounded-lg border border-sidebar-border/80 bg-accent/25 p-1"
          >
            {WORKSPACE_RAIL_ITEMS.map(({ modal, shortcutDigit }) => {
              const active = activeWorkspaceModal === modal;
              const label =
                modal === "dashboard"
                  ? gt`Dashboard`
                  : modal === "tasks"
                    ? gt`Tasks`
                    : modal === "workflows"
                      ? gt`Workflows`
                      : modal === "email"
                        ? gt`Email`
                        : modal === "crm"
                          ? gt`CRM`
                          : modal === "library"
                            ? gt`Library`
                            : modal === "schedule"
                              ? gt`Schedule`
                              : modal === "vault"
                                ? gt`Vault`
                                : gt`Marketplace`;
              const Icon =
                modal === "dashboard"
                  ? LayoutDashboardIcon
                  : modal === "tasks"
                    ? ListTodoIcon
                    : modal === "workflows"
                      ? WorkflowIcon
                      : modal === "email"
                        ? MailIcon
                        : modal === "crm"
                          ? UsersIcon
                          : modal === "library"
                            ? FolderOpenIcon
                            : modal === "schedule"
                              ? CalendarDaysIcon
                              : modal === "vault"
                                ? KeyRoundIcon
                                : StoreIcon;
              return (
                <Button
                  key={modal}
                  type="button"
                  size="icon-xs"
                  variant={active ? "secondary" : "ghost"}
                  aria-label={`${label} (⌘${shortcutDigit})`}
                  title={`${label} (⌘${shortcutDigit})`}
                  aria-pressed={active}
                  onClick={() => openOpenBotWorkspaceModal(modal)}
                >
                  <Icon className="size-3.5" aria-hidden />
                </Button>
              );
            })}
          </nav>
        ) : null}
        {shown.length > 0 ? (
          <div
            role="tablist"
            aria-label={gt`Chat filter`}
            className="flex items-center gap-1 overflow-x-auto"
          >
            {(
              [
                {
                  id: "all",
                  label: gt`All`,
                  active: listFilter.show === "all" && !listFilter.unread,
                },
                {
                  id: "bots",
                  label: gt`Bots`,
                  active: listFilter.show === "bots" && !listFilter.unread,
                },
                {
                  id: "channels",
                  label: gt`Channels`,
                  active: listFilter.show === "channels" && !listFilter.unread,
                },
                { id: "unread", label: gt`Unread`, active: listFilter.unread },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={tab.active}
                onClick={() => {
                  if (tab.id === "all") {
                    setListFilter((prev) => ({ ...prev, show: "all", unread: false }));
                  } else if (tab.id === "bots") {
                    setListFilter((prev) => ({ ...prev, show: "bots", unread: false }));
                  } else if (tab.id === "channels") {
                    setListFilter((prev) => ({ ...prev, show: "channels", unread: false }));
                  } else {
                    setListFilter((prev) => ({ ...prev, unread: !prev.unread }));
                  }
                }}
                className={cn(
                  "rounded-md px-2 py-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  tab.active
                    ? "bg-sidebar-row-selected text-sidebar-foreground"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        ) : null}
        {environments.length > 1 ? (
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs-pill"
              variant={selected === undefined ? "default" : "outline"}
              aria-pressed={selected === undefined}
              onClick={() => setEnvFilter(null)}
            >
              <T context="show bots from every environment">All</T>
            </Button>
            {environments.map((environment) => (
              <Button
                key={environment.environmentId}
                size="xs-pill"
                variant={selected === environment ? "default" : "outline"}
                aria-pressed={selected === environment}
                onClick={() => setEnvFilter(environment.environmentId)}
              >
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
                <span className="max-w-28 truncate">{environment.label}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <SidebarContent className="min-h-full">
        {noFilterMatches ? (
          <div className="grid gap-2 px-4 py-6 text-center">
            <p className="text-xs text-sidebar-muted-foreground">
              <T>No chats match these filters</T>
            </p>
            <div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setListFilter(EMPTY_FILTER);
                  setSearchQuery("");
                }}
              >
                <T>Clear filters</T>
              </Button>
            </div>
          </div>
        ) : (
          <>
            {pinnedChats.length > 0 ? (
              <SidebarGroup>
                <div className="flex h-8 items-center gap-2 px-2 text-sm text-sidebar-muted-foreground">
                  <PinIcon aria-hidden className="size-3.5" />
                  {gt`Pinned`}
                </div>
                <ul className="flex flex-col gap-0.5" aria-label={gt`Pinned`}>
                  {pinnedChats.map((entry, index) => (
                    <li
                      key={entry.itemKey}
                      draggable={!isFiltered}
                      onDragStart={(event) =>
                        event.dataTransfer.setData("application/x-t3-bot-pin", entry.itemKey)
                      }
                      onDragOver={(event) => {
                        if (event.dataTransfer.types.includes("application/x-t3-bot-pin"))
                          event.preventDefault();
                      }}
                      onDrop={(event) => {
                        const source = event.dataTransfer.getData("application/x-t3-bot-pin");
                        if (!source || isFiltered) return;
                        event.preventDefault();
                        movePin(source, entry.itemKey);
                      }}
                      onKeyDown={(event) => {
                        if (!event.altKey || isFiltered) return;
                        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                        event.preventDefault();
                        const neighbor = pinnedChats[index + (event.key === "ArrowLeft" ? -1 : 1)];
                        if (neighbor) movePin(entry.itemKey, neighbor.itemKey);
                      }}
                    >
                      <ul>{renderChat(entry)}</ul>
                    </li>
                  ))}
                </ul>
              </SidebarGroup>
            ) : null}
            {waitingBots.length > 0 ? (
              <SidebarGroup>
                <div className="flex h-8 items-center gap-2 px-2 text-sm text-sidebar-muted-foreground">
                  <BellIcon aria-hidden className="size-3.5 text-warning" />
                  <span className="min-w-0 flex-1 truncate">
                    <T>Waiting</T>
                  </span>
                  <span className="text-xs tabular-nums">{waitingBots.length}</span>
                </div>
                <ul className="flex flex-col gap-0.5" aria-label={gt`Waiting`}>
                  {waitingBots.map((entry) => renderChat(entry))}
                </ul>
              </SidebarGroup>
            ) : null}
            {visibleFolders.map((folder) => {
              const host = folder.host;
              const rank = host ? ranks.get(host.environment)! : null;
              const hasChildren = parents.has(folder.id);
              const folderChats = (grouped.get(folder.id) ?? [])
                .filter((entry) => !waitingKeys.has(entry.itemKey))
                .sort((left, right) => {
                  const byPin =
                    Number(folderPinnedKeys.includes(right.itemKey)) -
                    Number(folderPinnedKeys.includes(left.itemKey));
                  return byPin || (rank ? rank(chatId(left)) - rank(chatId(right)) : 0);
                });
              const count = folderChats.length;
              const recursiveStats = folderRecursiveStats.get(folder.id);
              const displayCount =
                !isFiltered && folder.collapsed && recursiveStats ? recursiveStats.count : count;
              const collapsedUnread =
                !isFiltered && folder.collapsed && (recursiveStats?.unread ?? 0) > 0;
              const pinnedIds = folderChats
                .filter((entry) => folderPinnedKeys.includes(entry.itemKey))
                .map(chatId);
              const normalIds = folderChats
                .filter((entry) => !folderPinnedKeys.includes(entry.itemKey))
                .map(chatId);
              if (isFiltered && count === 0) return null;
              return (
                <SidebarGroup
                  key={folder.id}
                  style={{ paddingInlineStart: host ? 8 + host.section.ancestors.length * 14 : 8 }}
                >
                  <div
                    {...(host
                      ? drag({ kind: "folder", section: host.section }, host.environment)
                      : {})}
                    className={cn("group/folder flex items-center gap-1", sidebarDropIndicator)}
                  >
                    <button
                      type="button"
                      aria-expanded={isFiltered || !folder.collapsed}
                      onClick={() => toggleFolderCollapsed(folder.id)}
                      onContextMenu={(event) => void showFolderMenu(event, folder)}
                      onKeyDown={openContextMenuFromKeyboard}
                      className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          "size-3.5 shrink-0 transition-transform",
                          !isFiltered && folder.collapsed && "-rotate-90",
                        )}
                      />
                      <FolderIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate text-left">{folder.name}</span>
                      {host && shown.length > 1 ? (
                        <span className="max-w-24 truncate text-xs">{host.environment.label}</span>
                      ) : null}
                      {collapsedUnread ? (
                        <span
                          aria-label={gt`Unread`}
                          className="size-1.5 shrink-0 rounded-full bg-primary"
                        />
                      ) : null}
                      <span className="text-xs tabular-nums">{displayCount}</span>
                    </button>
                    {!host || host.environment.canEditLayout ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Folder actions for ${{ folder: folder.name }}`}
                        onClick={(event) => void showFolderMenu(event, folder)}
                      >
                        <MoreHorizontalIcon aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                  {(!isFiltered && folder.collapsed) ||
                  (count == 0 && hasChildren) ? null : count === 0 ? (
                    <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
                      <T>Empty folder. Right-click a bot or channel to move it here.</T>
                    </p>
                  ) : (
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {folderChats.map((entry) =>
                        renderChat(
                          entry,
                          folderPinnedKeys.includes(entry.itemKey) ? pinnedIds : normalIds,
                        ),
                      )}
                    </ul>
                  )}
                </SidebarGroup>
              );
            })}

            {listFilter.show !== "channels" && (!isFiltered || unassignedBots.length > 0) ? (
              <SidebarGroup>
                <button
                  type="button"
                  {...drag({ kind: "root", chatType: "bot" })}
                  aria-expanded={showBots}
                  onClick={() => setBotsExpanded(!botsExpanded)}
                  className="data-[bot-drop=into]:bg-accent flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 transition-transform",
                      !showBots && "-rotate-90",
                    )}
                  />
                  <BotIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    <T>Bots</T>
                  </span>
                  <span className="text-xs tabular-nums">{remainingUnassignedBots.length}</span>
                </button>
                {showBots ? (
                  <>
                    {botFailures.map(({ environment, message }) => (
                      <p
                        key={environment.environmentId}
                        className="px-2 py-1 text-xs text-destructive"
                      >
                        {environment.label}: {message}
                      </p>
                    ))}
                    {remainingUnassignedBots.length === 0 && botFailures.length === 0 ? (
                      botsLoading ? (
                        <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
                          <T>Loading bots…</T>
                        </p>
                      ) : allBots.length === 0 && createIn ? (
                        <div className="mx-1 my-1.5 flex flex-col gap-2 rounded-lg border border-border/70 bg-accent/35 p-2.5">
                          <p className="text-xs leading-relaxed text-sidebar-muted-foreground">
                            <T>
                              No bots yet. Start with Boss A to oversee projects and build your
                              engineering team.
                            </T>
                          </p>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              useFirstBotOnboardingStore.getState().reopen(createIn.environmentId);
                              if (isFiltered) setListFilter(EMPTY_FILTER);
                              void navigate({ to: "/" });
                            }}
                          >
                            <T>Quick setup</T>
                          </Button>
                        </div>
                      ) : (
                        <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
                          <T>No bots yet.</T>
                        </p>
                      )
                    ) : (
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {remainingUnassignedBots.map((entry) => renderChat(entry, entry.siblings))}
                      </ul>
                    )}
                  </>
                ) : null}
              </SidebarGroup>
            ) : null}

            {listFilter.show !== "bots" && (!isFiltered || unassignedChannels.length > 0) ? (
              <SidebarChannels
                rootDrop={drag({ kind: "root", chatType: "channel" })}
                live={unassignedChannels.map((entry) => ({
                  ...entry,
                  dragProps: chatDrag(entry, entry.siblings),
                }))}
                archived={isFiltered ? [] : archivedChannels}
                failures={channelFailures}
                loading={channelsLoading}
                createIn={createIn}
              />
            ) : null}

            {!isFiltered ||
            (listFilter.show === "all" &&
              !listFilter.unread &&
              !listFilter.working &&
              listFilter.folders.length === 0 &&
              searchQuery.trim().length > 0) ? (
              <SidebarPeopleSection environments={shown} searchQuery={searchQuery} />
            ) : null}

            {!isFiltered && hiddenBots.length > 0 ? (
              <SidebarGroup>
                <button
                  type="button"
                  aria-expanded={hiddenExpanded}
                  onClick={() => setHiddenExpanded((value) => !value)}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "size-3 shrink-0 transition-transform",
                      !hiddenExpanded && "-rotate-90",
                    )}
                  />
                  <EyeOffIcon aria-hidden className="size-3 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    <T>Hidden</T>
                  </span>
                  <span className="tabular-nums">
                    <T>
                      (<Var>{hiddenBots.length}</Var>)
                    </T>
                  </span>
                </button>
                {hiddenExpanded ? (
                  <ul className="mt-1 flex flex-col gap-0.5 opacity-75">
                    {hiddenBots.map((entry) => renderChat(entry))}
                  </ul>
                ) : null}
              </SidebarGroup>
            ) : null}

            {!isFiltered && allBots.length > 0 ? <SidebarWrappedPromoCard /> : null}
          </>
        )}
      </SidebarContent>
      {folderDialog ? (
        <SidebarFolderDialog request={folderDialog} onClose={() => setFolderDialog(null)} />
      ) : null}
    </>
  );
}

function BotCard(props: {
  readonly dragProps?: React.HTMLAttributes<HTMLElement>;
  readonly entry: ListedBot;
  readonly siblings?: readonly string[] | undefined;
  readonly onOpen: ReturnType<typeof useBotDirectMessages>["open"];
  readonly onMarkRead: (entry: ListedBot) => void;
  readonly allBotNames: ReadonlyArray<string>;
  readonly onDuplicate: (
    environmentId: EnvironmentId,
    bot: OpenBotBot,
    existingNames: ReadonlyArray<string>,
  ) => Promise<OpenBotBot | null>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment, bot, dms, itemKey, needsAttention, working, unread, muted, hidden } =
    props.entry;
  const environmentId: EnvironmentId = environment.environmentId;
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [showAllDms, setShowAllDms] = useState(false);
  const { archiveThread, deleteThread } = useThreadActions();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const routeTarget = useThreadRouteTarget();
  const activeThreadId =
    routeTarget?.kind === "server" && routeTarget.threadRef.environmentId === environmentId
      ? routeTarget.threadRef.threadId
      : null;
  const active = dms.some((thread) => thread.id === activeThreadId);

  const layoutMenu = useBotLayoutMenu(environment, itemKey, hidden, props.siblings);
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);
  const canMark = useAtomValue(serverEnvironment.changeOpenBotUnread.permissionAtom(environmentId));
  const clearUnread = useBotsSidebarStore((state) => state.clearUnread);
  const canMute = useAtomValue(serverEnvironment.setOpenBotBotMuted.permissionAtom(environmentId));
  const setMuted = useAtomCommand(serverEnvironment.setOpenBotBotMuted);
  const changeMute = async (next: boolean) => {
    if (canMute) {
      const result = await setMuted({ environmentId, input: { botId: bot.id, muted: next } });
      if (result._tag != "Success") return;
    }
    useBotsSidebarStore.getState().clearLegacyMute(itemKey);
  };
  const canHide = useAtomValue(serverEnvironment.setOpenBotBotHidden.permissionAtom(environmentId));
  const setHidden = useAtomCommand(serverEnvironment.setOpenBotBotHidden);
  const changeVisibility = async (next: boolean) => {
    // A personal hide from the old sidebar must remain reversible without host management.
    if (!canHide) {
      if (!next && bot.hiddenAt === undefined) useBotsSidebarStore.getState().unhideBot(itemKey);
      return;
    }
    const result = await setHidden({ environmentId, input: { botId: bot.id, hidden: next } });
    if (result._tag != "Success" || !next) return;
    const id = toastManager.add({
      type: "info",
      title: gt`Bot hidden`,
      description: bot.name,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(id);
          void setHidden({ environmentId, input: { botId: bot.id, hidden: false } });
        },
      },
    });
  };

  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  const startDm = () => {
    close();
    void props.onOpen(environmentId, bot, true);
  };
  const removeBot = useRemoveBot();
  const { copyToClipboard } = useCopyToClipboard<void>({
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Failed to copy path`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      }),
  });
  const { copyToClipboard: copyBotIdToClipboard } = useCopyToClipboard<void>({
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Failed to copy ID`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      }),
  });
  const showMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const items: ContextMenuItem[] = [
      ...(!hidden ? [{ id: "message", label: gt`New message`, icon: "message-square-plus" }] : []),
      ...layoutMenu.menuItems(),
      ...(canMark && unread
        ? [{ id: "mark-read", label: gt`Mark read`, icon: "check-check" }]
        : []),
      ...(canMark && !unread && dms.length
        ? [{ id: "mark-unread", label: gt`Mark unread`, icon: "circle-dot" }]
        : []),
      ...(canMute || (muted && bot.notificationLevel != "nothing")
        ? [
            muted
              ? { id: "unmute", label: gt`Unmute bot`, icon: "bell" }
              : { id: "mute", label: gt`Mute bot`, icon: "bell-off" },
          ]
        : []),
      { id: "edit", label: gt`Edit bot…`, icon: "pencil", separatorBefore: true },
      { id: "memories", label: gt`Memories…`, icon: "book-open" },
      { id: "duplicate", label: gt`Duplicate bot`, icon: "copy" },
      ...(!hidden ? [{ id: "publish", label: gt`Publish agent…`, icon: "upload" }] : []),
      { id: "copy-id", label: gt`Copy ID`, icon: "copy" },
      { id: "copy-path", label: gt`Copy path`, icon: "copy" },
      { id: "settings", label: gt`Bot settings`, icon: "settings" },
      ...(canHide || (hidden && bot.hiddenAt === undefined)
        ? [
            hidden
              ? { id: "unhide", label: gt`Show bot`, icon: "eye" }
              : { id: "hide", label: gt`Hide bot`, icon: "eye-off" },
          ]
        : []),
      {
        id: "remove",
        label: gt`Remove bot`,
        icon: "trash",
        destructive: true,
        separatorBefore: true,
      },
    ];
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        items,
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure" || clicked.value === null) return;
    const choice = clicked.value;
    switch (choice) {
      case "message":
        return startDm();
      case "mark-read":
        clearUnread(itemKey);
        return props.onMarkRead(props.entry);
      case "mark-unread":
        if (canMark && dms[0])
          void changeUnread({
            environmentId,
            input: { _tag: "unread", botId: bot.id, threadId: dms[0].id },
          });
        return;
      case "mute":
      case "unmute":
        return changeMute(choice == "mute");
      case "edit":
        return openBotDialog({ kind: "edit", environmentId, bot });
      case "memories":
        return openBotMemoriesDialog({ environmentId, bot });
      case "duplicate":
        return void props.onDuplicate(environmentId, bot, props.allBotNames);
      case "publish":
        return openBotDialog({ kind: "edit", environmentId, bot, initialAction: "publish" });
      case "copy-id":
        return copyBotIdToClipboard(bot.id);
      case "copy-path":
        return copyToClipboard(bot.workspacePath);
      case "settings":
        close();
        return void navigate({ to: "/settings/bots" });
      case "hide":
      case "unhide":
        return changeVisibility(choice == "hide");
      case "remove":
        return void removeBot(environmentId, bot);
      default:
        return layoutMenu.select(choice);
    }
  };
  const open = () => {
    close();
    void props.onOpen(environmentId, bot, false, props.entry.readState.marked[0]?.threadId);
  };
  const showThreads = expanded ?? active;

  const latestDm = dms[0];
  const time = latestDm ? (formatRelativeTime(latestDm.updatedAt)?.value ?? "") : "";
  const attentionCue =
    needsAttention === "approval"
      ? gt`Needs approval`
      : needsAttention === "input"
        ? gt`Needs input`
        : needsAttention === "failed"
          ? gt`Failed`
          : null;
  const preview = attentionCue
    ? latestDm
      ? gt`${{ status: attentionCue }} · ${{ preview: latestDm.title }}`
      : attentionCue
    : working
      ? latestDm
        ? gt`Working · ${{ preview: latestDm.title }}`
        : gt`Working`
      : latestDm?.title;
  const avatarStatusDotClass =
    needsAttention === "approval" || needsAttention === "input"
      ? "bg-warning"
      : needsAttention === "failed"
        ? "bg-destructive"
        : working
          ? "bg-success"
          : null;

  return (
    <li {...props.dragProps} className={cn("group/bot", sidebarDropIndicator)}>
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={open}
        onContextMenu={(event) => void showMenu(event)}
        onKeyDown={openContextMenuFromKeyboard}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-2 py-2 pe-9 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          active ? "bg-background shadow-xs/5 dark:bg-input/40" : "hover:bg-sidebar-row-hover",
        )}
      >
        <span className="relative shrink-0">
          <MemberAvatar
            id={bot.id}
            name={bot.name}
            environmentId={environmentId}
            avatarUrl={bot.avatarUrl}
            avatarHue={bot.avatarHue}
            avatarSeed={bot.avatarSeed}
            className="size-10 rounded-xl text-base"
          />
          {avatarStatusDotClass ? (
            <span
              aria-hidden
              className={cn(
                "absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-sidebar",
                avatarStatusDotClass,
              )}
            />
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "max-w-full shrink-0 truncate text-base text-sidebar-foreground",
                unread || needsAttention !== null ? "font-bold" : "font-semibold",
              )}
            >
              {bot.name}
            </span>
            {layoutMenu.showFolderPin ? (
              <PinIcon aria-label={gt`Pinned`} className="size-3 shrink-0 text-muted-foreground" />
            ) : null}
            {bot.title.length > 0 ? (
              <span className="min-w-0 truncate rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                {bot.title}
              </span>
            ) : null}
            <ExternalBridgeBadges environmentId={environmentId} botId={bot.id} compact />
            {muted ? (
              <BellOffIcon
                aria-label={gt`Muted`}
                className="size-3 shrink-0 text-muted-foreground"
              />
            ) : null}
            {time.length > 0 ? (
              <span className="ms-auto shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
                {time}
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
            {preview ? (
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  needsAttention === "approval" || needsAttention === "input"
                    ? "font-medium text-warning-foreground"
                    : needsAttention === "failed"
                      ? "font-medium text-destructive-foreground"
                      : undefined,
                )}
              >
                {preview}
              </span>
            ) : (
              <>
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
                <ServerIcon aria-hidden className="size-3 shrink-0" />
                <span className="min-w-0 truncate">{environment.label}</span>
              </>
            )}
            {needsAttention === "approval" || needsAttention === "input" ? (
              <span
                aria-label={attentionCue ?? undefined}
                className="size-2 shrink-0 rounded-full bg-warning"
              />
            ) : needsAttention === "failed" ? (
              <span
                aria-label={attentionCue ?? undefined}
                className="size-2 shrink-0 rounded-full bg-destructive"
              />
            ) : unread ? (
              <span aria-label={gt`Unread`} className="size-2 shrink-0 rounded-full bg-primary" />
            ) : null}
          </span>
        </span>
      </button>
      <span className="absolute end-1.5 top-1 flex flex-col opacity-0 group-hover/bot:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`New message to ${{ bot: bot.name }}`}
          onClick={startDm}
        >
          <SquarePenIcon aria-hidden />
        </Button>
        {dms.length > 0 ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-expanded={showThreads}
            aria-label={gt`Threads with ${{ bot: bot.name }}`}
            onClick={() => setExpanded(!showThreads)}
          >
            <ChevronDownIcon aria-hidden className={cn(!showThreads && "-rotate-90")} />
          </Button>
        ) : null}
      </span>
      {showThreads && dms.length > 0 ? (
        <ul className="ms-7 mt-0.5 mb-1 flex flex-col gap-0.5 border-s border-sidebar-border ps-2">
          {(showAllDms ? dms : dms.slice(0, 5)).map((thread) => (
            <li key={thread.id} className="group/dm flex items-center gap-0.5">
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: thread.id }}
                onClick={() => {
                  clearUnread(itemKey);
                  close();
                }}
                aria-current={thread.id === activeThreadId ? "page" : undefined}
                className={cn(
                  "flex h-7 min-w-0 flex-1 items-center rounded-md px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  thread.id === activeThreadId
                    ? "bg-sidebar-row-selected text-sidebar-foreground"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                {hasUnseenCompletion(thread) ||
                props.entry.readState.marked.some((marker) => marker.threadId == thread.id) ? (
                  <span
                    aria-label={gt`Unread`}
                    className="me-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                  />
                ) : null}
                <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                <span aria-hidden className="ms-2 shrink-0 tabular-nums">
                  {formatRelativeTime(thread.updatedAt)?.value}
                </span>
              </Link>
              <span className="flex shrink-0 items-center opacity-0 group-hover/dm:opacity-100 focus-within:opacity-100">
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost"
                  aria-label={gt`Archive thread`}
                  onClick={() => {
                    void archiveThread(scopeThreadRef(environmentId, thread.id));
                  }}
                >
                  <ArchiveIcon className="size-3" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost"
                  aria-label={gt`Delete thread`}
                  onClick={async () => {
                    const confirmed = await requestConfirmDialog(
                      gt`Delete "${{ title: thread.title }}"?`,
                      { variant: "destructive" },
                    );
                    if (confirmed) {
                      void deleteThread(scopeThreadRef(environmentId, thread.id));
                    }
                  }}
                >
                  <Trash2Icon className="size-3" aria-hidden />
                </Button>
              </span>
            </li>
          ))}
          {!showAllDms && dms.length > 5 ? (
            <li>
              <button
                type="button"
                onClick={() => setShowAllDms(true)}
                className="flex h-6 w-full items-center rounded-md px-2 text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                <T>
                  +<Var>{dms.length - 5}</Var> earlier
                </T>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

const WRAPPED_PROMO_DISMISSED_KEY = "t3code:openbot-wrapped-promo-dismissed:v1";

function SidebarWrappedPromoCard() {
  const gt = useGT();
  const [year] = useState(() => new Date().getFullYear());
  const [dismissedYear, setDismissedYear] = useLocalStorage(
    WRAPPED_PROMO_DISMISSED_KEY,
    0,
    Schema.Number,
  );

  if (dismissedYear === year) return null;

  return (
    <SidebarGroup>
      <section
        aria-label={gt`Wrapped recap`}
        className="relative mx-1 my-1 flex flex-col gap-2 rounded-lg border border-border/70 bg-accent/35 p-2.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/12 text-primary">
              <TrophyIcon className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-sidebar-foreground">
                <T>Wrapped Recap</T>
              </div>
              <div className="text-2xs text-sidebar-muted-foreground tabular-nums">{year}</div>
            </div>
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Dismiss Wrapped recap`}
            onClick={() => setDismissedYear(year)}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => openOpenBotWorkspaceModal("wrapped")}
        >
          <PlayIcon className="size-3" aria-hidden />
          <T>View recap</T>
        </Button>
      </section>
    </SidebarGroup>
  );
}
