import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotAvatarHue, OpenBotAvatarImage, OpenBotBot } from "@t3tools/contracts/openbot";
import { T, useGT } from "gt-react";
import { PencilIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { CHANNEL_ICON_HUES, MemberAvatar, tint } from "./ChannelAvatar";
import { reportChannelFailure } from "./ChannelDialog";
import { shrinkPicture, useHueNames } from "./ChannelPictureEditor";

/** OpenBot's avatar editor: an uploaded image, or the bot's initial on a color it picks. */
export function BotPictureEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const gt = useGT();
  const hueNames = useHueNames();
  const { environmentId, bot } = props;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const hasImage = bot.avatarUrl !== null;

  const change = async (
    patch:
      | { readonly avatarHue: OpenBotAvatarHue | null }
      | { readonly avatarImage: OpenBotAvatarImage | null },
  ) => {
    setBusy(true);
    const result = await updateBot({
      environmentId,
      input: { botId: bot.id, ...patch },
    }).finally(() => setBusy(false));
    reportChannelFailure(gt`Could not change the bot's picture.`, result);
  };
  const upload = async (file: File) => {
    const image = await shrinkPicture(file);
    if (image === null) {
      toastManager.add({ type: "error", title: gt`This file is not a picture we can use.` });
      return;
    }
    await change({ avatarImage: image });
  };
  const avatar = (className: string) => (
    <MemberAvatar
      id={bot.id}
      name={bot.name}
      environmentId={environmentId}
      avatarUrl={bot.avatarUrl}
      avatarHue={bot.avatarHue}
      avatarSeed={bot.avatarSeed}
      className={className}
    />
  );

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={gt`Edit bot picture`}
            className="relative w-fit rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        {avatar("size-14 rounded-xl text-xl")}
        <span
          aria-hidden
          className="absolute -end-1 -bottom-1 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground shadow-xs"
        >
          <PencilIcon className="size-3" />
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72">
        <PopoverTitle className="sr-only">
          <T>Bot picture</T>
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
            if (file) void upload(file);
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
                onClick={() => void change({ avatarImage: null })}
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
              avatar("size-10 rounded-xl")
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
              <T>Color</T>
            </span>
            {bot.avatarHue !== null ? (
              <Button
                type="button"
                size="icon-xs"
                variant="outline"
                aria-label={gt`Pick a color automatically`}
                disabled={busy}
                onClick={() => void change({ avatarHue: null })}
              >
                <RotateCcwIcon aria-hidden />
              </Button>
            ) : null}
          </div>
          <div role="group" aria-label={gt`Bot color`} className="flex flex-wrap gap-1.5">
            {CHANNEL_ICON_HUES.map((option) => (
              <button
                key={option}
                type="button"
                aria-label={hueNames[option]}
                aria-pressed={bot.avatarHue === option}
                disabled={busy}
                onClick={() => void change({ avatarHue: option })}
                className={cn(
                  "size-6 rounded-full border-2 border-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-64",
                  bot.avatarHue === option && "border-primary",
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
