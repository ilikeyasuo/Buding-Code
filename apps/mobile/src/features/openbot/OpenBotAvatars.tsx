import {
  OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX,
  type AssetResource,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannel,
} from "@t3tools/contracts";
import { memberHue, memberInitial } from "@t3tools/shared/openbotChannelPresentation";
import { Image } from "expo-image";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { assetImageSource } from "../../lib/assetImageSource";
import { useAssetUrl } from "../../state/assets";

type Look = Pick<OpenBotBot, "id" | "avatarUrl" | "avatarHue">;

/** OpenBot's channel icon names, drawn with the closest symbol both platforms have. */
const CHANNEL_ICON_SYMBOLS: Record<string, AppSymbolName> = {
  megaphone: "bell.badge",
  chart: "chart.bar.xaxis",
  lifebuoy: "stethoscope",
  search: "magnifyingglass",
  briefcase: "archivebox",
  code: "chevron.left.forwardslash.chevron.right",
  globe: "globe",
  mail: "envelope.badge",
  calendar: "calendar.badge.clock",
  gift: "tag",
  palette: "paintbrush",
  brain: "brain",
  book: "doc.text",
  sparkles: "star",
  star: "star.fill",
  zap: "bolt.circle",
  shield: "exclamationmark.shield",
  store: "house",
  workflow: "flowchart",
  card: "ticket",
};

export const CHANNEL_ICON_NAMES = Object.keys(CHANNEL_ICON_SYMBOLS);

/** One of OpenBot's channel icons on its color. */
export function ChannelIconTile(props: {
  readonly name: string;
  readonly hue: number;
  readonly size: number;
}) {
  const symbol = CHANNEL_ICON_SYMBOLS[props.name];
  return (
    <View
      style={{
        width: props.size,
        height: props.size,
        borderRadius: props.size * 0.28,
        backgroundColor: hueBackground(props.hue),
      }}
      className="items-center justify-center"
    >
      {symbol ? (
        <SymbolView name={symbol} size={props.size * 0.5} tintColor={hueForeground(props.hue)} />
      ) : null}
    </View>
  );
}

export const hueBackground = (hue: number) => `hsl(${hue}, 55%, 85%)`;
export const hueForeground = (hue: number) => `hsl(${hue}, 45%, 30%)`;
/** A member's name in its color, readable on light and dark screens. */
export const hueName = (hue: number) => `hsl(${hue}, 50%, 50%)`;

export function lookOf(bots: ReadonlyArray<Look>, id: string) {
  const bot = bots.find((candidate) => candidate.id === id);
  return { avatarUrl: bot?.avatarUrl ?? null, hue: bot?.avatarHue ?? memberHue(id) };
}

/** The attachment behind a picture OpenBot stored as `t3-attachment:<id>`. */
function pictureResource(url: string | null | undefined): AssetResource | null {
  if (!url?.startsWith(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX)) return null;
  return {
    _tag: "attachment",
    attachmentId: url.slice(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX.length),
    disposition: "inline",
  };
}

function Picture(props: {
  readonly environmentId: EnvironmentId;
  readonly url: string | null | undefined;
  readonly size: number;
  readonly radius: number;
  readonly fallback: React.ReactNode;
}) {
  const resource = pictureResource(props.url);
  const uri = useAssetUrl(resource === null ? null : props.environmentId, resource);
  const [failed, setFailed] = useState<string | null>(null);
  if (resource === null || uri === null || failed === uri) return props.fallback;
  return (
    <Image
      source={assetImageSource(props.environmentId, resource, uri)}
      style={{ width: props.size, height: props.size, borderRadius: props.radius }}
      contentFit="cover"
      accessibilityIgnoresInvertColors
      onError={() => setFailed(uri)}
    />
  );
}

/** The picture a bot was given, else its initial on its color. */
export function MemberAvatar(props: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Look>;
  readonly id: string;
  readonly name: string;
  readonly size?: number;
  readonly square?: boolean;
}) {
  const size = props.size ?? 30;
  const radius = props.square ? size * 0.25 : size / 2;
  const look = lookOf(props.bots, props.id);
  const initial = (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: hueBackground(look.hue),
      }}
      className="items-center justify-center"
    >
      <Text
        className="font-t3-semibold"
        style={{ color: hueForeground(look.hue), fontSize: Math.max(8, size * 0.45) }}
      >
        {memberInitial(props.name)}
      </Text>
    </View>
  );
  return (
    <Picture
      environmentId={props.environmentId}
      url={look.avatarUrl}
      size={size}
      radius={radius}
      fallback={initial}
    />
  );
}

/** The channel's picture, its icon, or its first member's face. */
export function ChannelAvatar(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "members" | "icon" | "imageUrl">;
  readonly bots: ReadonlyArray<Look & Pick<OpenBotBot, "name">>;
  readonly size?: number;
}) {
  const size = props.size ?? 36;
  const radius = size * 0.28;
  const { channel } = props;
  const symbol = channel.icon ? CHANNEL_ICON_SYMBOLS[channel.icon.name] : undefined;
  const firstMember = channel.members[0]?.agentId;
  const fallback =
    channel.icon && symbol ? (
      <ChannelIconTile name={channel.icon.name} hue={channel.icon.hue} size={size} />
    ) : firstMember ? (
      <MemberAvatar
        environmentId={props.environmentId}
        bots={props.bots}
        id={firstMember}
        name={props.bots.find((bot) => bot.id === firstMember)?.name ?? firstMember}
        size={size}
        square
      />
    ) : (
      <View
        style={{ width: size, height: size, borderRadius: radius }}
        className="items-center justify-center bg-subtle"
      >
        <SymbolView
          name="person.2"
          size={size * 0.5}
          tintColorClassName="accent-foreground-muted"
        />
      </View>
    );
  return (
    <Picture
      environmentId={props.environmentId}
      url={channel.imageUrl}
      size={size}
      radius={radius}
      fallback={fallback}
    />
  );
}
