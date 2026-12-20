import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { BellIcon, BellOffIcon } from "lucide-react";
import { useState } from "react";

import {
  botMuteKey,
  channelMuteKey,
  isTimedMuteActive,
  type NotificationMatrixLevel,
  resolveBotIsOtherMember,
  useBotNotificationMatrixStore,
} from "../../botNotificationMatrixStore";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { ChannelAvatar, MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MUTE_DURATIONS = [
  { id: "15m", ms: 15 * 60_000 },
  { id: "1h", ms: 60 * 60_000 },
  { id: "8h", ms: 8 * 60 * 60_000 },
  { id: "24h", ms: 24 * 60 * 60_000 },
  { id: "indefinite", ms: null },
] as const;

function formatMuteRemaining(until: number | null, gt: ReturnType<typeof useGT>): string {
  if (until === null) return gt`Muted`;
  const remainingMs = Math.max(0, until - Date.now());
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (minutes < 60) return gt`Muted (${{ minutes }}m)`;
  const hours = Math.ceil(minutes / 60);
  return gt`Muted (${{ hours }}h)`;
}

function MuteMenuButton({ name, muteKey }: { readonly name: string; readonly muteKey: string }) {
  const gt = useGT();
  const entry = useBotNotificationMatrixStore((state) => state.mutedEntries[muteKey]);
  const setMute = useBotNotificationMatrixStore((state) => state.setMute);
  const clearMute = useBotNotificationMatrixStore((state) => state.clearMute);
  const active = isTimedMuteActive(entry);

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant={active ? "secondary" : "ghost"}
            aria-label={
              active
                ? gt`Unmute notifications for ${{ name }}`
                : gt`Mute notifications for ${{ name }}`
            }
          >
            {active ? (
              <>
                <BellOffIcon className="size-3.5" aria-hidden />
                <span>{formatMuteRemaining(entry?.until ?? null, gt)}</span>
              </>
            ) : (
              <BellIcon className="size-3.5" aria-hidden />
            )}
          </Button>
        }
      />
      <MenuPopup align="end">
        {active ? (
          <>
            <MenuItem onClick={() => clearMute(muteKey)}>
              <BellIcon aria-hidden />
              <T>Unmute</T>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {MUTE_DURATIONS.map((choice) => (
          <MenuItem key={choice.id} onClick={() => setMute(muteKey, choice.ms)}>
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
  );
}

function LevelSelector({
  ariaLabel,
  value,
  disabled,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly value: NotificationMatrixLevel;
  readonly disabled?: boolean | undefined;
  readonly onChange: (next: NotificationMatrixLevel) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      size="sm"
      aria-label={ariaLabel}
      value={[value]}
      onValueChange={([next]) => {
        if (next === "all" || next === "needs-me" || next === "nothing") {
          onChange(next);
        }
      }}
    >
      <ToggleGroupItem value="all" disabled={disabled}>
        {gt`All`}
      </ToggleGroupItem>
      <ToggleGroupItem value="needs-me" disabled={disabled}>
        {gt`Needs me`}
      </ToggleGroupItem>
      <ToggleGroupItem value="nothing" disabled={disabled}>
        {gt`Nothing`}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function EnvironmentNotificationMatrix({
  environment,
  showEnvironmentLabel,
}: {
  readonly environment: OpenBotEnvironment;
  readonly showEnvironmentLabel: boolean;
}) {
  const gt = useGT();
  const environmentId: EnvironmentId = environment.environmentId;
  const canMuteBot = useAtomValue(
    serverEnvironment.setOpenBotBotMuted.permissionAtom(environmentId),
  );
  const canManagePolicies = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const setBotMuted = useAtomCommand(serverEnvironment.setOpenBotBotMuted, {
    reportFailure: false,
  });
  const runPolicyAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
  });
  const onlyMyAgents = useBotNotificationMatrixStore((state) => state.onlyMyAgents);
  const otherAgentKeys = useBotNotificationMatrixStore((state) => state.otherAgentKeys);
  const myAgentKeys = useBotNotificationMatrixStore((state) => state.myAgentKeys);
  const setBotOtherMember = useBotNotificationMatrixStore((state) => state.setBotOtherMember);
  const botLevels = useBotNotificationMatrixStore((state) => state.botLevels);
  const setBotLevel = useBotNotificationMatrixStore((state) => state.setBotLevel);
  const channelLevels = useBotNotificationMatrixStore((state) => state.channelLevels);
  const setChannelLevel = useBotNotificationMatrixStore((state) => state.setChannelLevel);

  const bots: readonly OpenBotBot[] =
    AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const channels: readonly OpenBotChannelSummary[] = (
    AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? []
  ).filter((ch) => !ch.archived);

  if (bots.length === 0 && channels.length === 0) return null;

  const handleBotLevel = (bot: OpenBotBot, level: NotificationMatrixLevel) => {
    setBotLevel(environmentId, bot.id, level);
    if (canMuteBot) {
      void setBotMuted({
        environmentId,
        input: { botId: bot.id, muted: level === "nothing" },
      });
    }
    if (canManagePolicies) {
      const mode = level === "nothing" ? "muted" : level === "needs-me" ? "mentions" : "all";
      void runPolicyAction({
        environmentId,
        input: {
          _tag: "setNotificationException",
          scopeKey: `bot:${bot.id}`,
          rule: { mode, sound: level !== "nothing" },
        },
      });
    }
  };

  const handleChannelLevel = (channel: OpenBotChannelSummary, level: NotificationMatrixLevel) => {
    setChannelLevel(environmentId, channel.id, level);
    if (canManagePolicies) {
      const mode = level === "nothing" ? "muted" : level === "needs-me" ? "mentions" : "all";
      void runPolicyAction({
        environmentId,
        input: {
          _tag: "setNotificationException",
          scopeKey: `channel:${channel.id}`,
          rule: { mode, sound: level !== "nothing" },
        },
      });
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3">
      {showEnvironmentLabel ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">{environment.label}</span>
          {!canMuteBot ? (
            <Badge size="sm" variant="outline">
              <T>Device only</T>
            </Badge>
          ) : null}
        </div>
      ) : null}

      {bots.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            <T>
              Bots (<Var>{bots.length}</Var>)
            </T>
          </p>
          <div className="divide-y divide-border/60 rounded-md border border-border/60 bg-background/70">
            {bots.map((bot) => {
              const key = botMuteKey(environmentId, bot.id);
              const isOtherMember = resolveBotIsOtherMember(
                otherAgentKeys,
                myAgentKeys ?? [],
                key,
                bot.hiddenAt != null,
              );
              const effectiveLevel: NotificationMatrixLevel =
                botLevels[key] ??
                bot.notificationLevel ??
                (bot.hiddenAt != null ? "needs-me" : "all");
              return (
                <div
                  key={bot.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <MemberAvatar
                      id={bot.id}
                      name={bot.name}
                      environmentId={environmentId}
                      avatarUrl={bot.avatarUrl}
                      avatarHue={bot.avatarHue}
                      avatarSeed={bot.avatarSeed}
                      className="size-6 rounded-md text-xs"
                    />
                    <span className="truncate text-xs font-medium text-foreground">{bot.name}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onlyMyAgents ? (
                      <Button
                        type="button"
                        size="xs"
                        variant={isOtherMember ? "outline" : "secondary"}
                        aria-pressed={!isOtherMember}
                        onClick={() => setBotOtherMember(environmentId, bot.id, !isOtherMember)}
                      >
                        {isOtherMember ? <T>Other member</T> : <T>My agent</T>}
                      </Button>
                    ) : null}
                    <MuteMenuButton name={bot.name} muteKey={key} />
                    <LevelSelector
                      ariaLabel={gt`Notification level for ${{ name: bot.name }}`}
                      value={effectiveLevel}
                      onChange={(level) => handleBotLevel(bot, level)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {channels.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            <T>
              Channels (<Var>{channels.length}</Var>)
            </T>
          </p>
          <div className="divide-y divide-border/60 rounded-md border border-border/60 bg-background/70">
            {channels.map((channel) => {
              const key = channelMuteKey(environmentId, channel.id);
              const level: NotificationMatrixLevel = channelLevels[key] ?? "all";
              return (
                <div
                  key={channel.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ChannelAvatar
                      environmentId={environmentId}
                      channel={channel}
                      bots={bots}
                      className="size-6"
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      #{channel.name}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <MuteMenuButton name={`#${channel.name}`} muteKey={key} />
                    <LevelSelector
                      ariaLabel={gt`Notification level for #${{ name: channel.name }}`}
                      value={level}
                      onChange={(next) => handleChannelLevel(channel, next)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const openBotEnvironments = useOpenBotEnvironments();
  const onlyMyAgents = useBotNotificationMatrixStore((state) => state.onlyMyAgents);
  const setOnlyMyAgents = useBotNotificationMatrixStore((state) => state.setOnlyMyAgents);
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <>
      <SettingsRow
        {...searchableSetting("thread-notifications")}
        description={
          permissionMessage ??
          gt`System alerts when a thread, bot, or channel finishes, replies, fails, or needs input or approval. Applies to this device while Bud Code is open.`
        }
        control={
          <Select
            value={mode}
            disabled={requesting}
            onValueChange={async (value) => {
              if (
                value !== "off" &&
                value !== "notifications" &&
                value !== "sound" &&
                value !== "notifications-and-sound"
              )
                return;
              setPermissionMessage(null);
              if (hasNotificationSound(value)) unlockNotificationAudio();
              if (hasDesktopNotifications(value)) {
                if (typeof Notification === "undefined" || !window.isSecureContext) {
                  setPermissionMessage(
                    gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`,
                  );
                  return;
                }
                setRequesting(true);
                const permission = await settlePromise(() => Notification.requestPermission());
                setRequesting(false);
                if (permission._tag === "Failure") {
                  setPermissionMessage(
                    gt`Notifications are unavailable in this browser. Sound only is still available.`,
                  );
                  return;
                }
                if (permission.value !== "granted") {
                  setPermissionMessage(
                    gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
                  );
                  return;
                }
              }
              updateSettings({ notificationMode: value });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt`Thread notifications`}
            >
              <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
                <SelectItem key={value} hideIndicator value={value}>
                  {m(label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {openBotEnvironments.length > 0 ? (
        <>
          <SettingsRow
            title={gt`Only my agents`}
            description={
              <T>
                Silence direct notifications, questions, and approvals from agents belonging to
                other members or hidden bots. Messages in channels you joined still notify you.
              </T>
            }
            devicePreference
            control={
              <Switch
                checked={onlyMyAgents}
                onCheckedChange={(checked) => setOnlyMyAgents(Boolean(checked))}
                aria-label={gt`Only my agents`}
              />
            }
          />
          <SettingsRow
            title={gt`Bot & channel notification rules`}
            description={gt`Choose which bots and channels notify you for all replies, only when they need your input or approval, or nothing, or mute them temporarily.`}
          >
            <div className="space-y-3 pt-1">
              {openBotEnvironments.map((environment) => (
                <EnvironmentNotificationMatrix
                  key={environment.environmentId}
                  environment={environment}
                  showEnvironmentLabel={openBotEnvironments.length > 1}
                />
              ))}
            </div>
          </SettingsRow>
        </>
      ) : null}
    </>
  );
}
