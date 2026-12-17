import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  BlocksIcon,
  BotIcon,
  FileTextIcon,
  HashIcon,
  LayoutDashboardIcon,
  Link2Icon,
  MonitorIcon,
  PlugIcon,
  ServerIcon,
} from "lucide-react";

import { useOpenBotEnvironments } from "../../state/botProjects";
import { openBotDialog } from "../BotDialog";
import {
  ADDON_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";
import { openBotDashboard } from "../sidebar/BotDashboard";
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
        await navigate({ to: "/settings/tools" });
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
      title: gt`Assistant extras and home screen widgets`,
      description: gt`Settings · Platform`,
      icon: <BlocksIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/platform" });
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
