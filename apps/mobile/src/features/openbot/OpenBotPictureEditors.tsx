import {
  OPENBOT_AVATAR_HUES,
  type EnvironmentId,
  type OpenBotAvatarHue,
  type OpenBotAvatarImage,
  type OpenBotBot,
  type OpenBotChannel,
  type OpenBotChannelIcon,
} from "@t3tools/contracts";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  CHANNEL_ICON_NAMES,
  ChannelAvatar,
  ChannelIconTile,
  hueBackground,
  MemberAvatar,
} from "./OpenBotAvatars";
import { pickOpenBotPicture } from "./openbotPicture";
import { reportOpenBotFailure } from "./openbotHelpers";

/** OpenBot's default channel color: a new icon starts blue. */
const DEFAULT_CHANNEL_ICON_HUE = 215;

function useHueNames(): Record<OpenBotAvatarHue, string> {
  const gt = useGT();
  return {
    0: gt`Red`,
    30: gt`Orange`,
    55: gt`Yellow`,
    100: gt`Lime`,
    150: gt`Green`,
    185: gt`Cyan`,
    215: gt`Blue`,
    245: gt`Indigo`,
    280: gt`Violet`,
    320: gt`Magenta`,
  };
}

function HueRow(props: {
  readonly selected: number | null;
  readonly disabled: boolean;
  readonly onPick: (hue: OpenBotAvatarHue) => void;
}) {
  const names = useHueNames();
  return (
    <View className="flex-row flex-wrap gap-2">
      {OPENBOT_AVATAR_HUES.map((hue) => (
        <Pressable
          key={hue}
          accessibilityRole="button"
          accessibilityLabel={names[hue]}
          accessibilityState={{ selected: props.selected === hue, disabled: props.disabled }}
          disabled={props.disabled}
          onPress={() => props.onPick(hue)}
          className={cn(
            "size-8 rounded-full border-2",
            props.selected === hue ? "border-primary" : "border-transparent",
          )}
          style={{ backgroundColor: hueBackground(hue) }}
        />
      ))}
    </View>
  );
}

/** Asks for a photo and reports a failure; null when cancelled or failed. */
async function choosePicture(failureTitle: string): Promise<OpenBotAvatarImage | null> {
  const picked = await settlePromise(pickOpenBotPicture);
  if (AsyncResult.isSuccess(picked)) return picked.value;
  Dialog.alert(failureTitle);
  return null;
}

/** OpenBot's bot picture: an uploaded image, else the initial on a color the person picks. */
export function BotPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const gt = useGT();
  const { environmentId, bot } = props;
  const update = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const failure = gt`Could not change the bot's picture.`;
  const change = async (patch: {
    readonly avatarImage?: OpenBotAvatarImage | null;
    readonly avatarHue?: OpenBotAvatarHue | null;
  }) => {
    setBusy(true);
    const result = await update({ environmentId, input: { botId: bot.id, ...patch } }).finally(() =>
      setBusy(false),
    );
    reportOpenBotFailure(failure, result);
  };
  const upload = async () => {
    const image = await choosePicture(failure);
    if (image) await change({ avatarImage: image });
  };
  return (
    <SettingsSection title={gt`Bot picture`}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center gap-3">
          <MemberAvatar
            environmentId={environmentId}
            bots={[bot]}
            id={bot.id}
            name={bot.name}
            size={56}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={bot.avatarUrl ? gt`Change image` : gt`Upload image`}
              disabled={busy}
              onPress={() => void upload()}
            />
            {bot.avatarUrl ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Remove`}
                disabled={busy}
                onPress={() => void change({ avatarImage: null })}
              />
            ) : null}
          </View>
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-muted">
            <T>Bot color</T>
          </Text>
          {bot.avatarHue !== null ? (
            <Button
              size="compact"
              tone="text"
              label={gt`Pick a color automatically`}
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
    </SettingsSection>
  );
}

/** The channel's picture: an uploaded image, an icon on a color, or its members' faces. */
export function ChannelPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const { environmentId, channel } = props;
  const setImage = useAtomCommand(serverEnvironment.setOpenBotChannelImage, {
    reportFailure: false,
  });
  const save = useAtomCommand(serverEnvironment.saveOpenBotChannel, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const failure = gt`Could not change the channel picture.`;
  const hasImage = Boolean(channel.imageUrl);
  const icon = channel.icon && CHANNEL_ICON_NAMES.includes(channel.icon.name) ? channel.icon : null;
  const chosen = hasImage ? null : icon;
  const hue = icon?.hue ?? DEFAULT_CHANNEL_ICON_HUE;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action().finally(() => setBusy(false));
  };
  const changeImage = async (image: OpenBotAvatarImage | null) => {
    const result = await setImage({ environmentId, input: { channelId: channel.id, image } });
    return !reportOpenBotFailure(failure, result) && result._tag === "Success";
  };
  const changeIcon = async (next: OpenBotChannelIcon | null) => {
    const result = await save({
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
    if (reportOpenBotFailure(failure, result) || result._tag !== "Success") return;
    if (hasImage) await changeImage(null);
  };
  const upload = async () => {
    const image = await choosePicture(failure);
    if (image) await changeImage(image);
  };

  return (
    <SettingsSection title={gt`Channel picture`}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center gap-3">
          <ChannelAvatar
            environmentId={environmentId}
            channel={channel}
            bots={props.bots}
            size={56}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={hasImage ? gt`Change image` : gt`Upload image`}
              disabled={busy}
              onPress={() => void run(upload)}
            />
            {hasImage || icon ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Show member faces`}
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
        <Text className="text-xs text-foreground-muted">
          <T>Icon</T>
        </Text>
        <View className="flex-row flex-wrap gap-1.5">
          {CHANNEL_ICON_NAMES.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityState={{ selected: chosen?.name === name, disabled: busy }}
              disabled={busy}
              onPress={() => void run(() => changeIcon({ name, hue }))}
              className={cn(
                "rounded-xl border-2 p-0.5",
                chosen?.name === name ? "border-primary" : "border-transparent",
              )}
            >
              <ChannelIconTile name={name} hue={hue} size={36} />
            </Pressable>
          ))}
        </View>
        <Text className="text-xs text-foreground-muted">
          <T>Color</T>
        </Text>
        <HueRow
          selected={chosen?.hue ?? null}
          disabled={busy}
          onPick={(option) =>
            void run(() => changeIcon({ name: icon?.name ?? "star", hue: option }))
          }
        />
        {busy ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="clock" size={12} tintColorClassName="accent-foreground-muted" />
            <Text className="text-xs text-foreground-muted">
              <T>Saving…</T>
            </Text>
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}
