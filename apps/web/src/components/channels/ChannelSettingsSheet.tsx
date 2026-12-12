import {
  type EnvironmentId,
  OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH,
  OPENBOT_CHANNEL_NAME_MAX_LENGTH,
  OPENBOT_CHANNEL_TITLE_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotChannel,
  type OpenBotChannelBrowser,
  type OpenBotChannelDraft,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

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
  const [saved, setSaved] = useState(channel);
  const current = channel.revision >= saved.revision ? channel : saved;
  const [pending, setPending] = useState<ReadonlyArray<Partial<OpenBotChannelDraft>>>([]);
  const [editing, setEditing] = useState<
    Partial<Pick<OpenBotChannelDraft, "name" | "title" | "instructions">>
  >({});
  const draft = draftOf(current);
  for (const patch of pending) Object.assign(draft, patch);
  const members = draft.members.map((member) => member.agentId);
  const memberBots = bots.filter((bot) => members.includes(bot.id));

  // The RPC replaces the whole draft. Serialize blur, member and icon edits against the latest saved revision.
  const saving = useRef<Promise<OpenBotChannel> | null>(null);
  const commit = async (patch: Partial<OpenBotChannelDraft>) => {
    setPending((previous) => [...previous, patch]);
    const previous = saving.current;
    let succeeded = false;
    const write = async () => {
      const prior = await previous;
      const base = prior && prior.revision > current.revision ? prior : current;
      const next = { ...draftOf(base), ...patch };
      const browser = next.browser;
      if (
        browser?.kind == "member" &&
        !next.members.some((member) => member.agentId == browser.agentId)
      ) {
        next.browser = { kind: "none" };
      }
      const result = await save({ environmentId, input: { channelId: channel.id, draft: next } });
      reportChannelFailure(gt`Could not update the channel.`, result);
      setPending((items) => items.filter((item) => item != patch));
      if (result._tag != "Success") return base;
      succeeded = true;
      setSaved(result.value);
      return result.value;
    };
    const request = write();
    saving.current = request;
    await request;
    return succeeded;
  };

  const textField = (key: "name" | "title" | "instructions") => ({
    value: editing[key] ?? draft[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setEditing({ ...editing, [key]: event.target.value });
    },
    onBlur: () => {
      const text = editing[key];
      if (text == undefined) return;
      const value = key == "name" ? text.trim() : text;
      setEditing({});
      if (value == draft[key] || (key == "name" && !value)) return;
      void commit({ [key]: value });
    },
  });

  return (
    <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto px-6 pb-6">
      <ChannelPictureEditor
        environmentId={environmentId}
        channel={current}
        bots={bots}
        onSelectIcon={(icon) => commit({ icon })}
      />
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>
          <T>Name</T>
        </Label>
        <Input id={nameId} {...textField("name")} maxLength={OPENBOT_CHANNEL_NAME_MAX_LENGTH} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={titleId}>
          <T>Title</T>
        </Label>
        <Input
          id={titleId}
          placeholder={gt`What this channel does`}
          {...textField("title")}
          maxLength={OPENBOT_CHANNEL_TITLE_MAX_LENGTH}
        />
      </div>
      <div className="grid gap-1.5">
        <span className="text-sm font-medium">
          <T>Members</T>
        </span>
        <ChannelMembersField
          environmentId={environmentId}
          bots={bots}
          members={members}
          leadAgentId={draft.leadAgentId}
          onChange={(nextMembers, leadAgentId) =>
            void commit({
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
          {...textField("instructions")}
          maxLength={OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH}
          rows={6}
        />
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-0.5">
          <Label htmlFor={isolatedId}>
            <T>Keep memories in this channel</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>
              What bots learn here is saved as channel memories, which their other chats cannot see.
            </T>
          </p>
        </div>
        <Switch
          id={isolatedId}
          checked={draft.isolated === true}
          onCheckedChange={(isolated) => void commit({ isolated })}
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
            if (value && value != browserKey(draft.browser))
              void commit({ browser: browserOf(value) });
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
  );
}
