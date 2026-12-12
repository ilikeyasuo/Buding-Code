import { runAtomCommand, settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_AVATAR_HUES,
  type EnvironmentId,
  type OpenBotAvatarHue,
  type OpenBotAvatarImage,
  type OpenBotBot,
  type OpenBotChannel,
  type OpenBotChannelIcon,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import {
  CHANNEL_ICON_NAMES,
  ChannelAvatar,
  ChannelIconTile,
  hueBackground,
  MemberAvatar,
} from "./OpenBotAvatars.tsx";
import { pickOpenBotPicture } from "./openbotPicture.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

/** OpenBot's default channel color: a new icon starts blue. */
const DEFAULT_CHANNEL_ICON_HUE = 215;
const SECTION = { gap: 12, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 };

function HueRow(props: {
  readonly selected: number | null;
  readonly disabled: boolean;
  readonly onPick: (hue: OpenBotAvatarHue) => void;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {OPENBOT_AVATAR_HUES.map((hue) => (
        <Pressable
          key={hue}
          onPress={() => {
            if (!props.disabled) props.onPick(hue);
          }}
        >
          <View
            layout={{ width: 32, height: 32, borderWidth: 2 }}
            style={{
              background: hueBackground(hue),
              cornerRadius: 16,
              borderColor: props.selected === hue ? theme.primary : "transparent",
            }}
          />
        </Pressable>
      ))}
    </View>
  );
}

function Label(props: { readonly children: string }) {
  const theme = useTheme();
  return (
    <Text fontSize={12} color={theme.secondary}>
      {props.children}
    </Text>
  );
}

/** Asks for a photo and reports a failure; null when cancelled or failed. */
async function choosePicture(failureTitle: string): Promise<OpenBotAvatarImage | null> {
  const picked = await settlePromise(pickOpenBotPicture);
  if (AsyncResult.isSuccess(picked)) return picked.value;
  alert(failureTitle, "");
  return null;
}

/** OpenBot's bot picture: an uploaded image, else the initial on a color the person picks. */
export function BotPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const m = useMessages();
  const { environmentId, bot } = props;
  const [busy, setBusy] = useState(false);
  const failure = m(msg("Could not change the bot's picture."));
  const change = async (patch: {
    readonly avatarImage?: OpenBotAvatarImage | null;
    readonly avatarHue?: OpenBotAvatarHue | null;
  }) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateOpenBotBot, {
      environmentId,
      input: { botId: bot.id, ...patch },
    }).finally(() => setBusy(false));
    reportOpenBotFailure(failure, result, m);
  };
  const upload = async () => {
    const image = await choosePicture(failure);
    if (image) await change({ avatarImage: image });
  };
  return (
    <GroupedSection title={m(msg("Bot picture"))}>
      <View layout={SECTION}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <MemberAvatar
            environmentId={environmentId}
            bots={[bot]}
            id={bot.id}
            name={bot.name}
            size={56}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={bot.avatarUrl ? m(msg("Change image")) : m(msg("Upload image"))}
              disabled={busy}
              onPress={() => void upload()}
            />
            {bot.avatarUrl ? (
              <Button
                compact
                tone="text"
                label={m(msg("Remove"))}
                disabled={busy}
                onPress={() => void change({ avatarImage: null })}
              />
            ) : null}
          </View>
        </View>
        <View
          layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
        >
          <Label>{m(msg("Bot color"))}</Label>
          {bot.avatarHue !== null ? (
            <Button
              compact
              tone="text"
              label={m(msg("Pick a color automatically"))}
              disabled={busy}
              onPress={() => void change({ avatarHue: null })}
            />
          ) : null}
        </View>
        <HueRow
          selected={bot.avatarHue}
          disabled={busy}
          onPick={(hue) => void change({ avatarHue: hue })}
        />
      </View>
    </GroupedSection>
  );
}

/** The channel's picture: an uploaded image, an icon on a color, or its members' faces. */
export function ChannelPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, channel } = props;
  const [busy, setBusy] = useState(false);
  const failure = m(msg("Could not change the channel picture."));
  const hasImage = Boolean(channel.imageUrl);
  const icon = channel.icon && CHANNEL_ICON_NAMES.includes(channel.icon.name) ? channel.icon : null;
  const chosen = hasImage ? null : icon;
  const hue = icon?.hue ?? DEFAULT_CHANNEL_ICON_HUE;

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    await action().finally(() => setBusy(false));
  };
  const changeImage = async (image: OpenBotAvatarImage | null) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.setOpenBotChannelImage, {
      environmentId,
      input: { channelId: channel.id, image },
    });
    return !reportOpenBotFailure(failure, result, m) && result._tag === "Success";
  };
  const changeIcon = async (next: OpenBotChannelIcon | null) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.saveOpenBotChannel, {
      environmentId,
      input: {
        channelId: channel.id,
        draft: {
          name: channel.name,
          title: channel.title,
          instructions: channel.instructions,
          members: channel.members,
          leadAgentId: channel.leadAgentId,
          ...(channel.isolated === undefined ? {} : { isolated: channel.isolated }),
          ...(channel.browser === undefined ? {} : { browser: channel.browser }),
          icon: next,
        },
      },
    });
    if (reportOpenBotFailure(failure, result, m) || result._tag !== "Success") return;
    if (hasImage) await changeImage(null);
  };
  const upload = async () => {
    const image = await choosePicture(failure);
    if (image) await changeImage(image);
  };

  return (
    <GroupedSection title={m(msg("Channel picture"))}>
      <View layout={SECTION}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <ChannelAvatar
            environmentId={environmentId}
            channel={channel}
            bots={props.bots}
            size={56}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={hasImage ? m(msg("Change image")) : m(msg("Upload image"))}
              disabled={busy}
              onPress={() => void run(upload)}
            />
            {hasImage || icon ? (
              <Button
                compact
                tone="text"
                label={m(msg("Show member faces"))}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    if (icon) await changeIcon(null);
                    else await changeImage(null);
                  })
                }
              />
            ) : null}
          </View>
        </View>
        <Label>{m(msg("Icon"))}</Label>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {CHANNEL_ICON_NAMES.map((name) => (
            <Pressable key={name} onPress={() => void run(() => changeIcon({ name, hue }))}>
              <View
                layout={{ padding: 2, borderWidth: 2 }}
                style={{
                  cornerRadius: 12,
                  borderColor: chosen?.name === name ? theme.primary : "transparent",
                }}
              >
                <ChannelIconTile name={name} hue={hue} size={36} />
              </View>
            </Pressable>
          ))}
        </View>
        <Label>{m(msg("Color"))}</Label>
        <HueRow
          selected={chosen?.hue ?? null}
          disabled={busy}
          onPick={(option) =>
            void run(() => changeIcon({ name: icon?.name ?? "star", hue: option }))
          }
        />
        {busy ? <Label>{m(msg("Saving…"))}</Label> : null}
      </View>
    </GroupedSection>
  );
}
