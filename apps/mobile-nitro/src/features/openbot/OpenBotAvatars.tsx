import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX,
  type OpenBotChannel,
} from "@t3tools/contracts/openbotChannels";
import { openBotAvatar } from "@t3tools/shared/openbotAvatar";
import { memberHue } from "@t3tools/shared/openbotChannelPresentation";
import type { ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";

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

const COLLAGE_CELLS = 4;
const COLLAGE_PITCH = 0.34;
const COLLAGE_FACE = 0.63;
const COLLAGE_COUNT = 0.46;

type CollageCell = readonly [x: number, y: number];
const COLLAGE_LEFT = -COLLAGE_PITCH / 2;
const COLLAGE_RIGHT = COLLAGE_PITCH / 2;
const COLLAGE_TOP = -COLLAGE_PITCH / 2;
const COLLAGE_BOTTOM = COLLAGE_PITCH / 2;
const COLLAGE_LAYOUTS: Readonly<Record<number, readonly CollageCell[]>> = {
  2: [
    [COLLAGE_LEFT, 0],
    [COLLAGE_RIGHT, 0],
  ],
  3: [
    [COLLAGE_LEFT, COLLAGE_TOP],
    [COLLAGE_RIGHT, COLLAGE_TOP],
    [0, COLLAGE_BOTTOM],
  ],
  4: [
    [COLLAGE_LEFT, COLLAGE_TOP],
    [COLLAGE_RIGHT, COLLAGE_TOP],
    [COLLAGE_LEFT, COLLAGE_BOTTOM],
    [COLLAGE_RIGHT, COLLAGE_BOTTOM],
  ],
};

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
    <View
      layout={{ width: size, height: size, overflow: "hidden" }}
      style={{ cornerRadius: radius }}
    >
      <RemoteImage url={avatar.body} size={size} cornerRadius={radius} />
      <View layout={{ position: "absolute", left: 0, top: 0 }}>
        <RemoteImage url={avatar.eyes} size={size} cornerRadius={radius} />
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

function HiddenMemberCount(props: {
  readonly count: number;
  readonly size: number;
  readonly cell: CollageCell;
}) {
  const theme = useTheme();
  const disc = Math.round(props.size * COLLAGE_COUNT);
  const [x, y] = props.cell;
  const fontSize = Math.max(8, Math.round(disc * 0.55));
  return (
    <View
      layout={{
        position: "absolute",
        left: props.count >= 10 ? 0 : props.size / 2 + x * props.size - disc / 2,
        width: props.count >= 10 ? props.size : disc,
        top: props.size / 2 + y * props.size - disc / 2,
        alignItems: "center",
      }}
    >
      <View
        layout={{
          minWidth: disc,
          height: disc,
          paddingLeft: 2,
          paddingRight: 2,
          alignItems: "center",
          justifyContent: "center",
        }}
        style={{ background: theme.card, cornerRadius: disc / 2 }}
      >
        <Text fontSize={fontSize} fontWeight="semibold" color={theme.secondary} numberOfLines={1}>
          {`+${props.count}`}
        </Text>
      </View>
    </View>
  );
}

function ChannelMemberCollage(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "members">;
  readonly bots: ReadonlyArray<Look & Pick<OpenBotBot, "name">>;
  readonly size: number;
  readonly radius: number;
}) {
  const theme = useTheme();
  const { size, radius } = props;
  const total = props.channel.members.length;
  const faceCount =
    total <= COLLAGE_CELLS
      ? total
      : total - (COLLAGE_CELLS - 1) >= 10
        ? COLLAGE_CELLS - 2
        : COLLAGE_CELLS - 1;
  const hidden = total - faceCount;
  const single = total === 1;
  const face = single ? Math.round(size * 0.82) : Math.round(size * COLLAGE_FACE);
  const cells = COLLAGE_LAYOUTS[hidden > 0 ? faceCount + 1 : faceCount] ?? [[0, 0]];
  return (
    <View
      layout={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
      style={{ background: theme.subtle, cornerRadius: radius }}
    >
      {total === 0 ? <Icon name="person.2" size={size * 0.5} color={theme.secondary} /> : null}
      {props.channel.members.slice(0, faceCount).map((member, index) => {
        const [x, y] = cells[index] ?? [0, 0];
        return (
          <View
            key={member.agentId}
            layout={{
              position: "absolute",
              left: size / 2 + x * size - face / 2,
              top: size / 2 + y * size - face / 2,
            }}
          >
            <MemberAvatar
              environmentId={props.environmentId}
              bots={props.bots}
              id={member.agentId}
              name={props.bots.find((bot) => bot.id === member.agentId)?.name ?? member.agentId}
              size={face}
            />
          </View>
        );
      })}
      {hidden > 0 ? (
        <HiddenMemberCount count={hidden} size={size} cell={cells[faceCount] ?? [0, 0]} />
      ) : null}
    </View>
  );
}

/** The channel's picture, its icon, or a squircle collage of its members. */
export function ChannelAvatar(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "members" | "icon" | "imageUrl">;
  readonly bots: ReadonlyArray<Look & Pick<OpenBotBot, "name">>;
  readonly size?: number;
}) {
  const size = props.size ?? 36;
  const radius = size * 0.28;
  const { channel } = props;
  const fallback =
    channel.icon && CHANNEL_ICON_SYMBOLS[channel.icon.name] ? (
      <ChannelIconTile name={channel.icon.name} hue={channel.icon.hue} size={size} />
    ) : (
      <ChannelMemberCollage
        environmentId={props.environmentId}
        channel={channel}
        bots={props.bots}
        size={size}
        radius={radius}
      />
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
