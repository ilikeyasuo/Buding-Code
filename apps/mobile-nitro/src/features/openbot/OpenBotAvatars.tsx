import {
  OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX,
  type AssetResource,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannel,
} from "@t3tools/contracts";
import { openBotAvatar } from "@t3tools/shared/openbotAvatar";
import { memberHue } from "@t3tools/shared/openbotChannelPresentation";
import type { ReactNode } from "react";
import { View } from "nitro-ui-renderer";

import { useAssetUrl } from "../../state/assets.ts";
import { Icon } from "../../ui/Icon.tsx";
import { RemoteImage } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";

type Look = Pick<OpenBotBot, "id" | "avatarUrl" | "avatarHue" | "avatarSeed">;

/** OpenBot's channel icon names, drawn with the closest SF Symbol. */
const CHANNEL_ICON_SYMBOLS: Record<string, string> = {
  megaphone: "megaphone",
  chart: "chart.bar.xaxis",
  lifebuoy: "lifepreserver",
  search: "magnifyingglass",
  briefcase: "briefcase",
  code: "chevron.left.forwardslash.chevron.right",
  globe: "globe",
  mail: "envelope",
  calendar: "calendar",
  gift: "gift",
  palette: "paintpalette",
  brain: "brain",
  book: "book",
  sparkles: "sparkles",
  star: "star.fill",
  zap: "bolt.fill",
  shield: "shield",
  store: "storefront",
  workflow: "flowchart",
  card: "creditcard",
};

export const CHANNEL_ICON_NAMES = Object.keys(CHANNEL_ICON_SYMBOLS);

export const hueBackground = (hue: number) => `hsl(${hue}, 55%, 85%)`;
export const hueForeground = (hue: number) => `hsl(${hue}, 45%, 30%)`;
/** A member's name in its color, readable on light and dark screens. */
export const hueName = (hue: number) => `hsl(${hue}, 50%, 50%)`;

export function lookOf(bots: ReadonlyArray<Look>, id: string) {
  const bot = bots.find((candidate) => candidate.id === id);
  const seed = bot?.avatarSeed ?? id;
  return { seed, avatarUrl: bot?.avatarUrl ?? null, hue: bot?.avatarHue ?? memberHue(seed) };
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
  readonly fallback: ReactNode;
}) {
  const resource = pictureResource(props.url);
  const uri = useAssetUrl(resource === null ? null : props.environmentId, resource);
  if (resource === null || uri === null) return <>{props.fallback}</>;
  return <RemoteImage url={uri} size={props.size} cornerRadius={props.radius} />;
}

/** One of OpenBot's channel icons on its color. */
export function ChannelIconTile(props: {
  readonly name: string;
  readonly hue: number;
  readonly size: number;
}) {
  const symbol = CHANNEL_ICON_SYMBOLS[props.name];
  return (
    <View
      layout={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{ background: hueBackground(props.hue), cornerRadius: props.size * 0.28 }}
    >
      {symbol ? (
        <Icon name={symbol} size={props.size * 0.5} color={hueForeground(props.hue)} />
      ) : null}
    </View>
  );
}

/** A custom picture takes priority over the generated face. */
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
  const avatar = openBotAvatar(look.seed, look.hue);
  const generated = (
    <View layout={{ width: size, height: size }}>
      <RemoteImage url={avatar.body} size={size} cornerRadius={0} />
      <View layout={{ position: "absolute", left: 0, top: 0 }}>
        <RemoteImage url={avatar.eyes} size={size} cornerRadius={0} />
      </View>
    </View>
  );
  return (
    <Picture
      environmentId={props.environmentId}
      url={look.avatarUrl}
      size={size}
      radius={radius}
      fallback={generated}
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
  const theme = useTheme();
  const size = props.size ?? 36;
  const radius = size * 0.28;
  const { channel } = props;
  const firstMember = channel.members[0]?.agentId;
  const fallback =
    channel.icon && CHANNEL_ICON_SYMBOLS[channel.icon.name] ? (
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
        layout={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
        style={{ background: theme.subtle, cornerRadius: radius }}
      >
        <Icon name="person.2" size={size * 0.5} color={theme.secondary} />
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
