import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_AGENT_DEFAULT_CHOICES,
  OPENBOT_AGENT_DEFAULT_SETTING_KEYS,
  OPENBOT_AGENT_DEFAULTS_LIMITS,
  OPENBOT_AGENT_MEMORY_LIMITS,
  OPENBOT_CLAUDE_COMPACT_WINDOW_CHOICES,
  OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS,
  OPENBOT_DEFAULT_AGENT_DEFAULTS,
  OPENBOT_DEFAULT_BUSY_MESSAGE_MODE,
  OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS,
  OPENBOT_MEDIA_APPROVAL_CREDITS_MAX,
  OPENBOT_MEDIA_APPROVAL_CREDITS_MIN,
  type OpenBotAgentDefaultChoice,
  type OpenBotAgentDefaultSetting,
  type OpenBotAgentDefaultsOverview,
  type OpenBotAgentDefaultsPatch,
  type OpenBotAgentMemoryLimit,
  type OpenBotBusyMessageMode,
  type OpenBotContextCompactionSize,
  type OpenBotContextCompactionSizeProvider,
  type OpenBotMediaApprovalCreditsSetting,
} from "@t3tools/contracts/openbotAdminPolicies";
import { Link } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  BrainIcon,
  CoinsIcon,
  CpuIcon,
  LayersIcon,
  MonitorSmartphoneIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function formatCompactTokens(tokens: number | null, autoLabel: string): string {
  if (tokens === null) return autoLabel;
  if (tokens >= 1_000_000)
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1_000)}k`;
}

function parseCreditsNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < OPENBOT_MEDIA_APPROVAL_CREDITS_MIN ||
    parsed > OPENBOT_MEDIA_APPROVAL_CREDITS_MAX
  ) {
    return null;
  }
  return parsed;
}

function resolveAgentChoice(
  agent: {
    readonly allowAutomation: boolean | null;
    readonly allowNewChat: boolean | null;
    readonly quickAcknowledgement: boolean | null;
    readonly busyMessageMode: OpenBotBusyMessageMode | null;
  },
  setting: OpenBotAgentDefaultSetting,
): OpenBotAgentDefaultChoice {
  if (setting === "busyMessageMode") {
    if (agent.busyMessageMode === null) return "default";
    return agent.busyMessageMode === "steer" ? "on" : "off";
  }
  const value = agent[setting];
  if (value === null) return "default";
  return value ? "on" : "off";
}

export function ServerMemoryLimitSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const policiesResult = useAtomValue(
    serverEnvironment.openbotAdminPolicies({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);
  const [busy, setBusy] = useState(false);

  const snapshot = AsyncResult.getOrElse(policiesResult, () => null);
  const currentLimit: OpenBotAgentMemoryLimit = snapshot?.policies.agentMemoryLimit ?? 256;

  const handleSelectLimit = async (raw: string | null) => {
    if (!raw || !canManage || busy) return;
    const parsed = Number.parseInt(raw, 10);
    const matched = OPENBOT_AGENT_MEMORY_LIMITS.find((choice) => choice === parsed);
    if (!matched || matched === currentLimit) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "updatePolicies", patch: { agentMemoryLimit: matched } },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Updated agent memory limit` });
    }
  };

  return (
    <SettingsSection
      id="server-memory-limit"
      title={gt`Memory limit`}
      icon={<BrainIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Maximum number of active memories each bot can keep on this server before older entries
          are archived.
        </T>
      }
    >
      <SettingsRow
        title={gt`Memories per bot`}
        description={gt`Applies to all bots running on this environment.`}
        control={
          <Select
            value={String(currentLimit)}
            disabled={!canManage || busy || snapshot === null}
            onValueChange={(value) => void handleSelectLimit(value)}
          >
            <SelectTrigger size="sm" aria-label={gt`Memories per bot`}>
              <SelectValue>{(value: string) => value}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {OPENBOT_AGENT_MEMORY_LIMITS.map((limit) => (
                <SelectItem key={limit} value={String(limit)}>
                  {String(limit)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

export function ServerMediaApprovalSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const canManage = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const canToggleMute = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId, {
      _tag: "setCreditsAskMuted",
      muted: true,
    }),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);
  const runRead = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const fetchRead = useStableCallback(runRead);

  const [settings, setSettings] = useState<OpenBotMediaApprovalCreditsSetting>(
    OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS,
  );
  const [askMuted, setAskMuted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [creditsDraft, setCreditsDraft] = useState<string | null>(null);
  const [imageModelDraft, setImageModelDraft] = useState<string | null>(null);
  const [videoModelDraft, setVideoModelDraft] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads server media approval policy and credits mute preference from Wave 1 admin policies RPC.
  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchRead({ environmentId, input: { _tag: "getMediaApprovalCredits" } }),
      fetchRead({ environmentId, input: { _tag: "readCreditsAskMuted" } }),
    ]).then(([mediaResult, mutedResult]) => {
      if (!active) return;
      if (mediaResult._tag === "Success" && mediaResult.value._tag === "mediaApprovalCredits") {
        setSettings(mediaResult.value.settings);
      }
      if (mutedResult._tag === "Success" && mutedResult.value._tag === "creditsAskMuted") {
        setAskMuted(mutedResult.value.muted);
      }
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [environmentId, fetchRead]);

  const updatePolicy = async (
    patch: Partial<OpenBotMediaApprovalCreditsSetting>,
    title: string,
  ) => {
    if (!canManage || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "updateMediaApprovalCredits", patch },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "mediaApprovalCredits") {
      setSettings(result.value.settings);
      toastManager.add({ type: "success", title });
    }
  };

  const commitCreditsThreshold = () => {
    const raw = creditsDraft ?? String(settings.credits);
    setCreditsDraft(null);
    const parsed = parseCreditsNumber(raw);
    if (parsed === null || parsed === settings.credits) return;
    void updatePolicy({ credits: parsed }, gt`Updated media approval credit threshold`);
  };

  const commitModel = (field: "imageModel" | "videoModel", raw: string) => {
    const trimmed = raw.trim();
    const nextValue = trimmed.length > 0 ? trimmed : null;
    if (field === "imageModel") {
      setImageModelDraft(null);
      if (nextValue === settings.imageModel) return;
      void updatePolicy({ imageModel: nextValue }, gt`Updated default image model`);
    } else {
      setVideoModelDraft(null);
      if (nextValue === settings.videoModel) return;
      void updatePolicy({ videoModel: nextValue }, gt`Updated default video model`);
    }
  };

  const handleToggleCreditsAskMuted = async (muted: boolean) => {
    if (!canToggleMute || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setCreditsAskMuted", muted },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "creditsAskMuted") {
      setAskMuted(result.value.muted);
      toastManager.add({ type: "success", title: gt`Updated credits prompt preference` });
    }
  };

  const shownCredits = creditsDraft ?? String(settings.credits);
  const shownImageModel = imageModelDraft ?? settings.imageModel ?? "";
  const shownVideoModel = videoModelDraft ?? settings.videoModel ?? "";

  return (
    <SettingsSection
      id="server-media-approval"
      title={gt`Media generation & credits policy`}
      icon={<CoinsIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Control whether bots can spend credits on generated images and videos, set the approval
          threshold, and choose default media models.
        </T>
      }
    >
      <SettingsRow
        title={gt`Allow bots to spend credits on media`}
        description={gt`When turned off, media tools hold and display a Credits Hold card until enabled.`}
        control={
          <Switch
            checked={settings.agents}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Allow bots to spend credits on media`}
            onCheckedChange={(checked) =>
              void updatePolicy(
                { agents: Boolean(checked) },
                gt`Updated bot media credit permission`,
              )
            }
          />
        }
      />
      {settings.agents ? (
        <SettingsRow
          title={gt`Ask for approval above`}
          description={gt`Media requests costing more than this credit amount pause for explicit approval (0 asks every time).`}
          control={
            <div className="flex items-center gap-2">
              <div className="w-24">
                <Input
                  size="sm"
                  type="text"
                  inputMode="numeric"
                  aria-label={gt`Media approval credit threshold`}
                  disabled={!canManage || busy || !loaded}
                  value={shownCredits}
                  onChange={(event) => setCreditsDraft(event.target.value)}
                  onBlur={commitCreditsThreshold}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                />
              </div>
              <span className="text-xs text-muted-foreground">
                <T>credits</T>
              </span>
            </div>
          }
        />
      ) : null}
      <SettingsRow
        title={gt`Ask when blocked on credits`}
        description={gt`Show an interactive credits hold prompt in chat when balance or policy stops media generation.`}
        control={
          <Switch
            checked={settings.askWhenBlocked}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Ask when blocked on credits`}
            onCheckedChange={(checked) =>
              void updatePolicy(
                { askWhenBlocked: Boolean(checked) },
                gt`Updated blocked credits prompt policy`,
              )
            }
          />
        }
      />
      <SettingsRow
        title={gt`Mute personal credits prompts`}
        description={gt`Stop asking to use your personal credits when workspace balance is low.`}
        control={
          <Switch
            checked={askMuted}
            disabled={!canToggleMute || busy || !loaded}
            aria-label={gt`Mute personal credits prompts`}
            onCheckedChange={(checked) => void handleToggleCreditsAskMuted(Boolean(checked))}
          />
        }
      />
      <SettingsRow
        title={gt`Default image model`}
        description={gt`Optional model slug preferred when bots generate images (leave blank for automatic).`}
        control={
          <div className="w-48">
            <Input
              size="sm"
              placeholder={gt`Automatic`}
              disabled={!canManage || busy || !loaded}
              aria-label={gt`Default image model`}
              value={shownImageModel}
              onChange={(event) => setImageModelDraft(event.target.value)}
              onBlur={() => commitModel("imageModel", shownImageModel)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </div>
        }
      />
      <SettingsRow
        title={gt`Default video model`}
        description={gt`Optional model slug preferred when bots generate videos (leave blank for automatic).`}
        control={
          <div className="w-48">
            <Input
              size="sm"
              placeholder={gt`Automatic`}
              disabled={!canManage || busy || !loaded}
              aria-label={gt`Default video model`}
              value={shownVideoModel}
              onChange={(event) => setVideoModelDraft(event.target.value)}
              onBlur={() => commitModel("videoModel", shownVideoModel)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}

export function ServerAgentDefaultsSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);
  const runRead = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const fetchRead = useStableCallback(runRead);

  const [overview, setOverview] = useState<OpenBotAgentDefaultsOverview>({
    defaults: OPENBOT_DEFAULT_AGENT_DEFAULTS,
    busyMessageMode: OPENBOT_DEFAULT_BUSY_MESSAGE_MODE,
    agents: [],
  });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runsPerHourDraft, setRunsPerHourDraft] = useState<string | null>(null);
  const [planDelayDraft, setPlanDelayDraft] = useState<string | null>(null);
  const [planCardByAgent, setPlanCardByAgent] = useState<Readonly<Record<string, boolean>>>({});

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches server-wide agent defaults overview and per-bot plan card overrides from Wave 1 admin policies RPC.
  useEffect(() => {
    let active = true;
    void fetchRead({ environmentId, input: { _tag: "getAgentDefaults" } }).then((result) => {
      if (!active) return;
      if (result._tag === "Success" && result.value._tag === "agentDefaults") {
        setOverview(result.value.overview);
      }
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [environmentId, fetchRead]);

  const botIdsKey = bots.map((bot) => bot.id).join("\0");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads per-bot quick-acknowledgement plan card settings for visible bots.
  useEffect(() => {
    if (!botIdsKey) return;
    let active = true;
    const ids = botIdsKey.split("\0");
    void Promise.all(
      ids.map(async (agentId) => {
        const result = await fetchRead({
          environmentId,
          input: { _tag: "getPlanCard", agentId },
        });
        return result._tag === "Success" && result.value._tag === "planCard"
          ? ([agentId, result.value.quickAcknowledgement] as const)
          : null;
      }),
    ).then((entries) => {
      if (!active) return;
      const next: Record<string, boolean> = {};
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1];
      }
      setPlanCardByAgent(next);
    });
    return () => {
      active = false;
    };
  }, [environmentId, botIdsKey, fetchRead]);

  const updateDefaults = async (patch: OpenBotAgentDefaultsPatch, title: string) => {
    if (!canManage || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "updateAgentDefaults", patch },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "agentDefaults") {
      setOverview(result.value.overview);
      toastManager.add({ type: "success", title });
    }
  };

  const updateAgentChoice = async (
    agentId: string,
    setting: OpenBotAgentDefaultSetting,
    choice: OpenBotAgentDefaultChoice,
  ) => {
    if (!canManage || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setAgentDefaultChoice", agentIds: [agentId], setting, choice },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "agentDefaults") {
      setOverview(result.value.overview);
      toastManager.add({ type: "success", title: gt`Updated bot default override` });
    }
  };

  const updatePlanCard = async (agentId: string, quickAcknowledgement: boolean) => {
    if (!canManage || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "updatePlanCard", agentId, quickAcknowledgement },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "planCard") {
      setPlanCardByAgent((prev) => ({
        ...prev,
        [agentId]:
          result.value._tag === "planCard"
            ? result.value.quickAcknowledgement
            : quickAcknowledgement,
      }));
      toastManager.add({ type: "success", title: gt`Updated plan card setting` });
    }
  };

  const commitRunsPerHour = () => {
    const raw = runsPerHourDraft ?? String(overview.defaults.automationRunsPerHour);
    setRunsPerHourDraft(null);
    const parsed = Number.parseInt(raw.trim(), 10);
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < OPENBOT_AGENT_DEFAULTS_LIMITS.minAutomationRunsPerHour ||
      parsed > OPENBOT_AGENT_DEFAULTS_LIMITS.maxAutomationRunsPerHour ||
      parsed === overview.defaults.automationRunsPerHour
    ) {
      return;
    }
    void updateDefaults({ automationRunsPerHour: parsed }, gt`Updated automation rate limit`);
  };

  const commitPlanDelaySeconds = () => {
    const fallbackSec =
      overview.defaults.planStartAfterMs === null
        ? ""
        : String(Math.round(overview.defaults.planStartAfterMs / 1_000));
    const raw = (planDelayDraft ?? fallbackSec).trim();
    setPlanDelayDraft(null);
    if (raw === "") {
      if (overview.defaults.planStartAfterMs !== null) {
        void updateDefaults({ planStartAfterMs: null }, gt`Disabled automatic plan start delay`);
      }
      return;
    }
    const seconds = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(seconds) || seconds < 5) return;
    const ms = seconds * 1_000;
    if (ms === overview.defaults.planStartAfterMs) return;
    void updateDefaults({ planStartAfterMs: ms }, gt`Updated plan start delay`);
  };

  const settingLabel = (setting: OpenBotAgentDefaultSetting): string => {
    switch (setting) {
      case "allowAutomation":
        return gt`Automation`;
      case "allowNewChat":
        return gt`New chats`;
      case "quickAcknowledgement":
        return gt`Plan card`;
      case "busyMessageMode":
        return gt`Busy mode`;
    }
  };

  const choiceLabel = (setting: OpenBotAgentDefaultSetting, choice: OpenBotAgentDefaultChoice) => {
    if (choice === "default") return gt`Default`;
    if (setting === "busyMessageMode") {
      return choice === "on" ? gt`Steer` : gt`Queue`;
    }
    return choice === "on" ? gt`On` : gt`Off`;
  };

  const agentValuesById = new Map(overview.agents.map((entry) => [entry.agentId, entry]));
  const planDelaySecValue =
    planDelayDraft ??
    (overview.defaults.planStartAfterMs === null
      ? ""
      : String(Math.round(overview.defaults.planStartAfterMs / 1_000)));

  return (
    <SettingsSection
      id="server-agent-defaults"
      title={gt`Agent defaults & plan cards`}
      icon={<BotIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Server-wide defaults for new and existing bots, plus per-bot overrides for automation, new
          chats, quick-acknowledgement plan cards, and busy message routing.
        </T>
      }
    >
      <SettingsRow
        title={gt`Allow local scripts & automation by default`}
        description={gt`Permit bots to schedule routines and run local automation scripts unless overridden.`}
        control={
          <Switch
            checked={overview.defaults.allowAutomation}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Allow local scripts and automation by default`}
            onCheckedChange={(checked) =>
              void updateDefaults(
                { allowAutomation: Boolean(checked) },
                gt`Updated default automation policy`,
              )
            }
          />
        }
      />
      <SettingsRow
        title={gt`Allow bots to start new chats by default`}
        description={gt`Let bots proactively initiate fresh conversations when follow-ups or routines trigger.`}
        control={
          <Switch
            checked={overview.defaults.allowNewChat}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Allow bots to start new chats by default`}
            onCheckedChange={(checked) =>
              void updateDefaults(
                { allowNewChat: Boolean(checked) },
                gt`Updated default new-chat policy`,
              )
            }
          />
        }
      />
      <SettingsRow
        title={gt`Quick acknowledgement plan card by default`}
        description={gt`Show a brief acknowledgement and plan card before longer turns start executing.`}
        control={
          <Switch
            checked={overview.defaults.quickAcknowledgement}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Quick acknowledgement plan card by default`}
            onCheckedChange={(checked) =>
              void updateDefaults(
                { quickAcknowledgement: Boolean(checked) },
                gt`Updated default plan card policy`,
              )
            }
          />
        }
      />
      <SettingsRow
        title={gt`When a bot is busy`}
        description={gt`Choose whether follow-up messages steer the active turn or wait in the queue by default.`}
        control={
          <Select
            value={overview.busyMessageMode}
            disabled={!canManage || busy || !loaded}
            onValueChange={(value) => {
              if (value === "steer" || value === "queue") {
                void updateDefaults(
                  { busyMessageMode: value },
                  gt`Updated default busy message behavior`,
                );
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`When a bot is busy`}>
              <SelectValue>
                {(value: string) => (value === "queue" ? gt`Queue` : gt`Steer active turn`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="steer">{gt`Steer active turn`}</SelectItem>
              <SelectItem value="queue">{gt`Queue`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Plan card auto-start delay (seconds)`}
        description={gt`Seconds before a plan card automatically starts running (minimum 5s, blank for manual start).`}
        control={
          <div className="w-24">
            <Input
              size="sm"
              type="text"
              inputMode="numeric"
              placeholder={gt`Manual`}
              disabled={!canManage || busy || !loaded}
              aria-label={gt`Plan card auto-start delay in seconds`}
              value={planDelaySecValue}
              onChange={(event) => setPlanDelayDraft(event.target.value)}
              onBlur={commitPlanDelaySeconds}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </div>
        }
      />
      <SettingsRow
        title={gt`Automation runs per hour`}
        description={gt`Maximum routine and background automation runs allowed per hour across this server.`}
        control={
          <div className="w-24">
            <Input
              size="sm"
              type="text"
              inputMode="numeric"
              disabled={!canManage || busy || !loaded}
              aria-label={gt`Automation runs per hour`}
              value={runsPerHourDraft ?? String(overview.defaults.automationRunsPerHour)}
              onChange={(event) => setRunsPerHourDraft(event.target.value)}
              onBlur={commitRunsPerHour}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </div>
        }
      />
      <SettingsRow
        title={gt`Git commit co-author trailer`}
        description={gt`Include Co-authored-by attribution in git commits authored by bots by default.`}
        control={
          <Switch
            checked={overview.defaults.commitCoAuthor}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Git commit co-author trailer`}
            onCheckedChange={(checked) =>
              void updateDefaults(
                { commitCoAuthor: Boolean(checked) },
                gt`Updated default git co-author setting`,
              )
            }
          />
        }
      />

      {bots.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 px-4 py-3">
          <div className="text-xs font-medium text-foreground">
            <T>Per-bot overrides &amp; plan cards</T>
          </div>
          <div className="space-y-2">
            {bots.map((bot) => {
              const agentValues = agentValuesById.get(bot.id) ?? {
                agentId: bot.id,
                allowAutomation: null,
                allowNewChat: null,
                quickAcknowledgement: null,
                busyMessageMode: null,
              };
              const planCardEnabled =
                planCardByAgent[bot.id] ??
                agentValues.quickAcknowledgement ??
                overview.defaults.quickAcknowledgement;
              return (
                <div
                  key={bot.id}
                  className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{bot.name}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground">
                        <T>Plan card</T>
                      </span>
                      <Switch
                        checked={planCardEnabled}
                        disabled={!canManage || busy}
                        aria-label={gt`Plan card for ${{ name: bot.name }}`}
                        onCheckedChange={(checked) => void updatePlanCard(bot.id, Boolean(checked))}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {OPENBOT_AGENT_DEFAULT_SETTING_KEYS.map((settingKey) => {
                      const choice = resolveAgentChoice(agentValues, settingKey);
                      return (
                        <div key={settingKey} className="space-y-1">
                          <div className="text-2xs text-muted-foreground">
                            {settingLabel(settingKey)}
                          </div>
                          <Select
                            value={choice}
                            disabled={!canManage || busy}
                            onValueChange={(value) => {
                              if (value === "default" || value === "on" || value === "off") {
                                void updateAgentChoice(bot.id, settingKey, value);
                              }
                            }}
                          >
                            <SelectTrigger
                              size="xs"
                              aria-label={`${bot.name} ${settingLabel(settingKey)}`}
                            >
                              <SelectValue>
                                {(val: string) =>
                                  choiceLabel(settingKey, val as OpenBotAgentDefaultChoice)
                                }
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {OPENBOT_AGENT_DEFAULT_CHOICES.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {choiceLabel(settingKey, option)}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}

export function ServerBrowserComputerSharingSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const canManage = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);
  const runRead = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const fetchRead = useStableCallback(runRead);

  const [sharing, setSharing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads server browser/computer sharing policy from Wave 1 admin policies RPC.
  useEffect(() => {
    let active = true;
    void fetchRead({
      environmentId,
      input: { _tag: "getBrowserComputerSharing", serverId: environmentId },
    }).then((result) => {
      if (!active) return;
      if (result._tag === "Success" && result.value._tag === "browserComputerSharing") {
        setSharing(result.value.sharing);
      }
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [environmentId, fetchRead]);

  const handleToggle = async (next: boolean) => {
    if (!canManage || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "setBrowserComputerSharing",
        sharing: next,
        serverId: environmentId,
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "browserComputerSharing") {
      setSharing(result.value.sharing);
      toastManager.add({
        type: "success",
        title: gt`Updated browser & computer sharing policy`,
      });
    }
  };

  return (
    <SettingsSection
      id="server-browser-computer-sharing"
      title={gt`Browser & computer sharing`}
      icon={<MonitorSmartphoneIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Allow remote browser sessions and computer-use bridges to share this server&apos;s
          authenticated browser profiles with connected clients.
        </T>
      }
    >
      <SettingsRow
        title={gt`Share browser & computer access`}
        description={gt`When enabled, authorized remote members can attach to hosted browser profiles and desktop sessions.`}
        control={
          <Switch
            checked={sharing}
            disabled={!canManage || busy || !loaded}
            aria-label={gt`Share browser and computer access`}
            onCheckedChange={(checked) => void handleToggle(Boolean(checked))}
          />
        }
      />
    </SettingsSection>
  );
}

export function ServerProviderPoliciesSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const canManage = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);
  const runRead = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const fetchRead = useStableCallback(runRead);

  const [claudeWindow, setClaudeWindow] = useState<number | null>(null);
  const [compactionSizes, setCompactionSizes] = useState<readonly OpenBotContextCompactionSize[]>(
    [],
  );
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads Claude compact window and per-provider context compaction sizes from Wave 1 admin policies RPC.
  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchRead({ environmentId, input: { _tag: "getClaudeCompactWindow" } }),
      fetchRead({ environmentId, input: { _tag: "getContextCompactionSizes" } }),
    ]).then(([claudeRes, sizesRes]) => {
      if (!active) return;
      if (claudeRes._tag === "Success" && claudeRes.value._tag === "claudeCompactWindow") {
        setClaudeWindow(claudeRes.value.tokens);
      }
      if (sizesRes._tag === "Success" && sizesRes.value._tag === "contextCompactionSizes") {
        setCompactionSizes(sizesRes.value.sizes);
      }
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [environmentId, fetchRead]);

  const handleClaudeWindowChange = async (raw: string | null) => {
    if (!raw || !canManage || busy) return;
    const tokens = raw === "auto" ? null : Number.parseInt(raw, 10);
    if (tokens !== null && !Number.isSafeInteger(tokens)) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setClaudeCompactWindow", tokens },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "claudeCompactWindow") {
      setClaudeWindow(result.value.tokens);
      toastManager.add({ type: "success", title: gt`Updated Claude compaction window` });
    }
  };

  const handleProviderSizeChange = async (
    provider: OpenBotContextCompactionSizeProvider,
    raw: string | null,
  ) => {
    if (!raw || !canManage || busy) return;
    const tokens = raw === "auto" ? null : Number.parseInt(raw, 10);
    if (tokens !== null && !Number.isSafeInteger(tokens)) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setContextCompactionSize", provider, tokens },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "contextCompactionSizes") {
      setCompactionSizes(result.value.sizes);
      toastManager.add({
        type: "success",
        title: gt`Updated compaction size for ${{ provider }}`,
      });
    }
  };

  const sizeByProvider = new Map(compactionSizes.map((entry) => [entry.provider, entry.tokens]));
  const autoLabel = gt`Automatic`;

  return (
    <SettingsSection
      id="server-provider-policies"
      title={gt`Provider compaction & model visibility`}
      icon={<CpuIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Configure Claude&apos;s automatic compaction window, per-provider context compaction
          thresholds, and visible models on this server.
        </T>
      }
    >
      <SettingsRow
        title={gt`Claude compact window`}
        description={gt`Target token budget before Claude conversations automatically compact context.`}
        control={
          <Select
            value={claudeWindow === null ? "auto" : String(claudeWindow)}
            disabled={!canManage || busy || !loaded}
            onValueChange={(value) => void handleClaudeWindowChange(value)}
          >
            <SelectTrigger size="sm" aria-label={gt`Claude compact window`}>
              <SelectValue>
                {(val: string) =>
                  val === "auto"
                    ? autoLabel
                    : formatCompactTokens(Number.parseInt(val, 10), autoLabel)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {OPENBOT_CLAUDE_COMPACT_WINDOW_CHOICES.map((choice) => (
                <SelectItem
                  key={choice === null ? "auto" : String(choice)}
                  value={choice === null ? "auto" : String(choice)}
                >
                  {formatCompactTokens(choice, autoLabel)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      <div className="space-y-2 border-t border-border/60 px-4 py-3">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <T>Per-provider context compaction sizes</T>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS.map((provider) => {
            const currentTokens = sizeByProvider.get(provider) ?? null;
            return (
              <div
                key={provider}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium capitalize text-foreground">{provider}</span>
                  {currentTokens !== null ? (
                    <Badge size="sm" variant="secondary">
                      {formatCompactTokens(currentTokens, autoLabel)}
                    </Badge>
                  ) : null}
                </div>
                <Select
                  value={currentTokens === null ? "auto" : String(currentTokens)}
                  disabled={!canManage || busy || !loaded}
                  onValueChange={(value) => void handleProviderSizeChange(provider, value)}
                >
                  <SelectTrigger
                    size="xs"
                    aria-label={gt`Context compaction size for ${{ provider }}`}
                  >
                    <SelectValue>
                      {(val: string) =>
                        val === "auto"
                          ? autoLabel
                          : formatCompactTokens(Number.parseInt(val, 10), autoLabel)
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {OPENBOT_CLAUDE_COMPACT_WINDOW_CHOICES.map((choice) => (
                      <SelectItem
                        key={choice === null ? "auto" : String(choice)}
                        value={choice === null ? "auto" : String(choice)}
                      >
                        {formatCompactTokens(choice, autoLabel)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            );
          })}
        </div>
      </div>

      <SettingsRow
        title={gt`Model visibility`}
        description={gt`Hide, favorite, or reorder models offered to bots and members on this server.`}
        control={
          <Button
            size="sm"
            variant="outline"
            render={<Link to="/settings/providers" search={{ environmentId }} />}
          >
            <T>Manage models</T>
          </Button>
        }
      />
    </SettingsSection>
  );
}
