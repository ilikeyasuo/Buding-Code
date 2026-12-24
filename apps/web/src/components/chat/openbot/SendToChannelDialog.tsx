import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotChannelSummary,
} from "@t3tools/contracts/openbotChannels";
import { editOpenBotMentionDraft } from "@t3tools/shared/openbotMentionDraft";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { HashIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { ChannelAvatar } from "../../channels/ChannelAvatar";
import { updateChannelDraft } from "../../channels/channelDraftStore";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";

/** Append text to a channel's composer draft, preserving any existing draft content. */
function appendTextToChannelDraft(
  environmentId: EnvironmentId,
  channelId: string,
  text: string,
): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const draftKey = JSON.stringify([environmentId, channelId]);
  updateChannelDraft(draftKey, (current) => {
    const existing = current.body.text;
    const separator = existing.length > 0 && !/\s$/u.test(existing) ? "\n\n" : "";
    const combined = `${existing}${separator}${trimmed}`.slice(
      0,
      OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
    );
    return { body: editOpenBotMentionDraft(current.body, combined) };
  });
}

export function SendToChannelDialog({
  environmentId,
  bots,
  channels,
  text,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly channels: ReadonlyArray<OpenBotChannelSummary>;
  readonly text: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(channels[0]?.id ?? null);

  const normalizedQuery = query.trim().toLowerCase();
  const filtered =
    normalizedQuery.length === 0
      ? channels
      : channels.filter(
          (channel) =>
            channel.name.toLowerCase().includes(normalizedQuery) ||
            channel.title.toLowerCase().includes(normalizedQuery),
        );
  const selectedChannel =
    filtered.find((channel) => channel.id === selectedId) ?? filtered[0] ?? null;

  const openChannelWithDraft = (channel: OpenBotChannelSummary) => {
    appendTextToChannelDraft(environmentId, channel.id, text);
    onClose();
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId, channelId: channel.id },
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Send to channel</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Choose an active channel to add this message to its draft and review before sending.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <p className="line-clamp-4 whitespace-pre-wrap wrap-anywhere">{text}</p>
            </div>
            {channels.length > 5 ? (
              <Input
                size="sm"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder={gt`Filter channels…`}
                aria-label={gt`Filter channels`}
              />
            ) : null}
            {filtered.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                <T>No matching channels.</T>
              </p>
            ) : (
              <div
                role="radiogroup"
                aria-label={gt`Choose channel`}
                className="flex max-h-64 flex-col gap-1 overflow-y-auto"
              >
                {filtered.map((channel) => {
                  const selected = selectedChannel?.id === channel.id;
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setSelectedId(channel.id)}
                      onDoubleClick={() => openChannelWithDraft(channel)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                        selected
                          ? "border-primary/50 bg-accent text-foreground"
                          : "border-transparent hover:bg-muted/60",
                      )}
                    >
                      <ChannelAvatar
                        environmentId={environmentId}
                        channel={channel}
                        bots={bots}
                        className="size-7 rounded-lg"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1 truncate font-medium">
                          <HashIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate">{channel.name}</span>
                        </span>
                        {channel.title.trim().length > 0 ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {channel.title}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            disabled={!selectedChannel}
            onClick={() => {
              if (selectedChannel) openChannelWithDraft(selectedChannel);
            }}
          >
            <T>Open in channel</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
