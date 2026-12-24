import { useAtomValue } from "@effect/atom-react";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotAgentBrowserProfile } from "@t3tools/contracts/openbotBrowserProfiles";
import { CODEX_LIVE_VOICES, type CodexLiveVoice } from "@t3tools/contracts/readAloud";
import { UsageDay, type UsageProviderKind, type UsageSummaryInput } from "@t3tools/contracts/usage";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BellIcon,
  BellOffIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  MessageSquarePlusIcon,
  PaletteIcon,
  PlusIcon,
  Table2Icon,
  Trash2Icon,
  Volume2Icon,
} from "lucide-react";
import { Fragment, useState } from "react";

import {
  botMuteKey,
  isTimedMuteActive,
  type NotificationMatrixLevel,
  useBotNotificationMatrixStore,
} from "../../botNotificationMatrixStore";
import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useUsage } from "../../state/usage";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportBotFailure } from "../BotDialog";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { BotSharedTables } from "../settings/BotSharedTables";
import { openOpenBotWorkspaceModal } from "../sidebar/OpenBotWorkspaceModalsHost";
import { AgentUsageReport } from "../usage/AgentUsageReport";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { botSettingAnchorId } from "./BotCreateShared";

const CHAT_COLOR_PRESETS = [
  { id: "red", value: "#f75d59", label: msg("Red") },
  { id: "orange", value: "#eb7007", label: msg("Orange") },
  { id: "yellow", value: "#e5a50a", label: msg("Yellow") },
  { id: "green", value: "#07b655", label: msg("Green") },
  { id: "cyan", value: "#0eafa2", label: msg("Cyan") },
  { id: "sky", value: "#06a8d3", label: msg("Sky") },
  { id: "blue", value: "#4699fe", label: msg("Blue") },
  { id: "indigo", value: "#8688ff", label: msg("Indigo") },
  { id: "violet", value: "#b474f4", label: msg("Violet") },
  { id: "magenta", value: "#dc63c6", label: msg("Magenta") },
  { id: "pink", value: "#f05b93", label: msg("Pink") },
] as const;

const LIVE_VOICE_GENDERS: Readonly<Partial<Record<CodexLiveVoice, "female" | "male">>> = {
  juniper: "female",
  maple: "female",
  vale: "female",
  sol: "female",
  spruce: "male",
  ember: "male",
  breeze: "male",
  arbor: "male",
  cove: "male",
};

const SPOKEN_FEMALE_VOICES = ["F1", "F2", "F3", "F4", "F5"] as const;
const SPOKEN_MALE_VOICES = ["M1", "M2", "M3", "M4", "M5"] as const;

const LIVE_FEMALE_VOICES = CODEX_LIVE_VOICES.filter((v) => LIVE_VOICE_GENDERS[v] === "female");
const LIVE_MALE_VOICES = CODEX_LIVE_VOICES.filter((v) => LIVE_VOICE_GENDERS[v] === "male");
const LIVE_OTHER_VOICES = CODEX_LIVE_VOICES.filter((v) => LIVE_VOICE_GENDERS[v] === undefined);

const MUTE_DURATIONS = [
  { id: "15m", ms: 15 * 60_000 },
  { id: "1h", ms: 60 * 60_000 },
  { id: "8h", ms: 8 * 60 * 60_000 },
  { id: "24h", ms: 24 * 60 * 60_000 },
  { id: "indefinite", ms: null },
] as const;

const EMPTY_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatVoiceName(voice: string): string {
  return voice.charAt(0).toUpperCase() + voice.slice(1);
}

function breakablePath(path: string) {
  const parts = path.split("/");
  const segments: Array<{ readonly key: string; readonly text: string; readonly slash: boolean }> =
    [];
  let prefix = "";
  for (const part of parts) {
    const slash = segments.length > 0;
    prefix = slash ? `${prefix}/${part}` : part;
    segments.push({ key: `${segments.length}:${prefix}`, text: part, slash });
  }
  return segments.map((segment) => (
    <Fragment key={segment.key}>
      {segment.slash ? (
        <>
          /<wbr />
        </>
      ) : null}
      {segment.text}
    </Fragment>
  ));
}

function localTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function agentProfileKey(profile: OpenBotAgentBrowserProfile | undefined): string {
  if (!profile || profile.kind === "shared") return "shared";
  if (profile.kind === "agent") return "agent";
  return `profile:${profile.profileId}`;
}

function parseAgentProfileKey(value: string): OpenBotAgentBrowserProfile {
  if (value === "agent") return { kind: "agent" };
  if (value.startsWith("profile:")) {
    const profileId = value.slice("profile:".length).trim();
    if (profileId) return { kind: "profile", profileId };
  }
  return { kind: "shared" };
}

function isoDateOffset(daysAgo: number): UsageDay {
  const date = new Date(Date.now() - daysAgo * 86_400_000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return UsageDay.make(`${year}-${month}-${day}`);
}

export function BotChatColorControl(props: {
  readonly value: string | null | undefined;
  readonly disabled?: boolean;
  readonly onChange: (value: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const current = props.value ?? null;
  const activePreset = CHAT_COLOR_PRESETS.find(
    (preset) => preset.value.toLowerCase() === current?.toLowerCase(),
  );

  return (
    <div
      id={botSettingAnchorId("agent.chat-color")}
      data-setting-link-id="agent.chat-color"
      className="grid gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <PaletteIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <Label>
            <T>Chat color</T>
          </Label>
        </div>
        <span className="text-xs text-muted-foreground">
          {current === null ? gt`Default` : activePreset ? m(activePreset.label) : current}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={gt`Chat color`}>
        <button
          type="button"
          disabled={props.disabled}
          aria-label={gt`Default chat color`}
          aria-pressed={current === null}
          onClick={() => props.onChange(null)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center rounded-full border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden",
            current === null
              ? "border-primary bg-primary/10 font-medium text-foreground"
              : "border-border bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          <T>None</T>
        </button>
        {CHAT_COLOR_PRESETS.map((preset) => {
          const selected = current?.toLowerCase() === preset.value.toLowerCase();
          return (
            <button
              key={preset.id}
              type="button"
              disabled={props.disabled}
              aria-label={m(preset.label)}
              aria-pressed={selected}
              onClick={() => props.onChange(preset.value)}
              className={cn(
                "size-5 cursor-pointer rounded-full transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden",
                selected && "ring-2 ring-foreground ring-inset",
              )}
              style={{ backgroundColor: preset.value }}
            />
          );
        })}
      </div>
    </div>
  );
}

export function BotVoiceControl(props: {
  readonly liveVoice: string | null | undefined;
  readonly spokenVoice: string | null | undefined;
  readonly disabled?: boolean;
  readonly onLiveChange: (voice: string | null) => void;
  readonly onSpokenChange: (voice: string | null) => void;
}) {
  const gt = useGT();
  const liveValue = props.liveVoice || "default";
  const spokenValue = props.spokenVoice || "default";

  const formatSpokenLabel = (voice: string) => {
    if (voice === "default") return gt`Default`;
    if (voice.startsWith("F")) return gt`Female ${{ number: voice.slice(1) }}`;
    if (voice.startsWith("M")) return gt`Male ${{ number: voice.slice(1) }}`;
    return voice;
  };

  return (
    <div className="grid gap-2.5">
      <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Volume2Icon className="size-3.5 text-muted-foreground" aria-hidden />
        <T>Voice</T>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label>
            <T>Live voice</T>
          </Label>
          <Select
            value={liveValue}
            disabled={props.disabled}
            onValueChange={(next) => {
              if (typeof next === "string") props.onLiveChange(next === "default" ? null : next);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Live voice`}>
              <SelectValue>
                {liveValue === "default" ? gt`Default` : formatVoiceName(liveValue)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="default">{gt`Default`}</SelectItem>
              <SelectGroup>
                <SelectGroupLabel>
                  <T>Female</T>
                </SelectGroupLabel>
                {LIVE_FEMALE_VOICES.map((voice) => (
                  <SelectItem key={voice} value={voice}>
                    {formatVoiceName(voice)}
                  </SelectItem>
                ))}
              </SelectGroup>
              <SelectGroup>
                <SelectGroupLabel>
                  <T>Male</T>
                </SelectGroupLabel>
                {LIVE_MALE_VOICES.map((voice) => (
                  <SelectItem key={voice} value={voice}>
                    {formatVoiceName(voice)}
                  </SelectItem>
                ))}
              </SelectGroup>
              <SelectGroup>
                <SelectGroupLabel>
                  <T>Other</T>
                </SelectGroupLabel>
                {LIVE_OTHER_VOICES.map((voice) => (
                  <SelectItem key={voice} value={voice}>
                    {formatVoiceName(voice)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectPopup>
          </Select>
        </div>
        <div className="grid gap-1">
          <Label>
            <T>Spoken voice</T>
          </Label>
          <Select
            value={spokenValue}
            disabled={props.disabled}
            onValueChange={(next) => {
              if (typeof next === "string") props.onSpokenChange(next === "default" ? null : next);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Spoken voice`}>
              <SelectValue>{formatSpokenLabel(spokenValue)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="default">{gt`Default`}</SelectItem>
              <SelectGroup>
                <SelectGroupLabel>
                  <T>Female</T>
                </SelectGroupLabel>
                {SPOKEN_FEMALE_VOICES.map((voice) => (
                  <SelectItem key={voice} value={voice}>
                    {formatSpokenLabel(voice)}
                  </SelectItem>
                ))}
              </SelectGroup>
              <SelectGroup>
                <SelectGroupLabel>
                  <T>Male</T>
                </SelectGroupLabel>
                {SPOKEN_MALE_VOICES.map((voice) => (
                  <SelectItem key={voice} value={voice}>
                    {formatSpokenLabel(voice)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectPopup>
          </Select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Live voice is used for realtime voice calls; spoken voice is used when reading replies
          aloud.
        </T>
      </p>
    </div>
  );
}

export function BotBrowserProfileControl(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly onManageClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotBrowserProfiles({ environmentId: props.environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotBrowserProfilesAction.permissionAtom(props.environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotBrowserProfilesAction, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const profiles = snapshot?.profiles ?? [];
  const current = agentProfileKey(snapshot?.agentProfiles[props.botId]);

  const currentLabel = (() => {
    if (current === "shared") return gt`Shared browser`;
    if (current === "agent") return gt`Dedicated bot browser`;
    const id = current.slice("profile:".length);
    return profiles.find((profile) => profile.id === id)?.name ?? id;
  })();

  const handleSelect = async (next: string) => {
    if (!canManage || busy || next === current) return;
    setBusy(true);
    const result = await runAction({
      environmentId: props.environmentId,
      input: {
        _tag: "setAgentProfile",
        agentId: props.botId,
        profile: parseAgentProfileKey(next),
      },
    }).finally(() => setBusy(false));
    if (result._tag !== "Success") {
      reportBotFailure(gt`Could not update browser profile`, result);
      return;
    }
    setMoved(true);
  };

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!canManage || busy || !trimmed) return;
    setBusy(true);
    const created = await runAction({
      environmentId: props.environmentId,
      input: { _tag: "createProfile", name: trimmed },
    });
    if (created._tag !== "Success" || created.value._tag !== "profile") {
      setBusy(false);
      reportBotFailure(gt`Could not create browser profile`, created);
      return;
    }
    const assigned = await runAction({
      environmentId: props.environmentId,
      input: {
        _tag: "setAgentProfile",
        agentId: props.botId,
        profile: { kind: "profile", profileId: created.value.profile.id },
      },
    }).finally(() => setBusy(false));
    if (assigned._tag !== "Success") {
      reportBotFailure(gt`Could not assign browser profile`, assigned);
      return;
    }
    setNewName("");
    setCreating(false);
    setMoved(true);
    toastManager.add({ type: "success", title: gt`Browser profile created` });
  };

  return (
    <div
      id={botSettingAnchorId("agent.browser-profile")}
      data-setting-link-id="agent.browser-profile"
      className="grid gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <GlobeIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <Label>
            <T>Browser profile</T>
          </Label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            value={current}
            disabled={!canManage || busy}
            onValueChange={(value) => {
              if (typeof value === "string") void handleSelect(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Browser profile`}>
              <SelectValue>{currentLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="shared">{gt`Shared browser`}</SelectItem>
              <SelectItem value="agent">{gt`Dedicated bot browser`}</SelectItem>
              {profiles.map((profile) => (
                <SelectItem key={profile.id} value={`profile:${profile.id}`}>
                  {profile.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {canManage ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => setCreating((open) => !open)}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>New</T>
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              props.onManageClose();
              void navigate({ to: "/settings/browser", hash: "browser" });
            }}
          >
            <T>Manage</T>
          </Button>
        </div>
      </div>
      {creating ? (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              size="sm"
              value={newName}
              disabled={busy}
              placeholder={gt`Profile name (e.g. Work Chrome)`}
              onChange={(event) => setNewName(event.target.value)}
            />
          </div>
          <Button
            type="button"
            size="xs"
            disabled={busy || !newName.trim()}
            onClick={() => void handleCreate()}
          >
            <T>Create</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setCreating(false);
              setNewName("");
            }}
          >
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}
      {moved ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>New browser tabs for this bot will use the selected profile.</T>
        </p>
      ) : null}
    </div>
  );
}

export function BotWorkingDirectoryRow(props: { readonly workspacePath: string }) {
  const gt = useGT();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Working directory copied` }),
  });

  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
      <div className="grid min-w-0 gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Working directory</T>
        </span>
        <code className="font-mono text-xs text-foreground wrap-anywhere">
          {props.workspacePath ? breakablePath(props.workspacePath) : gt`Not available`}
        </code>
      </div>
      {props.workspacePath ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Copy working directory`}
          onClick={() => copyToClipboard(props.workspacePath)}
        >
          <CopyIcon className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

export function BotNotificationControl(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly onOpenSettingsClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const key = botMuteKey(props.environmentId, props.bot.id);
  const botLevels = useBotNotificationMatrixStore((state) => state.botLevels);
  const setBotLevel = useBotNotificationMatrixStore((state) => state.setBotLevel);
  const muteEntry = useBotNotificationMatrixStore((state) => state.mutedEntries[key]);
  const setMute = useBotNotificationMatrixStore((state) => state.setMute);
  const clearMute = useBotNotificationMatrixStore((state) => state.clearMute);

  const canMuteBot = useAtomValue(
    serverEnvironment.setOpenBotBotMuted.permissionAtom(props.environmentId),
  );
  const canManagePolicies = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(props.environmentId),
  );
  const setBotMuted = useAtomCommand(serverEnvironment.setOpenBotBotMuted, {
    reportFailure: false,
  });
  const runPolicyAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
  });

  const effectiveLevel: NotificationMatrixLevel =
    botLevels[key] ??
    props.bot.notificationLevel ??
    (props.bot.hiddenAt != null ? "needs-me" : "all");
  const muted = isTimedMuteActive(muteEntry);

  const handleLevel = (level: NotificationMatrixLevel) => {
    setBotLevel(props.environmentId, props.bot.id, level);
    if (canMuteBot) {
      void setBotMuted({
        environmentId: props.environmentId,
        input: { botId: props.bot.id, muted: level === "nothing" },
      });
    }
    if (canManagePolicies) {
      const mode = level === "nothing" ? "muted" : level === "needs-me" ? "mentions" : "all";
      void runPolicyAction({
        environmentId: props.environmentId,
        input: {
          _tag: "setNotificationException",
          scopeKey: `bot:${props.bot.id}`,
          rule: { mode, sound: level !== "nothing" },
        },
      });
    }
  };

  return (
    <div
      id={botSettingAnchorId("agent.notification-level")}
      data-setting-link-id="agent.notification-level"
      className="grid gap-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <BellIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <Label>
            <T>Notification level</T>
          </Label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant={muted ? "secondary" : "ghost"}
                  aria-label={
                    muted
                      ? gt`Unmute notifications for ${{ name: props.bot.name }}`
                      : gt`Mute notifications for ${{ name: props.bot.name }}`
                  }
                >
                  {muted ? (
                    <BellOffIcon className="size-3.5" aria-hidden />
                  ) : (
                    <BellIcon className="size-3.5" aria-hidden />
                  )}
                </Button>
              }
            />
            <MenuPopup align="end">
              {muted ? (
                <>
                  <MenuItem onClick={() => clearMute(key)}>
                    <BellIcon aria-hidden />
                    <T>Unmute</T>
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : null}
              {MUTE_DURATIONS.map((choice) => (
                <MenuItem key={choice.id} onClick={() => setMute(key, choice.ms)}>
                  <BellOffIcon aria-hidden />
                  {choice.id === "15m" ? (
                    <T>Mute for 15 minutes</T>
                  ) : choice.id === "1h" ? (
                    <T>Mute for 1 hour</T>
                  ) : choice.id === "8h" ? (
                    <T>Mute for 8 hours</T>
                  ) : choice.id === "24h" ? (
                    <T>Mute for 24 hours</T>
                  ) : (
                    <T>Mute until I turn it back on</T>
                  )}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <ToggleGroup
            size="sm"
            aria-label={gt`Notification level for ${{ name: props.bot.name }}`}
            value={[effectiveLevel]}
            onValueChange={([next]) => {
              if (next === "all" || next === "needs-me" || next === "nothing") {
                handleLevel(next);
              }
            }}
          >
            <ToggleGroupItem value="all">{gt`All`}</ToggleGroupItem>
            <ToggleGroupItem value="needs-me">{gt`Needs me`}</ToggleGroupItem>
            <ToggleGroupItem value="nothing">{gt`Nothing`}</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          <T>Controls alerts from this bot on this device and synced server rules.</T>
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            props.onOpenSettingsClose();
            void navigate({ to: "/settings/general", hash: "bot-notifications" });
          }}
        >
          <T>All settings</T>
        </Button>
      </div>
    </div>
  );
}

export function BotPolicySwitches(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
}) {
  const gt = useGT();
  const policiesResult = useAtomValue(
    serverEnvironment.openbotAdminPolicies({ environmentId: props.environmentId, input: {} }),
  );
  const routinesResult = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({
      environmentId: props.environmentId,
      input: { botId: props.botId },
    }),
  );
  const emailResult = useAtomValue(
    serverEnvironment.openbotEmail({ environmentId: props.environmentId, input: {} }),
  );

  const canManagePolicies = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(props.environmentId),
  );
  const canManageScripts = useAtomValue(
    serverEnvironment.openbotRoutineAutomation.permissionAtom(props.environmentId),
  );
  const canManageEmail = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(props.environmentId),
  );

  const runPolicyAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
  });
  const runAutomation = useAtomCommand(serverEnvironment.openbotRoutineAutomation, {
    reportFailure: false,
  });
  const runEmailAction = useAtomCommand(serverEnvironment.openbotEmailAction, {
    reportFailure: false,
  });

  const [savingKey, setSavingKey] = useState<string | null>(null);

  const policiesSnapshot = AsyncResult.getOrElse(policiesResult, () => null);
  const routinesData = AsyncResult.getOrElse(routinesResult, () => null);
  const emailSnapshot = AsyncResult.getOrElse(emailResult, () => null);

  const agentOverrides = policiesSnapshot?.policies.agentAccessMatrix[props.botId];
  const allowComputerUse = agentOverrides?.allowComputerUse ?? true;
  const allowNewChat = agentOverrides?.allowNewChat ?? true;
  const allowAutomation = routinesData?.allowAutomation ?? false;
  const emailSendAuto = emailSnapshot?.agentSendModes?.[props.botId] === "auto";

  const updatePolicyOverride = async (
    key: "allowComputerUse" | "allowNewChat",
    value: boolean,
    failureTitle: string,
  ) => {
    if (!canManagePolicies || savingKey !== null) return;
    setSavingKey(key);
    const result = await runPolicyAction({
      environmentId: props.environmentId,
      input: {
        _tag: "setAgentOverrides",
        agentId: props.botId,
        overrides: {
          ...agentOverrides,
          [key]: value,
        },
      },
    }).finally(() => setSavingKey(null));
    if (result._tag !== "Success") {
      reportBotFailure(failureTitle, result);
    }
  };

  const updateAutomation = async (enabled: boolean) => {
    if (!canManageScripts || savingKey !== null) return;
    setSavingKey("allowAutomation");
    const result = await runAutomation({
      environmentId: props.environmentId,
      input: { _tag: "configure", botId: props.botId, enabled },
    }).finally(() => setSavingKey(null));
    if (result._tag !== "Success") {
      reportBotFailure(gt`Could not update local scripts setting`, result);
    }
  };

  const updateEmailSendMode = async (autoSend: boolean) => {
    if (!canManageEmail || savingKey !== null) return;
    setSavingKey("emailSend");
    const result = await runEmailAction({
      environmentId: props.environmentId,
      input: { _tag: "setAgentSendMode", agentId: props.botId, mode: autoSend ? "auto" : "ask" },
    }).finally(() => setSavingKey(null));
    if (result._tag !== "Success") {
      reportBotFailure(gt`Could not update email sending setting`, result);
    }
  };

  return (
    <div className="grid gap-3">
      <div
        id={botSettingAnchorId("agent.starts-new-chats")}
        data-setting-link-id="agent.starts-new-chats"
        className="flex items-center justify-between gap-3"
      >
        <div className="grid gap-0.5">
          <Label>
            <T>Starts new chats</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>Allow this bot to start new conversations on its own.</T>
          </p>
        </div>
        <Switch
          aria-label={gt`Starts new chats`}
          checked={allowNewChat}
          disabled={!canManagePolicies || savingKey === "allowNewChat"}
          onCheckedChange={(checked) =>
            void updatePolicyOverride(
              "allowNewChat",
              Boolean(checked),
              gt`Could not update new chat permission`,
            )
          }
        />
      </div>

      <div
        id={botSettingAnchorId("agent.computer-use")}
        data-setting-link-id="agent.computer-use"
        className="flex items-center justify-between gap-3"
      >
        <div className="grid gap-0.5">
          <Label>
            <T>Computer Use</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>Allow this bot to view and control desktop apps when enabled on the host.</T>
          </p>
        </div>
        <Switch
          aria-label={gt`Computer Use`}
          checked={allowComputerUse}
          disabled={!canManagePolicies || savingKey === "allowComputerUse"}
          onCheckedChange={(checked) =>
            void updatePolicyOverride(
              "allowComputerUse",
              Boolean(checked),
              gt`Could not update Computer Use permission`,
            )
          }
        />
      </div>

      <div
        id={botSettingAnchorId("agent.local-scripts")}
        data-setting-link-id="agent.local-scripts"
        className="flex items-center justify-between gap-3"
      >
        <div className="grid gap-0.5">
          <Label>
            <T>Local scripts</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>Allow local scripts on this host to trigger this bot's routines.</T>
          </p>
        </div>
        <Switch
          aria-label={gt`Local scripts`}
          checked={allowAutomation}
          disabled={!canManageScripts || savingKey === "allowAutomation"}
          onCheckedChange={(checked) => void updateAutomation(Boolean(checked))}
        />
      </div>

      {emailSnapshot?.enabled ? (
        <div className="flex items-center justify-between gap-3">
          <div className="grid gap-0.5">
            <Label>
              <T>Send email without asking</T>
            </Label>
            <p className="text-xs text-muted-foreground">
              <T>Let this bot send emails without asking for confirmation first.</T>
            </p>
          </div>
          <Switch
            aria-label={gt`Send email without asking`}
            checked={emailSendAuto}
            disabled={!canManageEmail || savingKey === "emailSend"}
            onCheckedChange={(checked) => void updateEmailSendMode(Boolean(checked))}
          />
        </div>
      ) : null}
    </div>
  );
}

function BotAgentFilesDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly onClose: () => void;
  readonly onOpenLibrary: () => void;
}) {
  const libraryResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId: props.environmentId, input: {} }),
  );
  const snapshot = AsyncResult.getOrElse(libraryResult, () => null);
  const ownerStorage = snapshot?.storage.owners.find((owner) => owner.ownerId === props.bot.id);
  const entries = (snapshot?.entries ?? []).filter((entry) => entry.ownerId === props.bot.id);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              <Var>{props.bot.name}</Var> files
            </T>
          </DialogTitle>
          <DialogDescription>
            {ownerStorage ? (
              <T>
                <Var>{ownerStorage.fileCount}</Var> files ·{" "}
                <Var>{formatBytes(ownerStorage.totalBytes)}</Var>
              </T>
            ) : (
              <T>Workspace files, attachments, and generated assets owned by this bot.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {snapshot === null ? (
            <p className="text-sm text-muted-foreground">
              <T>Loading files…</T>
            </p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No files recorded for this bot yet.</T>
            </p>
          ) : (
            <ul className="divide-y">
              {entries.slice(0, 50).map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">{entry.name}</div>
                    <div className="truncate font-mono text-2xs text-muted-foreground">
                      {entry.relativePath}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge size="sm" variant="outline">
                      {entry.source}
                    </Badge>
                    <span className="text-muted-foreground tabular-nums">
                      {formatBytes(entry.sizeBytes)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={props.onOpenLibrary}>
            <FolderIcon aria-hidden />
            <T>Open Library</T>
          </Button>
          <Button type="button" onClick={props.onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BotSharedTablesDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Shared tables</T>
          </DialogTitle>
          <DialogDescription>
            <T>Shared SQLite tables accessible across bots on this host.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <BotSharedTables environmentId={props.environmentId} defaultExpanded />
        </DialogPanel>
        <DialogFooter>
          <Button type="button" onClick={props.onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BotUsageDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly onClose: () => void;
  readonly onOpenUsagePage: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [metric, setMetric] = useState<"cost" | "tokens">("cost");
  const timeZone = localTimeZone();
  const windowInput: UsageSummaryInput = {
    sinceDay: isoDateOffset(29),
    untilDay: isoDateOffset(0),
    timeZone,
    resolution: "day",
  };
  const usage = useUsage(windowInput, new Set([props.environmentId]));
  const botEntries = usage.merged.byBot.filter((entry) => entry.botId === props.bot.id);
  const hour12 = timestampFormat !== "24-hour";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              <Var>{props.bot.name}</Var> usage (last 30 days)
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Token and cost breakdown for this bot across the past 30 days.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <div className="flex justify-end">
              <ToggleGroup
                size="sm"
                aria-label={gt`Usage metric`}
                value={[metric]}
                onValueChange={([next]) => {
                  if (next === "cost" || next === "tokens") setMetric(next);
                }}
              >
                <ToggleGroupItem value="cost">{gt`Cost`}</ToggleGroupItem>
                <ToggleGroupItem value="tokens">{gt`Tokens`}</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <AgentUsageReport
              bots={botEntries}
              metric={metric}
              loading={usage.isPending || usage.isPartial}
              timeZone={timeZone}
              hour12={hour12}
              hiddenProviders={EMPTY_HIDDEN_PROVIDERS}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={props.onOpenUsagePage}>
            <GaugeIcon aria-hidden />
            <T>Open full Usage</T>
          </Button>
          <Button type="button" onClick={props.onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AgentDeleteHistoryDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly threadCount: number;
  readonly deleting: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.deleting) props.onCancel();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2.5">
              <MemberAvatar
                id={props.bot.id}
                name={props.bot.name}
                environmentId={props.environmentId}
                avatarUrl={props.bot.avatarUrl}
                avatarSeed={props.bot.avatarSeed}
                avatarHue={props.bot.avatarHue}
                className="size-8"
              />
              <span>
                <T>
                  Delete chat history with <Var>{props.bot.name}</Var>?
                </T>
              </span>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              This permanently removes <Var>{props.threadCount}</Var> direct chat thread(s) with{" "}
              <Var>{props.bot.name}</Var>. Memories, duties, skills, and routines stay untouched.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={props.deleting}
            onClick={props.onCancel}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={props.deleting}
            onClick={props.onConfirm}
          >
            {props.deleting ? <T>Deleting…</T> : <T>Delete history</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotQuickLinks(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly onStartNewChat: () => Promise<void>;
  readonly onCloseParent: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const canDeleteHistory = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const directThreads = openBotDirectThreads(threads)(props.environmentId, props.bot);

  const [subModal, setSubModal] = useState<"files" | "tables" | "usage" | "deleteHistory" | null>(
    null,
  );
  const [deletingHistory, setDeletingHistory] = useState(false);

  const handleStartNewChat = async () => {
    const message = `${gt`Start a new chat with ${{ name: props.bot.name }}?`}\n${gt`This opens a fresh direct thread without previous conversation context.`}`;
    const confirmed = (await requestConfirmDialog(message)) ?? window.confirm(message);
    if (!confirmed) return;
    await props.onStartNewChat();
  };

  const handleDeleteHistory = async () => {
    if (deletingHistory || !canDeleteHistory) return;
    setDeletingHistory(true);
    let failed = 0;
    for (const thread of directThreads) {
      const result = await deleteThread({
        environmentId: props.environmentId,
        input: { threadId: thread.id },
      });
      if (result._tag !== "Success") failed += 1;
    }
    setDeletingHistory(false);
    setSubModal(null);
    if (failed > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not delete all chat history`,
        description: gt`${{ failed }} thread(s) could not be deleted.`,
      });
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Chat history deleted`,
      description: props.bot.name,
    });
  };

  const rowClassName =
    "-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none";

  return (
    <div className="grid gap-1 border-t border-border/70 pt-3">
      <div className="pb-1 text-xs font-medium text-muted-foreground">
        <T>Workspace & history</T>
      </div>
      <button type="button" className={rowClassName} onClick={() => setSubModal("files")}>
        <span className="flex items-center gap-2 text-sm font-medium">
          <FolderIcon className="size-4 text-muted-foreground" aria-hidden />
          <T>Agent files</T>
        </span>
        <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
      </button>
      <button type="button" className={rowClassName} onClick={() => setSubModal("tables")}>
        <span className="flex items-center gap-2 text-sm font-medium">
          <Table2Icon className="size-4 text-muted-foreground" aria-hidden />
          <T>Shared tables</T>
        </span>
        <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
      </button>
      <button type="button" className={rowClassName} onClick={() => setSubModal("usage")}>
        <span className="flex items-center gap-2 text-sm font-medium">
          <GaugeIcon className="size-4 text-muted-foreground" aria-hidden />
          <T>Agent usage</T>
        </span>
        <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
      </button>
      <div
        id={botSettingAnchorId("agent.new-chat")}
        data-setting-link-id="agent.new-chat"
        className="flex flex-wrap items-center justify-between gap-2 pt-2"
      >
        <div className="grid gap-0.5">
          <span className="text-sm font-medium">
            <T>New chat</T>
          </span>
          <span className="text-xs text-muted-foreground">
            <T>Start a fresh direct conversation with this bot.</T>
          </span>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => void handleStartNewChat()}>
          <MessageSquarePlusIcon aria-hidden />
          <T>New chat</T>
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
        <div className="grid gap-0.5">
          <span className="text-sm font-medium">
            <T>Delete chat history</T>
          </span>
          <span className="text-xs text-muted-foreground">
            <T>Permanently delete direct chat threads with this bot.</T>
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="destructive-outline"
          disabled={!canDeleteHistory || directThreads.length === 0 || deletingHistory}
          onClick={() => setSubModal("deleteHistory")}
        >
          <Trash2Icon aria-hidden />
          <T>Delete history</T>
        </Button>
      </div>

      {subModal === "files" ? (
        <BotAgentFilesDialog
          environmentId={props.environmentId}
          bot={props.bot}
          onClose={() => setSubModal(null)}
          onOpenLibrary={() => {
            setSubModal(null);
            props.onCloseParent();
            openOpenBotWorkspaceModal("library");
          }}
        />
      ) : null}
      {subModal === "tables" ? (
        <BotSharedTablesDialog
          environmentId={props.environmentId}
          onClose={() => setSubModal(null)}
        />
      ) : null}
      {subModal === "usage" ? (
        <BotUsageDialog
          environmentId={props.environmentId}
          bot={props.bot}
          onClose={() => setSubModal(null)}
          onOpenUsagePage={() => {
            setSubModal(null);
            props.onCloseParent();
            void navigate({ to: "/usage" });
          }}
        />
      ) : null}
      {subModal === "deleteHistory" ? (
        <AgentDeleteHistoryDialog
          environmentId={props.environmentId}
          bot={props.bot}
          threadCount={directThreads.length}
          deleting={deletingHistory}
          onCancel={() => setSubModal(null)}
          onConfirm={() => void handleDeleteHistory()}
        />
      ) : null}
    </div>
  );
}
