import type {
  EnvironmentId,
  OpenBotBot,
  OpenBotChannel,
  OpenBotChannelIcon,
  OpenBotChannelImageInput,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PencilIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import {
  CHANNEL_ICON_HUES,
  CHANNEL_ICON_NAMES,
  type ChannelIconName,
  ChannelAvatar,
  ChannelIconTile,
  DEFAULT_CHANNEL_ICON_HUE,
  isChannelIconName,
  tint,
} from "./ChannelAvatar";
import { draftOf, reportChannelFailure } from "./ChannelDialog";

const PICTURE_EDGE = 512;

/** Shrinks a picked picture to an avatar's size before it goes over the socket. */
async function shrinkPicture(
  file: File,
): Promise<NonNullable<OpenBotChannelImageInput["image"]> | null> {
  // A file the browser cannot decode is not a picture; say so instead of failing silently.
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (bitmap === null) return null;
  const scale = Math.min(1, PICTURE_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.9),
  );
  if (blob === null) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return {
    mimeType: blob.type === "image/webp" ? "image/webp" : "image/png",
    base64: btoa(binary),
  };
}

function useHueNames(): Record<(typeof CHANNEL_ICON_HUES)[number], string> {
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

function useIconNames(): Record<ChannelIconName, string> {
  const gt = useGT();
  return {
    megaphone: gt`Megaphone`,
    chart: gt`Chart`,
    lifebuoy: gt`Lifebuoy`,
    search: gt`Magnifier`,
    briefcase: gt`Briefcase`,
    code: gt`Code`,
    globe: gt`Globe`,
    mail: gt`Mail`,
    calendar: gt`Calendar`,
    gift: gt`Gift`,
    palette: gt`Palette`,
    brain: gt`Brain`,
    book: gt`Book`,
    sparkles: gt`Lightbulb`,
    star: gt`Star`,
    zap: gt`Lightning`,
    shield: gt`Shield`,
    store: gt`Store`,
    workflow: gt`Workflow`,
    card: gt`Card`,
  };
}

/** The channel's picture: an uploaded image, an icon on a color, or its members' faces. */
export function ChannelPictureEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const hueNames = useHueNames();
  const iconNames = useIconNames();
  const { environmentId, channel } = props;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const save = useAtomCommand(serverEnvironment.saveOpenBotChannel, { reportFailure: false });
  const setImage = useAtomCommand(serverEnvironment.setOpenBotChannelImage, {
    reportFailure: false,
  });
  const hasImage = Boolean(channel.imageUrl);
  const icon = channel.icon && isChannelIconName(channel.icon.name) ? channel.icon : null;
  const chosen = hasImage ? null : icon;
  const hue = icon?.hue ?? DEFAULT_CHANNEL_ICON_HUE;

  const changeImage = async (image: OpenBotChannelImageInput["image"]) => {
    const result = await setImage({ environmentId, input: { channelId: channel.id, image } });
    reportChannelFailure(gt`Could not change the channel picture.`, result);
    return result._tag === "Success";
  };
  const changeIcon = async (next: OpenBotChannelIcon | null) => {
    const result = await save({
      environmentId,
      input: { channelId: channel.id, draft: { ...draftOf(channel), icon: next } },
    });
    reportChannelFailure(gt`Could not change the channel picture.`, result);
    if (result._tag === "Success" && hasImage) await changeImage(null);
  };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action().finally(() => setBusy(false));
  };
  const upload = async (file: File) => {
    const image = await shrinkPicture(file);
    if (image === null) {
      toastManager.add({ type: "error", title: gt`This file is not a picture we can use.` });
      return;
    }
    await changeImage(image);
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={gt`Edit channel picture`}
            className="relative w-fit rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <ChannelAvatar
          environmentId={environmentId}
          channel={channel}
          bots={props.bots}
          className="size-14"
        />
        <span
          aria-hidden
          className="absolute -end-1 -bottom-1 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground shadow-xs"
        >
          <PencilIcon className="size-3" />
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72">
        <PopoverTitle className="sr-only">
          <T>Channel picture</T>
        </PopoverTitle>
        <input
          ref={fileInputRef}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/gif,image/webp"
          aria-label={gt`Picture to upload`}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void run(() => upload(file));
          }}
        />
        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              <T>Image</T>
            </span>
            {hasImage ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void run(() => changeImage(null))}
              >
                <T>Remove</T>
              </Button>
            ) : null}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-3 rounded-lg border border-dashed p-2 text-start text-sm hover:bg-accent disabled:opacity-64"
          >
            {hasImage ? (
              <ChannelAvatar
                environmentId={environmentId}
                channel={channel}
                bots={props.bots}
                className="size-10"
              />
            ) : (
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                <PlusIcon aria-hidden className="size-4" />
              </span>
            )}
            <span className="grid gap-0.5">
              <span className="font-medium">
                {hasImage ? <T>Change image</T> : <T>Upload image</T>}
              </span>
              <span className="text-xs text-muted-foreground">
                <T>PNG, JPEG, GIF or WebP</T>
              </span>
            </span>
          </button>
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <span className="text-xs font-medium text-muted-foreground">
              <T>Icon</T>
            </span>
            {hasImage || icon ? (
              <Button
                type="button"
                size="icon-xs"
                variant="outline"
                aria-label={gt`Show member faces`}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (icon) await changeIcon(null);
                    else await changeImage(null);
                  })
                }
              >
                <RotateCcwIcon aria-hidden />
              </Button>
            ) : null}
          </div>
          <div role="group" aria-label={gt`Icons`} className="grid grid-cols-5 gap-1.5">
            {CHANNEL_ICON_NAMES.map((name) => (
              <button
                key={name}
                type="button"
                aria-label={iconNames[name]}
                aria-pressed={chosen?.name === name}
                disabled={busy}
                onClick={() => void run(() => changeIcon({ name, hue }))}
                className={cn(
                  "rounded-xl p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-64",
                  chosen?.name === name && "ring-2 ring-primary ring-inset",
                )}
              >
                <ChannelIconTile name={name} hue={hue} className="size-10" />
              </button>
            ))}
          </div>
          <span className="border-t pt-3 text-xs font-medium text-muted-foreground">
            <T>Color</T>
          </span>
          <div role="group" aria-label={gt`Channel color`} className="flex flex-wrap gap-1.5">
            {CHANNEL_ICON_HUES.map((option) => (
              <button
                key={option}
                type="button"
                aria-label={hueNames[option]}
                aria-pressed={chosen?.hue === option}
                disabled={busy}
                onClick={() =>
                  void run(() => changeIcon({ name: icon?.name ?? "star", hue: option }))
                }
                className={cn(
                  "size-6 rounded-full border-2 border-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-64",
                  chosen?.hue === option && "border-primary",
                )}
                style={{ backgroundColor: tint(option).backgroundColor }}
              />
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
