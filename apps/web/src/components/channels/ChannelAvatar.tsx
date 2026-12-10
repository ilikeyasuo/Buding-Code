import {
  type EnvironmentId,
  OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX,
  type OpenBotBot,
  type OpenBotChannel,
} from "@t3tools/contracts";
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
import { memberHue, memberInitial } from "./channelPresentation";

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
export const CHANNEL_ICON_HUES = [0, 30, 55, 100, 150, 185, 215, 245, 280, 320] as const;
export const DEFAULT_CHANNEL_ICON_HUE = 215;

export const isChannelIconName = (name: string): name is ChannelIconName =>
  Object.hasOwn(CHANNEL_ICONS, name);

export const tint = (hue: number) => ({
  backgroundColor: `oklch(0.85 0.08 ${hue})`,
  color: `oklch(0.35 0.1 ${hue})`,
});

export function MemberAvatar(props: {
  readonly id: string;
  readonly name: string;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full font-semibold leading-none",
        props.className,
      )}
      style={tint(memberHue(props.id))}
    >
      {memberInitial(props.name)}
    </span>
  );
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
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const attachmentId = channel.imageUrl?.startsWith(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX)
    ? channel.imageUrl.slice(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX.length)
    : null;
  const asset = useAssetUrlState(
    attachmentId === null ? null : props.environmentId,
    attachmentId === null ? null : { _tag: "attachment", attachmentId, disposition: "inline" },
  );
  // Pictures from OpenBot itself use its app's own scheme, which nothing here can load.
  const source = attachmentId === null ? null : asset._tag === "Success" ? asset.url : null;
  const imageUrl = source && source !== failedUrl ? source : null;
  const box = cn("size-10 shrink-0", props.className);
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt=""
        draggable={false}
        className={cn(box, "rounded-xl object-cover")}
        onError={() => setFailedUrl(imageUrl)}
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
