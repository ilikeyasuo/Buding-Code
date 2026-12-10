import {
  type EnvironmentId,
  OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH,
  OPENBOT_CHANNEL_NAME_MAX_LENGTH,
  OPENBOT_CHANNEL_TITLE_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotChannel,
  type OpenBotChannelBrowser,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  ChannelMembersField,
  draftOf,
  reportChannelFailure,
  useChannelLifecycle,
} from "./ChannelDialog";
import { ChannelContextActions } from "./ChannelContextActions";
import { ChannelFolders } from "./ChannelFolders";
import { ChannelMemories } from "./ChannelMemories";
import { ChannelPictureEditor } from "./ChannelPictureEditor";
import { ChannelRoutines } from "./ChannelRoutines";
import { closeChannelSettings } from "./channelSettingsStore";

const browserKey = (browser: OpenBotChannelBrowser | undefined) =>
  browser === undefined || browser.kind === "members"
    ? "members"
    : browser.kind === "none"
      ? "none"
      : `member:${browser.agentId}`;

const browserOf = (key: string): OpenBotChannelBrowser =>
  key === "none"
    ? { kind: "none" }
    : key.startsWith("member:")
      ? { kind: "member", agentId: key.slice("member:".length) }
      : { kind: "members" };

/** The channel's settings beside its conversation, as OpenBot's channel panel. */
export function ChannelSettingsSheet(props: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => {
        if (!open) closeChannelSettings();
      }}
    >
      <SheetPopup side="right" className="w-[min(88vw,26rem)]">
        <SheetHeader>
          <SheetTitle>
            <T>Channel settings</T>
          </SheetTitle>
          <SheetDescription>{props.channel.name}</SheetDescription>
        </SheetHeader>
        {props.open ? (
          <ChannelSettingsForm
            key={props.channel.id}
            environmentId={props.environmentId}
            channel={props.channel}
            bots={props.bots}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

function ChannelSettingsForm(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const { environmentId, channel, bots } = props;
  const nameId = useId();
  const titleId = useId();
  const instructionsId = useId();
  const isolatedId = useId();
  const save = useAtomCommand(serverEnvironment.saveOpenBotChannel, { reportFailure: false });
  const lifecycle = useChannelLifecycle();
  // The picture editor saves the icon on its own, so the form always carries the saved one.
  const [{ icon: _icon, ...fields }, setDraft] = useState(() => draftOf(channel));
  const draft = { ...fields, ...(channel.icon !== undefined ? { icon: channel.icon } : {}) };
  const [busy, setBusy] = useState(false);
  const members = draft.members.map((member) => member.agentId);
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(channel));
  const canSave = !busy && changed && draft.name.trim().length > 0;
  const memberBots = bots.filter((bot) => members.includes(bot.id));

  const submit = async () => {
    if (!canSave) return;
    setBusy(true);
    const result = await save({
      environmentId,
      input: {
        channelId: channel.id,
        draft: { ...draft, name: draft.name.trim(), title: draft.title.trim() },
      },
    }).finally(() => setBusy(false));
    reportChannelFailure(gt`Could not update the channel.`, result);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto px-6 pb-6">
        <ChannelPictureEditor environmentId={environmentId} channel={channel} bots={bots} />
        <div className="grid gap-1.5">
          <Label htmlFor={nameId}>
            <T>Name</T>
          </Label>
          <Input
            id={nameId}
            value={draft.name}
            maxLength={OPENBOT_CHANNEL_NAME_MAX_LENGTH}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={titleId}>
            <T>Title</T>
          </Label>
          <Input
            id={titleId}
            placeholder={gt`What this channel does`}
            value={draft.title}
            maxLength={OPENBOT_CHANNEL_TITLE_MAX_LENGTH}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">
            <T>Members</T>
          </span>
          <ChannelMembersField
            bots={bots}
            members={members}
            leadAgentId={draft.leadAgentId}
            onChange={(nextMembers, leadAgentId) =>
              setDraft({
                ...draft,
                members: nextMembers.map((agentId) => ({ agentId })),
                leadAgentId,
              })
            }
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={instructionsId}>
            <T>Instructions</T>
          </Label>
          <Textarea
            id={instructionsId}
            placeholder={gt`What work is this channel responsible for?`}
            value={draft.instructions}
            maxLength={OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH}
            rows={6}
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="grid gap-0.5">
            <Label htmlFor={isolatedId}>
              <T>Keep memories in this channel</T>
            </Label>
            <p className="text-xs text-muted-foreground">
              <T>
                What bots learn here is saved as channel memories, which their other chats cannot
                see.
              </T>
            </p>
          </div>
          <Switch
            id={isolatedId}
            checked={draft.isolated === true}
            onCheckedChange={(isolated) => setDraft({ ...draft, isolated })}
          />
        </div>
        <ChannelFolders environmentId={environmentId} channel={channel} />
        <ChannelMemories environmentId={environmentId} channel={channel} />
        <ChannelRoutines environmentId={environmentId} channel={channel} />
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">
            <T>Browser</T>
          </span>
          <Select
            value={browserKey(draft.browser)}
            onValueChange={(value) => {
              if (value) setDraft({ ...draft, browser: browserOf(value) });
            }}
          >
            <SelectTrigger size="sm" className="w-44" aria-label={gt`Who may use the browser`}>
              <SelectValue>
                {(value: string) =>
                  value === "members"
                    ? gt`Every member`
                    : value === "none"
                      ? gt`Nobody`
                      : (bots.find((bot) => `member:${bot.id}` === value)?.name ?? value)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="members">
                <T>Every member</T>
              </SelectItem>
              <SelectItem value="none">
                <T>Nobody</T>
              </SelectItem>
              {memberBots.map((bot) => (
                <SelectItem key={bot.id} value={`member:${bot.id}`}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {channel.archived ? null : (
          <ChannelContextActions environmentId={environmentId} channel={channel} />
        )}
        <div className="grid gap-2 border-t pt-5">
          <Button
            type="button"
            variant="destructive-outline"
            onClick={() => void lifecycle.archive(environmentId, channel)}
          >
            <Trash2Icon aria-hidden />
            <T>Delete channel</T>
          </Button>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t px-6 py-3">
        <Button
          type="button"
          variant="outline"
          disabled={busy || !changed}
          onClick={() => setDraft(draftOf(channel))}
        >
          <T>Discard</T>
        </Button>
        <Button type="submit" disabled={!canSave}>
          <T>Save</T>
        </Button>
      </div>
    </form>
  );
}
