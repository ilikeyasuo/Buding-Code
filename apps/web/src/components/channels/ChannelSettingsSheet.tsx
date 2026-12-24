import { useAtomValue } from "@effect/atom-react";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH,
  OPENBOT_CHANNEL_NAME_MAX_LENGTH,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN,
  OPENBOT_CHANNEL_TITLE_MAX_LENGTH,
  type OpenBotChannel,
  type OpenBotChannelDraft,
  type OpenBotChannelRetryRule,
} from "@t3tools/contracts/openbotChannels";
import { GEMINI_DECISION_MODEL_ID, textGeneratorForSelection } from "@t3tools/contracts/settings";
import { channelBrowserKey, channelBrowserOf } from "@t3tools/shared/openbotChannelPresentation";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { textGeneratorDisplayName } from "../../textGenerators";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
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

const RETRY_OPTIONS: ReadonlyArray<{
  readonly value: OpenBotChannelRetryRule;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "wait",
    label: msg("Wait and retry"),
    description: msg("Wait and retry up to 3 times"),
  },
  {
    value: "backup",
    label: msg("Backup model"),
    description: msg("Fall back to backup model"),
  },
  {
    value: "lead",
    label: msg("Channel lead"),
    description: msg("Hand off to channel lead"),
  },
];

const PARALLEL_LIMIT_OPTIONS = Array.from(
  { length: OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX - OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN + 1 },
  (_, index) => OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN + index,
);

const channelDraftOf = (channel: OpenBotChannel): OpenBotChannelDraft => ({
  ...draftOf(channel),
  ...(channel.decisionRoutingEnabled !== undefined
    ? { decisionRoutingEnabled: channel.decisionRoutingEnabled }
    : {}),
  ...(channel.parallelLimit !== undefined ? { parallelLimit: channel.parallelLimit } : {}),
});

function ChannelSettingsForm(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const numberFormat = new Intl.NumberFormat(locale);
  const { environmentId, channel, bots } = props;
  const settings = useEnvironmentSettings(environmentId);
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canSave = useAtomValue(serverEnvironment.saveOpenBotChannel.permissionAtom(environmentId));
  const canSetRetry = useAtomValue(
    serverEnvironment.setOpenBotChannelRetry.permissionAtom(environmentId),
  );
  const nameId = useId();
  const titleId = useId();
  const instructionsId = useId();
  const isolatedId = useId();
  const decisionRoutingId = useId();
  const save = useAtomCommand(serverEnvironment.saveOpenBotChannel, { reportFailure: false });
  const setRetry = useAtomCommand(serverEnvironment.setOpenBotChannelRetry, {
    reportFailure: false,
  });
  const lifecycle = useChannelLifecycle();
  const [saved, setSaved] = useState(channel);
  const current = channel.revision >= saved.revision ? channel : saved;
  const [pending, setPending] = useState<ReadonlyArray<Partial<OpenBotChannelDraft>>>([]);
  const [pendingRetryRule, setPendingRetryRule] = useState<OpenBotChannelRetryRule | null>(null);
  const [editing, setEditing] = useState<
    Partial<Pick<OpenBotChannelDraft, "name" | "title" | "instructions">>
  >({});
  const draft = channelDraftOf(current);
  for (const patch of pending) Object.assign(draft, patch);
  const members = draft.members.map((member) => member.agentId);
  const memberBots = bots.filter((bot) => members.includes(bot.id));
  const hasLead = draft.leadAgentId !== null;
  const retryRule: OpenBotChannelRetryRule = pendingRetryRule ?? current.retryRule ?? "wait";
  const decisionModel = settings.channelDecisionModel;
  const decisionGenerator = decisionModel
    ? textGeneratorForSelection(settings, decisionModel.instanceId)
    : undefined;
  const decisionModelLabel =
    decisionModel && decisionGenerator?.enabled
      ? `${textGeneratorDisplayName(decisionGenerator, m)} · ${GEMINI_DECISION_MODEL_ID}`
      : null;
  const decisionRoutingEnabled = draft.decisionRoutingEnabled !== false;
  const parallelLimit = draft.parallelLimit ?? OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT;

  const onRetryRuleChange = async (value: unknown) => {
    if (value !== "wait" && value !== "backup" && value !== "lead") return;
    if (value === "lead" && !hasLead) return;
    if (value === retryRule || !canSetRetry) return;
    setPendingRetryRule(value);
    const result = await setRetry({
      environmentId,
      input: { channelId: channel.id, rule: value },
    });
    setPendingRetryRule(null);
    reportChannelFailure(gt`Could not update automatic retries.`, result);
  };

  // The RPC replaces the whole draft. Serialize blur, member and icon edits against the latest saved revision.
  const saving = useRef<Promise<OpenBotChannel> | null>(null);
  const commit = async (patch: Partial<OpenBotChannelDraft>) => {
    if (!canSave) return false;
    setPending((previous) => [...previous, patch]);
    const previous = saving.current;
    let succeeded = false;
    const write = async () => {
      const prior = await previous;
      const base = prior && prior.revision > current.revision ? prior : current;
      const next = { ...channelDraftOf(base), ...patch };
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

  const clearEditingField = (key: "name" | "title" | "instructions", expected?: string) => {
    setEditing((currentEditing) => {
      if (expected !== undefined && currentEditing[key] !== expected) return currentEditing;
      if (!(key in currentEditing)) return currentEditing;
      const rest = { ...currentEditing };
      delete rest[key];
      return rest;
    });
  };

  const textField = (key: "name" | "title" | "instructions") => ({
    disabled: !canSave,
    value: editing[key] ?? draft[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const nextValue = event.target.value;
      setEditing((currentEditing) => ({ ...currentEditing, [key]: nextValue }));
    },
    onBlur: () => {
      const text = editing[key];
      if (text === undefined) return;
      const value = key === "name" ? text.trim() : text;
      if (value === draft[key] || (key === "name" && !value)) {
        clearEditingField(key, text);
        return;
      }
      void commit({ [key]: value }).then((succeeded) => {
        if (succeeded) clearEditingField(key, text);
      });
    },
  });

  return (
    <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto px-6 pb-6">
      <ChannelPictureEditor
        environmentId={environmentId}
        channel={current}
        bots={bots}
        disabled={!canSave}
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
          disabled={!canSave}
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
        <div className="grid gap-1">
          <Label htmlFor={decisionRoutingId}>
            <T>Decision model auto-routing</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>
              Automatically choose which bot handles messages sent without an @mention when this
              channel has multiple bots.
            </T>
          </p>
          {decisionModelLabel ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Using <Var>{decisionModelLabel}</Var> ·{" "}
                <Link
                  to="/settings/providers"
                  onClick={() => closeChannelSettings()}
                  className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                >
                  Change in Text Generators
                </Link>
              </T>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>
                No decision model configured yet.{" "}
                <Link
                  to="/settings/providers"
                  onClick={() => closeChannelSettings()}
                  className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                >
                  Configure in Text Generators
                </Link>
              </T>
            </p>
          )}
        </div>
        <Switch
          id={decisionRoutingId}
          disabled={!canSave}
          checked={decisionRoutingEnabled}
          onCheckedChange={(checked) => void commit({ decisionRoutingEnabled: checked })}
        />
      </div>
      {channel.archived ? null : (
        <div className="flex items-start justify-between gap-4">
          <div className="grid gap-0.5">
            <span className="text-sm font-medium">
              <T>Max concurrent bots</T>
            </span>
            <p className="text-xs text-muted-foreground">
              <T>
                How many bots can work at the same time in this channel. Extra bots queue until a
                slot frees up.
              </T>
            </p>
          </div>
          <Select
            value={String(parallelLimit)}
            disabled={!canSave}
            onValueChange={(value) => {
              const parsed = Number(value);
              if (
                Number.isInteger(parsed) &&
                parsed >= OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN &&
                parsed <= OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX &&
                parsed !== parallelLimit
              ) {
                void commit({ parallelLimit: parsed });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-28" aria-label={gt`Max concurrent bots`}>
              <SelectValue>
                {(value: string) => {
                  const num = Number(value);
                  const formatted = Number.isFinite(num) ? numberFormat.format(num) : value;
                  return num === OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT
                    ? gt`${{ count: formatted }} (default)`
                    : formatted;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {PARALLEL_LIMIT_OPTIONS.map((option) => {
                const formatted = numberFormat.format(option);
                return (
                  <SelectItem key={option} value={String(option)}>
                    {option === OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT
                      ? gt`${{ count: formatted }} (default)`
                      : formatted}
                  </SelectItem>
                );
              })}
            </SelectPopup>
          </Select>
        </div>
      )}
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
          disabled={!canSave}
          checked={draft.isolated === true}
          onCheckedChange={(isolated) => void commit({ isolated })}
        />
      </div>
      <ChannelFolders environmentId={environmentId} channel={channel} />
      <ChannelMemories environmentId={environmentId} channel={channel} />
      <ChannelRoutines
        environmentId={environmentId}
        target={{ channelId: channel.id }}
        name={channel.name}
      />
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm font-medium">
          <T>Browser</T>
        </span>
        <Select
          value={channelBrowserKey(draft.browser)}
          disabled={!canSave}
          onValueChange={(value) => {
            if (value && value != channelBrowserKey(draft.browser))
              void commit({ browser: channelBrowserOf(value) });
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
      <div className="grid gap-2">
        <div className="grid gap-0.5">
          <span className="text-sm font-medium">
            <T>Automatic retries</T>
          </span>
          <p className="text-xs text-muted-foreground">
            <T>Choose what happens when a member hits a temporary error or rate limit.</T>
          </p>
        </div>
        <RadioGroup
          aria-label={gt`Automatic retries`}
          value={retryRule}
          disabled={!canSetRetry || pendingRetryRule !== null}
          onValueChange={(value) => void onRetryRuleChange(value)}
        >
          {RETRY_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-2.5 rounded-lg border bg-card/50 p-2.5 text-sm transition-colors hover:bg-accent/40 has-[data-disabled]:cursor-not-allowed has-[data-disabled]:opacity-64"
            >
              <Radio value={option.value} disabled={option.value === "lead" && !hasLead} />
              <span className="grid gap-0.5">
                <span className="font-medium leading-snug">{m(option.label)}</span>
                <span className="text-xs text-muted-foreground">{m(option.description)}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {retryRule !== "wait" ? (
          <p className="text-xs text-muted-foreground">
            <T>Up to 3 retries. Only 1 if the turn cost more than $0.25.</T>
          </p>
        ) : null}
      </div>
      {channel.archived ? null : (
        <ChannelContextActions
          environmentId={environmentId}
          channel={channel}
          memberBots={memberBots}
        />
      )}
      {canAdmin && !channel.archived ? (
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
      ) : null}
    </div>
  );
}
