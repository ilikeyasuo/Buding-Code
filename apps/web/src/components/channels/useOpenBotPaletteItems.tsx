import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  BellIcon,
  BlocksIcon,
  BotIcon,
  CalendarClockIcon,
  CalendarIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FolderOpenIcon,
  HashIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  Link2Icon,
  ListTodoIcon,
  MailIcon,
  MonitorIcon,
  PlugIcon,
  ScanIcon,
  SearchIcon,
  ServerIcon,
  StoreIcon,
  Table2Icon,
  TrophyIcon,
  UsersIcon,
  VideoIcon,
  WorkflowIcon,
} from "lucide-react";

import { useOpenBotEnvironments } from "../../state/botProjects";
import { openBotDialog } from "../BotDialog";
import {
  ADDON_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";
import { openScreenAsk } from "../desktop/bots/screenAskStore";
import { openBotDashboard, openOpenBotWorkspaceModal } from "../sidebar/OpenBotWorkspaceModalsHost";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import { channelItemKey, useBotsSidebarStore } from "../sidebar/botsSidebarStore";
import { openChannelDialog } from "./ChannelDialog";

/** Command palette entries shared across Code and Bots modes for OpenBot workspaces, dashboard, and settings. */
export function useOpenBotPaletteItems(): ReadonlyArray<
  CommandPaletteActionItem | CommandPaletteSubmenuItem
> {
  const gt = useGT();
  const navigate = useNavigate();
  const environments = useOpenBotEnvironments();
  const { open } = useBotDirectMessages();

  const items: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [
    {
      kind: "action",
      value: "action:openbot:mcp-access",
      searchTerms: [
        "mcp",
        "mcp access",
        "server links",
        "tools",
        "servers",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`MCP access and server links`,
      description: gt`Settings · Tools`,
      icon: <PlugIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/tools", hash: "mcp-access" });
      },
    },
    {
      kind: "action",
      value: "action:openbot:bot-notifications",
      searchTerms: [
        "bot notifications",
        "notifications",
        "only my agents",
        "mute",
        "sound",
        "custom rules",
        "openbot",
        "bots",
      ],
      title: gt`Bot & channel notifications`,
      description: gt`Settings · General`,
      icon: <BellIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/general", hash: "bot-notifications" });
      },
    },
    {
      kind: "action",
      value: "action:openbot:remote-desktop",
      searchTerms: [
        "client computer use",
        "computer use",
        "remote desktop",
        "remote control",
        "screen",
        "sunshine",
        "vnc",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Client computer use and remote desktop`,
      description: gt`Settings · Remote Control`,
      icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/remote-control" });
      },
    },
    {
      kind: "action",
      value: "action:openbot:connections",
      searchTerms: [
        "connections",
        "remote desktop",
        "client computer use",
        "machines",
        "relay",
        "tunnel",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Remote connections`,
      description: gt`Settings · Connections`,
      icon: <Link2Icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/connections" });
      },
    },
    {
      kind: "action",
      value: "action:openbot:platform",
      searchTerms: [
        "assistant extras",
        "extras",
        "home screen widgets",
        "widgets",
        "platform",
        "hosted sites",
        "organizations",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Home screen widgets & appearance`,
      description: gt`Settings · Appearance`,
      icon: <BlocksIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/appearance", hash: "home-screen-widgets" });
      },
    },
  ];

  if (environments.length === 0) return items;

  items.unshift(
    {
      kind: "action",
      value: "action:openbot:dashboard",
      searchTerms: [
        "dashboard",
        "cards",
        "pages",
        "dashboard pages",
        "metrics",
        "charts",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open dashboard`,
      description: gt`Cards and saved pages`,
      icon: <LayoutDashboardIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openBotDashboard("cards");
      },
    },
    {
      kind: "action",
      value: "action:openbot:dashboard-pages",
      searchTerms: [
        "dashboard pages",
        "pages",
        "dashboard",
        "publish",
        "protection",
        "markdown",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open dashboard pages`,
      description: gt`Saved pages, publishing, and protection`,
      icon: <FileTextIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openBotDashboard("pages");
      },
    },
    {
      kind: "action",
      value: "action:openbot:conversation-search",
      searchTerms: [
        "search",
        "find",
        "messages",
        "conversations",
        "channels",
        "dm",
        "bots",
        "tasks",
        "openbot",
        "code",
      ],
      title: gt`Search all bot and channel conversations`,
      description: gt`Search messages across channels, bot DMs, and task threads.`,
      icon: <SearchIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("search");
      },
    },
    {
      kind: "action",
      value: "action:openbot:tasks",
      searchTerms: [
        "tasks",
        "bot tasks",
        "channel tasks",
        "dispatch",
        "triage",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Tasks`,
      description: gt`Dispatch tasks and triage live work across all bots and channels.`,
      icon: <ListTodoIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("tasks");
      },
    },
    {
      kind: "action",
      value: "action:openbot:follow-ups",
      searchTerms: [
        "follow-ups",
        "follow ups",
        "proactivity",
        "proactive",
        "commitments",
        "watched prs",
        "assistance",
        "openbot",
        "bots",
      ],
      title: gt`Open follow-ups & proactivity`,
      description: gt`Track commitments, watched PRs, and proactive assistance offers`,
      icon: <BellIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("followUps");
      },
    },
    {
      kind: "action",
      value: "action:openbot:archived-threads",
      searchTerms: [
        "archived threads",
        "auto-archive",
        "idle threads",
        "restore",
        "sweep",
        "openbot",
        "bots",
      ],
      title: gt`Open archived bot threads`,
      description: gt`Restore archived bot threads and configure auto-archive policies`,
      icon: <ArchiveIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("archivedThreads");
      },
    },
    {
      kind: "action",
      value: "action:openbot:spreadsheet",
      searchTerms: [
        "spreadsheet",
        "xlsx",
        "excel",
        "cells",
        "workbook",
        "sheet",
        "openbot",
        "bots",
      ],
      title: gt`Open spreadsheet editor (XLSX)`,
      description: gt`View and edit Excel workbooks in shared files or bot workspaces`,
      icon: <FileSpreadsheetIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("spreadsheet");
      },
    },
    {
      kind: "action",
      value: "action:openbot:meet",
      searchTerms: [
        "google meet",
        "meet",
        "transcription",
        "call",
        "meeting",
        "transcript",
        "openbot",
        "bots",
      ],
      title: gt`Open Google Meet & transcription`,
      description: gt`Join Google Meet calls with bots and view live transcripts`,
      icon: <VideoIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("meet");
      },
    },
    {
      kind: "action",
      value: "action:openbot:outlook",
      searchTerms: [
        "outlook",
        "microsoft 365",
        "office 365",
        "outlook mail",
        "outlook calendar",
        "connector",
        "openbot",
        "bots",
      ],
      title: gt`Open Outlook Mail & Calendar`,
      description: gt`Connect Microsoft 365 accounts and approve pending draft sends`,
      icon: <MailIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("integrations", { integrationsTab: "outlook" });
      },
    },
    {
      kind: "action",
      value: "action:openbot:screen-ask",
      searchTerms: [
        "screen ask",
        "screenshot",
        "capture screen",
        "ask screen",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Screen Ask`,
      icon: <ScanIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openScreenAsk();
      },
    },
    {
      kind: "action",
      value: "action:openbot:schedule",
      searchTerms: [
        "schedule",
        "routines",
        "cron",
        "calendar",
        "recurring",
        "automation",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open schedule & routines`,
      description: gt`Scheduled bot routines and workflow runs`,
      icon: <CalendarIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("schedule");
      },
    },
    {
      kind: "action",
      value: "action:openbot:workflows",
      searchTerms: [
        "workflows",
        "visual workflows",
        "automation",
        "pipeline",
        "nodes",
        "canvas",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open visual workflows`,
      description: gt`Visual workflow editor and run history`,
      icon: <WorkflowIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("workflows");
      },
    },
    {
      kind: "action",
      value: "action:openbot:email",
      searchTerms: [
        "email",
        "email center",
        "mail",
        "inbox",
        "imap",
        "smtp",
        "templates",
        "signatures",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open email center`,
      description: gt`Accounts, inbox, rules, templates, and send confirmations`,
      icon: <MailIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("email");
      },
    },
    {
      kind: "action",
      value: "action:openbot:crm",
      searchTerms: [
        "crm",
        "customers",
        "payments",
        "stripe",
        "proposals",
        "contacts",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open CRM`,
      description: gt`Customers, payments, Stripe sync, and proposals`,
      icon: <UsersIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("crm");
      },
    },
    {
      kind: "action",
      value: "action:openbot:vault",
      searchTerms: [
        "vault",
        "secrets",
        "passwords",
        "logins",
        "cards",
        "api keys",
        "credentials",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open Vault`,
      description: gt`Encrypted logins, cards, contacts, and API keys`,
      icon: <KeyRoundIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("vault");
      },
    },
    {
      kind: "action",
      value: "action:openbot:integrations",
      searchTerms: [
        "connectors",
        "integrations",
        "external channels",
        "github",
        "telegram",
        "discord",
        "slack",
        "whatsapp",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open connectors & channels`,
      description: gt`GitHub, Telegram, Discord, Slack, and WhatsApp`,
      icon: <PlugIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("integrations");
      },
    },
    {
      kind: "action",
      value: "action:openbot:tables",
      searchTerms: [
        "shared tables",
        "tables",
        "sqlite",
        "database",
        "data",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open shared tables`,
      description: gt`Shared SQLite tables accessible across bots`,
      icon: <Table2Icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("tables");
      },
    },
    {
      kind: "action",
      value: "action:openbot:routine-feed",
      searchTerms: [
        "routine calendar feed",
        "ical",
        "ics",
        "calendar feed",
        "routines",
        "subscribe",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open routine calendar feed (iCal)`,
      description: gt`Subscribe to bot routines from external calendar apps`,
      icon: <CalendarClockIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("routineFeed");
      },
    },
    {
      kind: "action",
      value: "action:openbot:library",
      searchTerms: [
        "library",
        "file library",
        "files",
        "folders",
        "starred",
        "storage",
        "attachments",
        "openbot",
        "code",
        "bots",
      ],
      title: gt`Open file library`,
      description: gt`Browse workspace and bot files, folders, and storage`,
      icon: <FolderOpenIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("library");
      },
    },
    {
      kind: "action",
      value: "action:openbot:marketplace",
      searchTerms: [
        "marketplace",
        "store",
        "skills",
        "import",
        "bots",
        "directory",
        "openbot",
        "code",
      ],
      title: gt`Open marketplace`,
      description: gt`Browse public bots and skills or import by link`,
      icon: <StoreIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("marketplace");
      },
    },
    {
      kind: "action",
      value: "action:openbot:wrapped",
      searchTerms: [
        "wrapped",
        "recap",
        "summary",
        "highlights",
        "stats",
        "year in review",
        "openbot",
        "bots",
      ],
      title: gt`Open Wrapped recap`,
      description: gt`View workspace highlights, streaks, top bots, and export a share card`,
      icon: <TrophyIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openOpenBotWorkspaceModal("wrapped");
      },
    },
  );

  const multiEnv = environments.length > 1;
  const singleEnv = environments[0]!;

  if (multiEnv) {
    items.push({
      kind: "submenu",
      value: "action:openbot:new-channel",
      searchTerms: ["new channel", "openbot", "channel", "create", "room"],
      title: gt`New channel…`,
      icon: <HashIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <HashIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "openbot:new-channel:environments",
          label: gt`Environments`,
          items: environments.map((environment) => ({
            kind: "action",
            value: `action:openbot:new-channel:${environment.environmentId}`,
            searchTerms: ["new channel", environment.label],
            title: environment.label,
            icon: <ServerIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              openChannelDialog(environment.environmentId);
            },
          })),
        },
      ],
    });
    items.push({
      kind: "submenu",
      value: "action:openbot:new-bot",
      searchTerms: ["new bot", "openbot", "agent", "create"],
      title: gt`New bot…`,
      icon: <BotIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <BotIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "openbot:new-bot:environments",
          label: gt`Environments`,
          items: environments.map((environment) => ({
            kind: "action",
            value: `action:openbot:new-bot:${environment.environmentId}`,
            searchTerms: ["new bot", environment.label],
            title: environment.label,
            icon: <ServerIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              openBotDialog({ kind: "create", environmentId: environment.environmentId });
            },
          })),
        },
      ],
    });
  } else {
    items.push({
      kind: "action",
      value: "action:openbot:new-channel",
      searchTerms: ["new channel", "openbot", "channel", "create", "room"],
      title: gt`New channel`,
      icon: <HashIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openChannelDialog(singleEnv.environmentId);
      },
    });
    items.push({
      kind: "action",
      value: "action:openbot:new-bot",
      searchTerms: ["new bot", "openbot", "agent", "create"],
      title: gt`New bot`,
      icon: <BotIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openBotDialog({ kind: "create", environmentId: singleEnv.environmentId });
      },
    });
  }

  const bots = environments.flatMap((environment) =>
    (AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? []).map((bot) => ({
      environment,
      bot,
    })),
  );
  if (bots.length > 0) {
    items.push({
      kind: "submenu",
      value: "action:openbot:open-bot",
      searchTerms: ["open bot", "bot", "openbot", "agent", "message"],
      title: gt`Open bot…`,
      icon: <BotIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <BotIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "openbot:bots",
          label: gt`Bots`,
          items: bots.map(({ environment, bot }) => ({
            kind: "action",
            value: `action:openbot:bot:${environment.environmentId}:${bot.id}`,
            searchTerms: ["bot", bot.name, bot.title, environment.label],
            title: bot.name,
            description: [bot.title, multiEnv ? environment.label : ""].filter(Boolean).join(" · "),
            icon: <BotIcon className={ITEM_ICON_CLASS} />,
            run: () => open(environment.environmentId, bot),
          })),
        },
      ],
    });
  }

  const allChannels = environments.flatMap((environment) =>
    (AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? []).map((channel) => ({
      environment,
      channel,
    })),
  );
  const byChannel = new Map(allChannels.map((entry) => [entry.channel, entry]));
  const live = sortChannels(allChannels.map((entry) => entry.channel)).live.map((channel) =>
    byChannel.get(channel)!,
  );

  if (live.length > 0) {
    items.push({
      kind: "submenu",
      value: "action:openbot:open-channel",
      searchTerms: ["open channel", "channel", "channels", "openbot", "room"],
      title: gt`Open channel…`,
      icon: <HashIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <HashIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "openbot:channels",
          label: gt`Channels`,
          items: live.map(({ environment, channel }) => ({
            kind: "action",
            value: `action:openbot:channel:${environment.environmentId}:${channel.id}`,
            searchTerms: [
              "channel",
              channel.name,
              ...(channel.title ? [channel.title] : []),
              ...(multiEnv ? [environment.label] : []),
            ],
            title: channel.name,
            ...(channel.lastMessage || multiEnv
              ? {
                  description: [
                    channel.lastMessage
                      ? `${channel.lastMessage.authorName}: ${expandChatTagReferences(channel.lastMessage.text)}`
                      : "",
                    multiEnv ? environment.label : "",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                }
              : {}),
            icon: <HashIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              useBotsSidebarStore
                .getState()
                .clearUnread(channelItemKey(environment.environmentId, channel.id));
              await navigate({
                to: "/channels/$environmentId/$channelId",
                params: {
                  environmentId: environment.environmentId,
                  channelId: channel.id,
                },
              });
            },
          })),
        },
      ],
    });
  }

  return items;
}
