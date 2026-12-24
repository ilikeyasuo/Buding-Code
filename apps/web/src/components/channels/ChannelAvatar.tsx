import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OPENBOT_AVATAR_HUES, type OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX,
  type OpenBotChannel,
} from "@t3tools/contracts/openbotChannels";
import {
  BookOpenIcon,
  BrainIcon,
  BriefcaseBusinessIcon,
  CalendarClockIcon,
  ChartAreaIcon,
  CodeIcon,
  CreditCardIcon,
  GiftIcon,
  GlobeIcon,
  LifeBuoyIcon,
  LightbulbIcon,
  MailIcon,
  MegaphoneIcon,
  PaletteIcon,
  SearchIcon,
  ShieldCheckIcon,
  StarIcon,
  StoreIcon,
  UsersRoundIcon,
  WorkflowIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { cn } from "../../lib/utils";
import { openBotAvatar } from "@t3tools/shared/openbotAvatar";

/** OpenBot's channel icon names, so a channel picked there keeps its picture here. */
const CHANNEL_ICONS = {
  megaphone: MegaphoneIcon,
  chart: ChartAreaIcon,
  lifebuoy: LifeBuoyIcon,
  search: SearchIcon,
  briefcase: BriefcaseBusinessIcon,
  code: CodeIcon,
  globe: GlobeIcon,
  mail: MailIcon,
  calendar: CalendarClockIcon,
  gift: GiftIcon,
  palette: PaletteIcon,
  brain: BrainIcon,
  book: BookOpenIcon,
  sparkles: LightbulbIcon,
  star: StarIcon,
  zap: ZapIcon,
  shield: ShieldCheckIcon,
  store: StoreIcon,
  workflow: WorkflowIcon,
  card: CreditCardIcon,
} as const;
export type ChannelIconName = keyof typeof CHANNEL_ICONS;
export const CHANNEL_ICON_NAMES = Object.keys(CHANNEL_ICONS) as ChannelIconName[];
/** OpenBot's avatar hues; a new icon starts blue. */
export const CHANNEL_ICON_HUES = OPENBOT_AVATAR_HUES;
export const DEFAULT_CHANNEL_ICON_HUE = 215;

export const isChannelIconName = (name: string): name is ChannelIconName =>
  Object.hasOwn(CHANNEL_ICONS, name);

export const tint = (hue: number) => ({
  backgroundColor: `oklch(0.85 0.08 ${hue})`,
  color: `oklch(0.35 0.1 ${hue})`,
});

/** What MemberAvatar needs to draw bot `id` as it was set up. */
export const botLook = (
  environmentId: EnvironmentId,
  bots: ReadonlyArray<Pick<OpenBotBot, "id" | "avatarUrl" | "avatarHue" | "avatarSeed">>,
  id: string,
) => {
  const bot = bots.find((candidate) => candidate.id === id);
  return {
    environmentId,
    avatarSeed: bot?.avatarSeed,
    avatarUrl: bot?.avatarUrl,
    avatarHue: bot?.avatarHue,
  };
};

/** A custom picture takes priority over the generated face. */
export function MemberAvatar(props: {
  readonly id: string;
  readonly name: string;
  readonly environmentId?: EnvironmentId | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly avatarSeed?: string | undefined;
  readonly avatarHue?: OpenBotBot["avatarHue"] | undefined;
  readonly className?: string;
}) {
  const imageUrl = useAttachmentPicture(props.environmentId ?? null, props.avatarUrl ?? null);
  const box = cn("shrink-0 rounded-full", props.className);
  if (imageUrl.url) {
    return (
      <img
        src={imageUrl.url}
        alt=""
        aria-hidden
        draggable={false}
        className={cn(box, "object-cover")}
        onError={imageUrl.failed}
      />
    );
  }
  const avatar = openBotAvatar(props.avatarSeed ?? props.id, props.avatarHue);
  return (
    <span aria-hidden className={cn("relative inline-block shrink-0", props.className)}>
      <img className="absolute inset-0 size-full" src={avatar.body} alt="" draggable={false} />
      <img className="absolute inset-0 size-full" src={avatar.eyes} alt="" draggable={false} />
    </span>
  );
}

/** Loads a picture stored as a T3 attachment; OpenBot's own app urls load nowhere here. */
function useAttachmentPicture(environmentId: EnvironmentId | null, url: string | null) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const attachmentId =
    environmentId !== null && url?.startsWith(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX)
      ? url.slice(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX.length)
      : null;
  const asset = useAssetUrlState(
    attachmentId === null ? null : environmentId,
    attachmentId === null ? null : { _tag: "attachment", attachmentId, disposition: "inline" },
  );
  const source = attachmentId === null ? null : asset._tag === "Success" ? asset.url : null;
  return {
    url: source && source !== failedUrl ? source : null,
    failed: () => setFailedUrl(source),
  };
}

export function ChannelIconTile(props: {
  readonly name: ChannelIconName;
  readonly hue: number;
  readonly className?: string;
}) {
  const Glyph = CHANNEL_ICONS[props.name];
  return (
    <span
      aria-hidden
      className={cn("grid shrink-0 place-items-center rounded-xl", props.className)}
      style={tint(props.hue)}
    >
      <Glyph className="size-1/2" />
    </span>
  );
}

/** The channel's picture, its icon, or up to four member faces. */
export function ChannelAvatar(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "members" | "icon" | "imageUrl">;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly className?: string;
}) {
  const { channel, bots } = props;
  const picture = useAttachmentPicture(props.environmentId, channel.imageUrl ?? null);
  const imageUrl = picture.url;
  const box = cn("size-10 shrink-0", props.className);
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt=""
        draggable={false}
        className={cn(box, "rounded-xl object-cover")}
        onError={picture.failed}
      />
    );
  }
  if (channel.icon && isChannelIconName(channel.icon.name)) {
    return <ChannelIconTile name={channel.icon.name} hue={channel.icon.hue} className={box} />;
  }
  const members = [...new Set(channel.members.map((member) => member.agentId))];
  if (members.length === 0) {
    return (
      <span
        aria-hidden
        className={cn(box, "grid place-items-center rounded-xl bg-muted text-muted-foreground")}
      >
        <UsersRoundIcon className="size-1/2" />
      </span>
    );
  }
  const shown = members.length > 4 ? members.slice(0, 3) : members;
  const hidden = members.length - shown.length;
  return (
    <span aria-hidden className={cn(box, "grid grid-cols-2 grid-rows-2 gap-px p-px")}>
      {shown.map((id, index) => (
        <MemberAvatar
          key={id}
          id={id}
          name={bots.find((bot) => bot.id === id)?.name ?? id}
          {...botLook(props.environmentId, bots, id)}
          className={cn(
            "size-full text-3xs",
            members.length === 1 && "col-span-2 row-span-2 text-sm",
            members.length === 2 && index === 1 && "col-start-2 row-start-2",
          )}
        />
      ))}
      {hidden > 0 ? (
        <span className="grid size-full place-items-center rounded-full bg-muted text-3xs text-muted-foreground">
          +{hidden}
        </span>
      ) : null}
    </span>
  );
}
