import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BellIcon,
  BellOffIcon,
  ExternalLinkIcon,
  PlusIcon,
  SendIcon,
  Trash2Icon,
  Volume2Icon,
} from "lucide-react";
import { useState } from "react";

import {
  type ActionSoundChoice,
  botMuteKey,
  channelMuteKey,
  isTimedMuteActive,
  type NotificationMatrixLevel,
  type NotificationSoundPreset,
  resolveBotIsOtherMember,
  useBotNotificationMatrixStore,
} from "../../botNotificationMatrixStore";
import { playActionSound } from "../../lib/actionSounds";
import { readOpenBotDesktopNotificationsBridge } from "../../openbotDesktopBridge";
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
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { ServerNotificationRulesSection } from "./OpenBotServerRuntimeSections";
import { toastManager } from "../ui/toast";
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

function playSoundPresetPreview(preset: NotificationSoundPreset) {
  if (preset === "silent" || typeof window === "undefined") return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { readonly webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    const freqMap: Readonly<Record<Exclude<NotificationSoundPreset, "silent">, number>> = {
      default: 660,
      chime: 880,
      ping: 1046,
      subtle: 520,
    };
    osc.type = preset === "subtle" ? "sine" : "triangle";
    osc.frequency.setValueAtTime(freqMap[preset], now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 350);
  } catch {
    // Ignore audio context errors on restricted browsers.
  }
}

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <SettingsRow
      {...searchableSetting("thread-notifications")}
      description={
        permissionMessage ??
        gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while Bud Code is open.`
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
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Thread notifications`}>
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
  );
}

export function NotificationAdvancedRows() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const openBotEnvironments = useOpenBotEnvironments();
  const onlyMyAgents = useBotNotificationMatrixStore((state) => state.onlyMyAgents);
  const setOnlyMyAgents = useBotNotificationMatrixStore((state) => state.setOnlyMyAgents);
  const showMessagePreview = useBotNotificationMatrixStore(
    (state) => state.showMessagePreview ?? true,
  );
  const setShowMessagePreview = useBotNotificationMatrixStore(
    (state) => state.setShowMessagePreview,
  );
  const soundPreset = useBotNotificationMatrixStore((state) => state.soundPreset ?? "default");
  const setSoundPreset = useBotNotificationMatrixStore((state) => state.setSoundPreset);
  const soundFeedback = useBotNotificationMatrixStore((state) => state.soundFeedback ?? false);
  const setSoundFeedback = useBotNotificationMatrixStore((state) => state.setSoundFeedback);
  const soundTheme = useBotNotificationMatrixStore((state) => state.soundTheme ?? "default");
  const setSoundTheme = useBotNotificationMatrixStore((state) => state.setSoundTheme);
  const actionSoundValue: ActionSoundChoice = soundFeedback ? soundTheme : "off";
  const customRules = useBotNotificationMatrixStore((state) => state.customRules ?? []);
  const addCustomRule = useBotNotificationMatrixStore((state) => state.addCustomRule);
  const removeCustomRule = useBotNotificationMatrixStore((state) => state.removeCustomRule);
  const [testingNotification, setTestingNotification] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleLevel, setNewRuleLevel] = useState<NotificationMatrixLevel>("all");
  const [newRuleSound, setNewRuleSound] = useState(true);
  const desktopNotifications = readOpenBotDesktopNotificationsBridge();

  const handleClearHistory = async () => {
    const clearHistory = desktopNotifications?.clearHistory;
    if (!clearHistory || clearingHistory) return;
    setClearingHistory(true);
    const result = await settlePromise(() => clearHistory());
    setClearingHistory(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not clear notification history`,
      });
      return;
    }
    toastManager.add({
      type: result.value ? "success" : "info",
      title: gt`Notification history cleared`,
    });
  };

  const handleOpenSystemSettings = async () => {
    if (!desktopNotifications?.openSettings) return;
    await desktopNotifications.openSettings().catch(() => false);
  };

  const soundPresetLabel = (preset: NotificationSoundPreset): string => {
    switch (preset) {
      case "default":
        return gt`Default`;
      case "chime":
        return gt`Chime`;
      case "ping":
        return gt`Ping`;
      case "subtle":
        return gt`Subtle`;
      case "silent":
        return gt`Silent`;
    }
  };

  const actionSoundLabel = (choice: ActionSoundChoice): string => {
    switch (choice) {
      case "off":
        return gt`Off`;
      case "default":
        return gt`Default`;
      case "mech":
        return gt`Mechanical`;
      case "bubble":
        return gt`Bubble`;
      case "press":
        return gt`Press`;
    }
  };

  const playActionSoundPreview = (choice: ActionSoundChoice) => {
    if (choice === "off") return;
    playActionSound("success", { theme: choice, force: true });
  };

  const handleTestNotification = async () => {
    setTestingNotification(true);
    playSoundPresetPreview(soundPreset);
    const desktopBridge = readOpenBotDesktopNotificationsBridge();
    if (desktopBridge) {
      const sent = await desktopBridge.sendTest().catch(() => false);
      setTestingNotification(false);
      toastManager.add({
        type: sent ? "success" : "info",
        title: sent ? gt`Test notification sent` : gt`Desktop notification could not be displayed`,
      });
      return;
    }

    if (typeof Notification !== "undefined" && window.isSecureContext) {
      let permission = Notification.permission;
      if (permission === "default") {
        const res = await settlePromise(() => Notification.requestPermission());
        if (res._tag === "Success") permission = res.value;
      }
      if (permission === "granted") {
        const preview = new Notification(gt`Test notification`, {
          body: showMessagePreview
            ? gt`Notifications are working on this device.`
            : gt`New activity (preview hidden).`,
          silent: soundPreset === "silent",
        });
        void preview;
        setTestingNotification(false);
        toastManager.add({ type: "success", title: gt`Test notification sent` });
        return;
      }
    }

    setTestingNotification(false);
    toastManager.add({
      type: "info",
      title: gt`Enable browser or desktop notifications to preview system alerts`,
    });
  };

  const handleAddCustomRule = () => {
    const pattern = newRulePattern.trim();
    if (!pattern) return;
    if (newRuleSound) unlockNotificationAudio();
    addCustomRule({ pattern, level: newRuleLevel, sound: newRuleSound });
    setNewRulePattern("");
  };

  return (
    <>
      <SettingsRow
        id={searchableSetting("bot-notifications").id}
        title={gt`Show message previews`}
        description={gt`Include message snippets in desktop notification banners. Turn off for private lock-screen alerts.`}
        devicePreference
        control={
          <Switch
            checked={showMessagePreview}
            onCheckedChange={(checked) => setShowMessagePreview(Boolean(checked))}
            aria-label={gt`Show message previews`}
          />
        }
      />
      <SettingsRow
        title={gt`Notification sound`}
        description={gt`Choose the audio cue played when a bot or channel notifies you.`}
        devicePreference
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={soundPreset}
              onValueChange={(value) => {
                if (
                  value === "default" ||
                  value === "chime" ||
                  value === "ping" ||
                  value === "subtle" ||
                  value === "silent"
                ) {
                  setSoundPreset(value);
                  playSoundPresetPreview(value);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={gt`Notification sound`}>
                <SelectValue>{soundPresetLabel(soundPreset)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {(["default", "chime", "ping", "subtle", "silent"] as const).map((preset) => (
                  <SelectItem key={preset} value={preset}>
                    {soundPresetLabel(preset)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={soundPreset === "silent"}
              onClick={() => playSoundPresetPreview(soundPreset)}
            >
              <Volume2Icon className="size-3.5" aria-hidden />
              <T>Preview</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={testingNotification}
              onClick={() => void handleTestNotification()}
            >
              <SendIcon className="size-3.5" aria-hidden />
              {testingNotification ? <T>Sending…</T> : <T>Test notification</T>}
            </Button>
            {desktopNotifications?.clearHistory ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={clearingHistory}
                onClick={() => void handleClearHistory()}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                <T>Clear history</T>
              </Button>
            ) : null}
            {desktopNotifications?.openSettings ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void handleOpenSystemSettings()}
              >
                <ExternalLinkIcon className="size-3.5" aria-hidden />
                <T>System settings</T>
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title={gt`Action sounds`}
        description={gt`Play subtle UI feedback sounds for button presses and workspace actions.`}
        devicePreference
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={actionSoundValue}
              onValueChange={(value) => {
                if (value === "off") {
                  if (soundFeedback) playActionSound("close", { force: true });
                  setSoundFeedback(false);
                  return;
                }
                if (
                  value === "default" ||
                  value === "mech" ||
                  value === "bubble" ||
                  value === "press"
                ) {
                  setSoundFeedback(true);
                  setSoundTheme(value);
                  playActionSoundPreview(value);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={gt`Action sounds`}>
                <SelectValue>{actionSoundLabel(actionSoundValue)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {(["off", "default", "mech", "bubble", "press"] as const).map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {actionSoundLabel(choice)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={actionSoundValue === "off"}
              onClick={() => playActionSoundPreview(actionSoundValue)}
            >
              <Volume2Icon className="size-3.5" aria-hidden />
              <T>Preview</T>
            </Button>
          </div>
        }
      />
      <SettingsRow
        id="bot-custom-notification-rules"
        title={gt`Keyword & mention overrides`}
        description={gt`Match keywords, @mentions, or topic tags to override notification delivery and sound.`}
        devicePreference
      >
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-44 flex-1">
              <Input
                size="sm"
                value={newRulePattern}
                aria-label={gt`Rule keyword or pattern`}
                placeholder={gt`Keyword or phrase (e.g. urgent, deploy, invoice)`}
                onChange={(event) => setNewRulePattern(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleAddCustomRule();
                  }
                }}
              />
            </div>
            <LevelSelector
              ariaLabel={gt`New rule notification level`}
              value={newRuleLevel}
              onChange={setNewRuleLevel}
            />
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch
                checked={newRuleSound}
                onCheckedChange={(checked) => setNewRuleSound(Boolean(checked))}
                aria-label={gt`Play sound for custom rule`}
              />
              <T>Sound</T>
            </label>
            <Button
              type="button"
              size="xs"
              disabled={!newRulePattern.trim()}
              onClick={handleAddCustomRule}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Add rule</T>
            </Button>
          </div>
          {customRules.length > 0 ? (
            <ul className="divide-y divide-border/60 rounded-md border border-border/60 bg-background/70">
              {customRules.map((rule) => (
                <li
                  key={rule.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-xs"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate font-mono font-medium text-foreground">
                      {rule.pattern}
                    </span>
                    <Badge size="sm" variant="secondary">
                      {rule.level === "all" ? (
                        <T>All</T>
                      ) : rule.level === "needs-me" ? (
                        <T>Needs me</T>
                      ) : (
                        <T>Nothing</T>
                      )}
                    </Badge>
                    {rule.sound ? (
                      <Badge size="sm" variant="outline">
                        <T>Sound</T>
                      </Badge>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Delete rule ${{ pattern: rule.pattern }}`}
                    onClick={() => removeCustomRule(rule.id)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </SettingsRow>
      <SettingsRow
        id="bot-channel-notification-rules"
        title={gt`Only my agents`}
        description={
          <T>
            Silence direct notifications, questions, and approvals from agents belonging to other
            members or hidden bots. Messages in channels you joined still notify you.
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
      {openBotEnvironments.length > 0 ? (
        <>
          <SettingsRow
            title={gt`Per-bot & channel levels`}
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
          {openBotEnvironments.map((environment) => (
            <ServerNotificationRulesSection
              key={`notif-rules:${environment.environmentId}`}
              environmentId={environment.environmentId}
              environmentLabel={openBotEnvironments.length > 1 ? environment.label : undefined}
            />
          ))}
        </>
      ) : null}
    </>
  );
}
