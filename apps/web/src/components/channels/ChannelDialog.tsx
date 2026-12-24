import { clearChannelDraft } from "./channelDraftStore";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH,
  OPENBOT_CHANNEL_NAME_MAX_LENGTH,
  OPENBOT_CHANNEL_TITLE_MAX_LENGTH,
  type OpenBotChannel,
  type OpenBotChannelDraft,
} from "@t3tools/contracts/openbotChannels";
import { useNavigate, useRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg, T, useGT, Var } from "gt-react";
import { CrownIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { create } from "zustand";

import { requestConfirmDialog } from "../../confirmDialog";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { channelItemKey, useBotsSidebarStore } from "../sidebar/botsSidebarStore";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { MemberAvatar } from "./ChannelAvatar";

export function reportChannelFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  void getMessages().then((m) =>
    toastManager.add({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : m(msg("The channel request failed.")),
    }),
  );
}

/** The bots a channel on this environment can take as members. */
export function useEnvironmentBots(environmentId: EnvironmentId): ReadonlyArray<OpenBotBot> {
  const environment = useOpenBotEnvironments().find(
    (entry) => entry.environmentId === environmentId,
  );
  return environment ? (AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? []) : [];
}

export const draftOf = (channel: OpenBotChannel): OpenBotChannelDraft => ({
  name: channel.name,
  title: channel.title,
  instructions: channel.instructions,
  members: channel.members,
  leadAgentId: channel.leadAgentId,
  ...(channel.isolated !== undefined ? { isolated: channel.isolated } : {}),
  ...(channel.browser !== undefined ? { browser: channel.browser } : {}),
  ...(channel.icon !== undefined ? { icon: channel.icon } : {}),
});

/** A deleted channel stays in Deleted channels until it is restored or removed for good. */
export function useChannelLifecycle() {
  const gt = useGT();
  const router = useRouter();
  const archive = useAtomCommand(serverEnvironment.archiveOpenBotChannel, { reportFailure: false });
  const restore = useAtomCommand(serverEnvironment.restoreOpenBotChannel, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteOpenBotChannel, { reportFailure: false });
  return {
    archive: async (environmentId: EnvironmentId, channel: { id: string; name: string }) => {
      const message = `${gt`Delete ${{ channel: channel.name }}?`}\n${gt`It moves to Deleted channels, where you can restore it.`}`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
      const result = await archive({ environmentId, input: { channelId: channel.id } });
      reportChannelFailure(gt`Could not delete the channel.`, result);
    },
    restore: async (environmentId: EnvironmentId, channel: { id: string }) => {
      const result = await restore({ environmentId, input: { channelId: channel.id } });
      reportChannelFailure(gt`Could not restore the channel.`, result);
    },
    removeForever: async (environmentId: EnvironmentId, channel: { id: string; name: string }) => {
      const message = `${gt`Delete ${{ channel: channel.name }} for good?`}\n${gt`Its messages and files are removed. This cannot be undone.`}`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
      const result = await remove({ environmentId, input: { channelId: channel.id } });
      if (result._tag == "Success") {
        clearChannelDraft(environmentId, channel.id);
        const deleted = channelItemKey(environmentId, channel.id);
        useBotsSidebarStore.getState().removeChannels((key) => key === deleted);
        const params = router.state.matches.at(-1)?.params;
        if (
          params &&
          "channelId" in params &&
          params.environmentId == environmentId &&
          params.channelId == channel.id
        ) {
          await router.navigate({ to: "/" });
        }
        return;
      }
      reportChannelFailure(gt`Could not delete the channel.`, result);
    },
  };
}

/**
 * Members as a checklist of the environment's bots. The lead takes requests nobody is
 * addressed in; the first member picked leads until another is chosen.
 */
export function ChannelMembersField(props: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly members: ReadonlyArray<string>;
  readonly leadAgentId: string | null;
  readonly disabled?: boolean | undefined;
  readonly onChange: (members: ReadonlyArray<string>, leadAgentId: string | null) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const { bots, members, leadAgentId, onChange } = props;
  const disabled = props.disabled === true;
  const needle = query.trim().toLowerCase();
  const shown = bots.filter(
    (bot) =>
      needle.length === 0 ||
      bot.name.toLowerCase().includes(needle) ||
      bot.title.toLowerCase().includes(needle),
  );
  const missing = members.filter((id) => !bots.some((bot) => bot.id === id));
  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...members, id] : members.filter((member) => member !== id);
    const lead = next.includes(leadAgentId ?? "") ? leadAgentId : (next[0] ?? null);
    onChange(next, lead);
  };

  if (bots.length === 0 && missing.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
        <T>Create a bot first, then add it to this channel.</T>
      </p>
    );
  }
  return (
    <div className="grid gap-2">
      {bots.length > 6 ? (
        <Input
          size="sm"
          type="search"
          aria-label={gt`Search bots`}
          placeholder={gt`Search bots`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      <ul className="grid max-h-72 gap-0.5 overflow-y-auto rounded-lg border p-1">
        {shown.length === 0 ? (
          <li className="px-2 py-3 text-center text-sm text-muted-foreground">
            <T>No bots match.</T>
          </li>
        ) : null}
        {shown.map((bot) => {
          const checked = members.includes(bot.id);
          const lead = checked && bot.id === leadAgentId;
          return (
            <li key={bot.id} className="flex items-center gap-2 rounded-md px-2 py-1.5">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={(next) => toggle(bot.id, next === true)}
                />
                <MemberAvatar
                  id={bot.id}
                  name={bot.name}
                  environmentId={props.environmentId}
                  avatarUrl={bot.avatarUrl}
                  avatarHue={bot.avatarHue}
                  avatarSeed={bot.avatarSeed}
                  className="size-6 text-xs"
                />
                <span className="min-w-0 truncate text-sm">{bot.name}</span>
                {bot.title.length > 0 ? (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {bot.title}
                  </span>
                ) : null}
              </label>
              {lead ? (
                <span className="flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                  <CrownIcon aria-hidden className="size-3" />
                  <T>Lead</T>
                </span>
              ) : checked ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={disabled}
                  aria-label={gt`Make ${{ bot: bot.name }} the channel lead`}
                  onClick={() => onChange(members, bot.id)}
                >
                  <T>Make lead</T>
                </Button>
              ) : null}
            </li>
          );
        })}
        {missing.map((id) => (
          <li key={id} className="flex items-center gap-2 rounded-md px-2 py-1.5">
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
              <T>
                Unavailable member <Var>{id}</Var>
              </T>
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={disabled}
              aria-label={gt`Remove unavailable member ${{ id }}`}
              onClick={() => toggle(id, false)}
            >
              <XIcon aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {members.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>A channel needs at least one member to hand out work.</T>
        </p>
      ) : null}
    </div>
  );
}

const useRequest = create<{ environmentId: EnvironmentId | null }>(() => ({
  environmentId: null,
}));

export function openChannelDialog(environmentId: EnvironmentId) {
  useRequest.setState({ environmentId });
}

function close() {
  useRequest.setState({ environmentId: null });
}

export function ChannelDialogHost() {
  const environmentId = useRequest((state) => state.environmentId);
  return environmentId ? (
    <NewChannelDialog key={environmentId} environmentId={environmentId} />
  ) : null;
}

function NewChannelDialog({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const formId = useId();
  const nameId = useId();
  const titleId = useId();
  const instructionsId = useId();
  const bots = useEnvironmentBots(environmentId);
  const save = useAtomCommand(serverEnvironment.saveOpenBotChannel, { reportFailure: false });
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [members, setMembers] = useState<ReadonlyArray<string>>([]);
  const [leadAgentId, setLeadAgentId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmedName = name.trim();
  const canSubmit = !busy && trimmedName.length > 0 && members.length > 0;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    const result = await save({
      environmentId,
      input: {
        draft: {
          name: trimmedName,
          title: title.trim(),
          instructions,
          members: members.map((agentId) => ({ agentId })),
          leadAgentId,
        },
      },
    }).finally(() => setBusy(false));
    if (result._tag !== "Success") {
      return reportChannelFailure(gt`Could not create ${{ channel: trimmedName }}`, result);
    }
    close();
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId, channelId: result.value.id },
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New channel</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              A channel puts several bots in one room. The lead takes every request that names
              nobody and hands work to the others.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={nameId}>
                <T>Channel name</T>
              </Label>
              <Input
                id={nameId}
                autoFocus
                placeholder={gt`Such as Project Falcon`}
                value={name}
                maxLength={OPENBOT_CHANNEL_NAME_MAX_LENGTH}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={titleId}>
                <T>Title (optional)</T>
              </Label>
              <Input
                id={titleId}
                placeholder={gt`What this channel does`}
                value={title}
                maxLength={OPENBOT_CHANNEL_TITLE_MAX_LENGTH}
                onChange={(event) => setTitle(event.target.value)}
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
                leadAgentId={leadAgentId}
                onChange={(nextMembers, nextLead) => {
                  setMembers(nextMembers);
                  setLeadAgentId(nextLead);
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={instructionsId}>
                <T>Instructions (optional)</T>
              </Label>
              <Textarea
                id={instructionsId}
                placeholder={gt`What work is this channel responsible for?`}
                value={instructions}
                maxLength={OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH}
                rows={4}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canSubmit}>
            <T>Create</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
