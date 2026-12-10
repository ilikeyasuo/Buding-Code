import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { BotIcon, HashIcon, ServerIcon } from "lucide-react";

import { useOpenBotEnvironments } from "../../state/botProjects";
import { openBotDialog } from "../BotDialog";
import {
  ADDON_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";
import { openChannelDialog } from "./ChannelDialog";
import { sortChannels } from "./channelPresentation";

/** Command palette entries for creating bots/channels and jumping to any open channel. */
export function useOpenBotPaletteItems(): ReadonlyArray<
  CommandPaletteActionItem | CommandPaletteSubmenuItem
> {
  const gt = useGT();
  const navigate = useNavigate();
  const environments = useOpenBotEnvironments();
  if (environments.length === 0) return [];

  const items: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];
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
            ...(channel.title || multiEnv
              ? {
                  description: [channel.title, multiEnv ? environment.label : ""]
                    .filter(Boolean)
                    .join(" · "),
                }
              : {}),
            icon: <HashIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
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
