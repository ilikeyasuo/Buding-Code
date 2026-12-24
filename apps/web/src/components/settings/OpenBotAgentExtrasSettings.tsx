import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotAgentExtrasResult,
  OpenBotAgentExtrasSnapshot,
} from "@t3tools/contracts/openbotAgentExtras";
import type {
  OpenBotCustomWidget,
  OpenBotCustomWidgetAccent,
  OpenBotCustomWidgetLayout,
  OpenBotCustomWidgetRefreshMinutes,
} from "@t3tools/contracts/openbotWidgets";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { LayoutGridIcon, RefreshCwIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { CustomWidgetBodyPreview } from "../sidebar/CustomWidgetCard";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function widgetLayoutLabel(
  layout: OpenBotCustomWidgetLayout,
  gt: ReturnType<typeof useGT>,
): string {
  switch (layout) {
    case "number":
      return gt`Number`;
    case "progress":
      return gt`Progress`;
    case "list":
      return gt`List`;
    case "text":
      return gt`Text`;
    case "design":
      return gt`Custom design`;
  }
}

function refreshCadenceLabel(
  minutes: OpenBotCustomWidgetRefreshMinutes,
  gt: ReturnType<typeof useGT>,
): string {
  if (minutes < 60) {
    return gt`Every ${{ minutes }}m`;
  }
  const hours = Math.round(minutes / 60);
  return gt`Every ${{ hours }}h`;
}

const WIDGET_ACCENT_CLASSES: Record<
  OpenBotCustomWidgetAccent,
  { readonly dot: string; readonly bar: string; readonly stroke: string }
> = {
  blue: { dot: "bg-blue-500", bar: "bg-blue-500", stroke: "stroke-blue-500" },
  green: { dot: "bg-emerald-500", bar: "bg-emerald-500", stroke: "stroke-emerald-500" },
  orange: { dot: "bg-orange-500", bar: "bg-orange-500", stroke: "stroke-orange-500" },
  purple: { dot: "bg-purple-500", bar: "bg-purple-500", stroke: "stroke-purple-500" },
  pink: { dot: "bg-pink-500", bar: "bg-pink-500", stroke: "stroke-pink-500" },
  teal: { dot: "bg-teal-500", bar: "bg-teal-500", stroke: "stroke-teal-500" },
  red: { dot: "bg-red-500", bar: "bg-red-500", stroke: "stroke-red-500" },
  gray: {
    dot: "bg-muted-foreground",
    bar: "bg-muted-foreground",
    stroke: "stroke-muted-foreground",
  },
};

function useOpenBotAgentExtras(environmentId: EnvironmentId) {
  const gt = useGT();
  const messages = useMessages();
  const extrasResult = useAtomValue(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  const canManageExtras = useAtomValue(
    serverEnvironment.openbotAgentExtrasAction.permissionAtom(environmentId),
  );
  const runExtrasAction = useAtomCommand(serverEnvironment.openbotAgentExtrasAction);

  const [extrasBusy, setExtrasBusy] = useState(false);
  const [pendingSnapshot, setPendingSnapshot] = useState<{
    readonly base: OpenBotAgentExtrasSnapshot | null;
    readonly next: OpenBotAgentExtrasSnapshot;
  } | null>(null);

  const streamExtras = AsyncResult.getOrElse(extrasResult, () => null);
  const extras =
    pendingSnapshot !== null && pendingSnapshot.base === streamExtras
      ? pendingSnapshot.next
      : streamExtras;

  const applySnapshotResult = (res: AtomCommandResult<OpenBotAgentExtrasResult, unknown>) => {
    if (res._tag !== "Success") return;
    if (res.value._tag === "snapshot" || res.value._tag === "geminiLiveSession") {
      setPendingSnapshot({ base: streamExtras, next: res.value.snapshot });
    }
  };

  const showFailureToast = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  return {
    extrasResult,
    extras,
    canManageExtras,
    extrasBusy,
    setExtrasBusy,
    runExtrasAction,
    applySnapshotResult,
    showFailureToast,
  };
}

function useSectionEnvironmentSelection(initialEnvironmentId: EnvironmentId) {
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
  );
  const [selectedId, setSelectedId] = useState<EnvironmentId>(initialEnvironmentId);
  const activeEnvironmentId = connected.some((entry) => entry.environmentId === selectedId)
    ? selectedId
    : initialEnvironmentId;
  return { connected, activeEnvironmentId, setSelectedId };
}

function OpenBotSectionEnvironmentSelect({
  environments,
  value,
  onChange,
}: {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly value: EnvironmentId;
  readonly onChange: (next: EnvironmentId) => void;
}) {
  const gt = useGT();
  if (environments.length <= 1) return null;
  const activeLabel = environments.find((entry) => entry.environmentId === value)?.label ?? value;
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string" && next.length > 0) {
          onChange(next as EnvironmentId);
        }
      }}
    >
      <SelectTrigger size="xs" aria-label={gt`Environment`}>
        <SelectValue>{activeLabel}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end">
        {environments.map((entry) => (
          <SelectItem key={entry.environmentId} value={entry.environmentId}>
            {entry.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function OpenBotChatPromptingSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { connected, activeEnvironmentId, setSelectedId } =
    useSectionEnvironmentSelection(environmentId);
  const {
    extrasResult,
    extras,
    canManageExtras,
    extrasBusy,
    setExtrasBusy,
    runExtrasAction,
    applySnapshotResult,
    showFailureToast,
  } = useOpenBotAgentExtras(activeEnvironmentId);

  const handleTogglePromptSuggestions = async (enabled: boolean) => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId: activeEnvironmentId,
      input: { _tag: "setPromptSuggestions", enabled },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    showFailureToast(gt`Could not update prompt suggestions`, res);
  };

  const handleToggleApiReference = async (enabled: boolean) => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId: activeEnvironmentId,
      input: { _tag: "setApiReference", enabled },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    showFailureToast(gt`Could not update API reference setting`, res);
  };

  return (
    <SettingsSection
      id="agent-context-prompting"
      title={gt`Prompting & documentation`}
      headerAction={
        <OpenBotSectionEnvironmentSelect
          environments={connected}
          value={activeEnvironmentId}
          onChange={setSelectedId}
        />
      }
      description={
        <T>
          Follow-up prompt suggestions and automatic official API documentation lookups across Code
          and Bots.
        </T>
      }
    >
      {AsyncResult.isFailure(extrasResult) ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {formatEnvironmentQueryError(extrasResult.cause, messages) ??
            gt`Could not load agent settings.`}
        </p>
      ) : !extras ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          <T>Loading prompting settings...</T>
        </p>
      ) : (
        <>
          <SettingsRow
            title={gt`Prompt Suggestions`}
            description={
              <T>
                Generate quick next-step prompt suggestions after an assistant finishes a reply.
              </T>
            }
            control={
              <Switch
                checked={extras.promptSuggestions.enabled}
                disabled={!canManageExtras || extrasBusy}
                aria-label={gt`Prompt Suggestions`}
                onCheckedChange={(checked) => {
                  void handleTogglePromptSuggestions(checked);
                }}
              />
            }
          />
          <SettingsRow
            title={gt`Automatic API Reference Lookup`}
            description={
              <T>
                Attach relevant official API documentation when a prompt references supported SDKs
                or endpoints.
              </T>
            }
            control={
              <Switch
                checked={extras.apiReference.enabled}
                disabled={!canManageExtras || extrasBusy}
                aria-label={gt`Automatic API Reference Lookup`}
                onCheckedChange={(checked) => {
                  void handleToggleApiReference(checked);
                }}
              />
            }
          />
        </>
      )}
    </SettingsSection>
  );
}

export function OpenBotBackgroundCompactionSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const {
    extrasResult,
    extras,
    canManageExtras,
    extrasBusy,
    setExtrasBusy,
    runExtrasAction,
    applySnapshotResult,
    showFailureToast,
  } = useOpenBotAgentExtras(environmentId);

  const handleToggleBackgroundCompaction = async (enabled: boolean) => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId,
      input: { _tag: "setBackgroundCompaction", enabled },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    showFailureToast(gt`Could not update background compaction`, res);
  };

  return (
    <SettingsSection
      id="agent-background-compaction"
      title={gt`Background compaction`}
      description={
        <T>
          Shared automatic context management across Code and Bots before hitting model context
          limits.
        </T>
      }
    >
      {AsyncResult.isFailure(extrasResult) ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {formatEnvironmentQueryError(extrasResult.cause, messages) ??
            gt`Could not load compaction settings.`}
        </p>
      ) : !extras ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          <T>Loading compaction settings...</T>
        </p>
      ) : (
        <SettingsRow
          title={gt`Background Compaction`}
          description={
            <T>
              Automatically summarize long thread history in the background before hitting model
              context limits.
            </T>
          }
          control={
            <Switch
              checked={extras.backgroundCompaction.enabled}
              disabled={!canManageExtras || extrasBusy}
              aria-label={gt`Background Compaction`}
              onCheckedChange={(checked) => {
                void handleToggleBackgroundCompaction(checked);
              }}
            />
          }
        />
      )}
    </SettingsSection>
  );
}

export function OpenBotVoiceGeminiLiveSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [geminiKeyDraft, setGeminiKeyDraft] = useState("");
  const {
    extrasResult,
    extras,
    canManageExtras,
    extrasBusy,
    setExtrasBusy,
    runExtrasAction,
    applySnapshotResult,
    showFailureToast,
  } = useOpenBotAgentExtras(environmentId);

  const syncClientReadRepliesAloud = (
    res: AtomCommandResult<OpenBotAgentExtrasResult, unknown>,
  ) => {
    if (res._tag !== "Success") return;
    if (res.value._tag !== "snapshot" && res.value._tag !== "geminiLiveSession") return;
    const nextReadReplies = res.value.snapshot.voiceAudio.readRepliesAloud;
    const current = getClientSettings().readAloud;
    const nextProvider =
      nextReadReplies &&
      current.provider === "off" &&
      typeof window !== "undefined" &&
      "speechSynthesis" in window
        ? "system"
        : current.provider;
    if (current.readReplies === nextReadReplies && current.provider === nextProvider) return;
    updateClientSettings({
      readAloud: {
        ...current,
        readReplies: nextReadReplies,
        provider: nextProvider,
      },
    });
  };

  const handleToggleSpokenReplies = async (spokenReplies: boolean) => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId,
      input: { _tag: "setVoiceAudio", spokenReplies },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    syncClientReadRepliesAloud(res);
    showFailureToast(gt`Could not update spoken replies setting`, res);
  };

  const handleToggleVoiceProvider = async (provider: string, enabled: boolean) => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId,
      input: { _tag: "setVoiceAudio", provider, enabled },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    showFailureToast(gt`Could not update voice audio provider`, res);
  };

  const handleSaveGeminiLiveKey = async () => {
    const trimmed = geminiKeyDraft.trim();
    if (trimmed.length === 0) return;
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId,
      input: { _tag: "setGeminiLiveKey", apiKey: trimmed },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    if (res._tag === "Success") {
      setGeminiKeyDraft("");
      toastManager.add({ type: "success", title: gt`Gemini Live API key saved` });
    } else {
      showFailureToast(gt`Could not save Gemini Live API key`, res);
    }
  };

  const handleClearGeminiLiveKey = async () => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId,
      input: { _tag: "clearGeminiLiveKey" },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    if (res._tag === "Success") {
      setGeminiKeyDraft("");
      toastManager.add({ type: "info", title: gt`Gemini Live API key cleared` });
    } else {
      showFailureToast(gt`Could not clear Gemini Live API key`, res);
    }
  };

  const handleStopGeminiLive = async (sessionId: string) => {
    setExtrasBusy(true);
    const res = await runExtrasAction({
      environmentId,
      input: { _tag: "geminiLiveSessionStop", sessionId },
    });
    setExtrasBusy(false);
    applySnapshotResult(res);
    if (res._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Gemini Live session stopped` });
    } else {
      showFailureToast(gt`Could not stop Gemini Live session`, res);
    }
  };

  return (
    <SettingsSection
      id="agent-voice-gemini-live"
      title={gt`Spoken replies & Gemini Live`}
      description={
        <T>Configure spoken replies, read-aloud playback, and active Gemini Live voice calls.</T>
      }
    >
      {AsyncResult.isFailure(extrasResult) ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {formatEnvironmentQueryError(extrasResult.cause, messages) ??
            gt`Could not load voice settings.`}
        </p>
      ) : !extras ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          <T>Loading voice and Gemini Live status...</T>
        </p>
      ) : (
        <>
          <SettingsRow
            title={gt`Spoken Replies`}
            description={
              <T>
                Format assistant responses for natural speech. Enabling this turns on Read replies
                aloud automatically.
              </T>
            }
            control={
              <Switch
                checked={extras.voiceAudio.spokenReplies}
                disabled={!canManageExtras || extrasBusy}
                aria-label={gt`Spoken Replies`}
                onCheckedChange={(checked) => {
                  void handleToggleSpokenReplies(checked);
                }}
              />
            }
          />
          {extras.voiceAudio.available.length > 0 ? (
            <SettingsRow
              title={gt`Voice Audio Providers`}
              description={<T>Choose which voice-capable providers can synthesize spoken audio.</T>}
              control={
                <div className="flex flex-wrap items-center gap-2">
                  {extras.voiceAudio.available.map((provider) => {
                    const isEnabled = extras.voiceAudio.enabled.includes(provider);
                    return (
                      <div
                        key={provider}
                        className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-1"
                      >
                        <span className="text-xs font-medium text-foreground">{provider}</span>
                        <Switch
                          checked={isEnabled}
                          disabled={!canManageExtras || extrasBusy}
                          aria-label={gt`Enable voice audio for ${{ provider }}`}
                          onCheckedChange={(checked) => {
                            void handleToggleVoiceProvider(provider, checked);
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              }
            />
          ) : null}
          <SettingsRow
            title={gt`Gemini Live API Key`}
            description={
              extras.geminiLive.configured ? (
                extras.geminiLive.keySource === "env" ? (
                  <T>
                    Using the server environment GEMINI_API_KEY. Save a key below to override it.
                  </T>
                ) : extras.geminiLive.keyPreview ? (
                  <T>
                    Saved key (<Var>{extras.geminiLive.keyPreview}</Var>) is stored encrypted on
                    this server.
                  </T>
                ) : (
                  <T>A Gemini API key is configured for Gemini Live Voice calls.</T>
                )
              ) : (
                <T>Add a Google Gemini API key to enable Gemini Live Voice calls.</T>
              )
            }
            control={
              <Badge variant={extras.geminiLive.configured ? "success" : "outline"}>
                {extras.geminiLive.configured ? <T>Configured</T> : <T>Not configured</T>}
              </Badge>
            }
          >
            <form
              className="mt-2.5 flex flex-wrap items-center gap-2 pb-2"
              onSubmit={(event) => {
                event.preventDefault();
                void handleSaveGeminiLiveKey();
              }}
            >
              <div className="min-w-52 flex-1">
                <SecretInput
                  size="sm"
                  value={geminiKeyDraft}
                  configured={extras.geminiLive.configured}
                  disabled={!canManageExtras || extrasBusy}
                  maxLength={4096}
                  aria-label={gt`Gemini Live API Key`}
                  placeholder={gt`Enter Gemini API key`}
                  onChange={(event) => {
                    setGeminiKeyDraft(event.target.value);
                  }}
                />
              </div>
              <Button
                type="submit"
                size="sm"
                variant="default"
                disabled={!canManageExtras || extrasBusy || geminiKeyDraft.trim().length === 0}
              >
                <T>Save key</T>
              </Button>
              {extras.geminiLive.configured && extras.geminiLive.keySource !== "env" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canManageExtras || extrasBusy}
                  onClick={() => {
                    void handleClearGeminiLiveKey();
                  }}
                >
                  <T>Clear key</T>
                </Button>
              ) : null}
            </form>
          </SettingsRow>
          <SettingsRow
            title={gt`Gemini Live Voice`}
            description={
              extras.geminiLive.activeSessionId ? (
                extras.geminiLive.activeAgentId ? (
                  <T>
                    Live session active for agent <Var>{extras.geminiLive.activeAgentId}</Var>.
                  </T>
                ) : (
                  <T>Live session active.</T>
                )
              ) : extras.geminiLive.configured ? (
                <T>Gemini Live Voice is configured and ready for live calls.</T>
              ) : (
                <T>Add a Gemini API key above to enable Gemini Live Voice calls.</T>
              )
            }
            control={
              <div className="flex items-center gap-2">
                <Badge
                  variant={
                    extras.geminiLive.activeSessionId
                      ? "success"
                      : extras.geminiLive.configured
                        ? "secondary"
                        : "outline"
                  }
                >
                  {extras.geminiLive.activeSessionId ? (
                    <T>Active session</T>
                  ) : extras.geminiLive.configured ? (
                    <T>Configured</T>
                  ) : (
                    <T>Not configured</T>
                  )}
                </Badge>
                {extras.geminiLive.activeSessionId ? (
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={!canManageExtras || extrasBusy}
                    onClick={() => {
                      if (extras.geminiLive.activeSessionId) {
                        void handleStopGeminiLive(extras.geminiLive.activeSessionId);
                      }
                    }}
                  >
                    <SquareIcon className="size-3" />
                    <T>Stop session</T>
                  </Button>
                ) : null}
              </div>
            }
          />
        </>
      )}
    </SettingsSection>
  );
}

export function OpenBotHomeWidgetsSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { connected, activeEnvironmentId, setSelectedId } =
    useSectionEnvironmentSelection(environmentId);
  const widgetsResult = useAtomValue(
    serverEnvironment.openbotWidgets({ environmentId: activeEnvironmentId, input: {} }),
  );
  const canManageWidgets = useAtomValue(
    serverEnvironment.openbotWidgetsAction.permissionAtom(activeEnvironmentId),
  );
  const runWidgetsAction = useAtomCommand(serverEnvironment.openbotWidgetsAction);
  const [widgetBusyId, setWidgetBusyId] = useState<string | null>(null);
  const widgetsSnapshot = AsyncResult.getOrElse(widgetsResult, () => null);

  const handleRefreshWidget = async (widget: OpenBotCustomWidget) => {
    setWidgetBusyId(widget.id);
    const res = await runWidgetsAction({
      environmentId: activeEnvironmentId,
      input: { _tag: "refresh", widgetId: widget.id },
    });
    setWidgetBusyId(null);
    if (res._tag === "Success" && res.value._tag === "refreshed") {
      const outcome = res.value.result;
      if (outcome._tag === "refreshed") {
        toastManager.add({
          type: "success",
          title: gt`Refreshed ${{ widget: widget.name }}`,
        });
      } else if (outcome._tag === "failed") {
        toastManager.add({
          type: "error",
          title: gt`Refresh failed for ${{ widget: widget.name }}`,
          description: outcome.detail,
        });
      } else {
        toastManager.add({
          type: "info",
          title: gt`Widget ${{ widget: widget.name }} cannot refresh right now`,
        });
      }
    }
  };

  const handleToggleWidgetAutoRefresh = async (widget: OpenBotCustomWidget, on: boolean) => {
    setWidgetBusyId(widget.id);
    await runWidgetsAction({
      environmentId: activeEnvironmentId,
      input: {
        _tag: "autoRefresh",
        widgetId: widget.id,
        on,
      },
    });
    setWidgetBusyId(null);
  };

  const handleRemoveWidget = async (widget: OpenBotCustomWidget) => {
    setWidgetBusyId(widget.id);
    const res = await runWidgetsAction({
      environmentId: activeEnvironmentId,
      input: { _tag: "remove", widgetId: widget.id },
    });
    setWidgetBusyId(null);
    if (res._tag === "Success") {
      toastManager.add({
        type: "info",
        title: gt`Removed widget ${{ widget: widget.name }}`,
      });
    }
  };

  return (
    <SettingsSection
      id="home-screen-widgets"
      title={gt`Home Screen Widgets`}
      headerAction={
        <OpenBotSectionEnvironmentSelect
          environments={connected}
          value={activeEnvironmentId}
          onChange={setSelectedId}
        />
      }
      description={
        <T>
          Manage custom home screen widgets saved by your agents, trigger manual refreshes, or pause
          automatic updates.
        </T>
      }
    >
      <div className="p-4">
        {AsyncResult.isFailure(widgetsResult) ? (
          <p role="alert" className="text-sm text-destructive">
            {formatEnvironmentQueryError(widgetsResult.cause, messages) ??
              gt`Could not load Home Screen Widgets.`}
          </p>
        ) : !widgetsSnapshot ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading Home Screen Widgets...</T>
          </p>
        ) : widgetsSnapshot.widgets.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
            <LayoutGridIcon className="size-4 shrink-0" />
            <span>
              <T>
                No Home Screen Widgets saved yet. Ask an agent to create a widget and it will appear
                here.
              </T>
            </span>
          </div>
        ) : (
          <div className="space-y-2.5">
            {widgetsSnapshot.widgets.map((widget) => {
              const refresh = widget.refresh;
              const isCommandRefresh = refresh?.source === "command";
              const isBusy = widgetBusyId === widget.id;
              const accentStyle = WIDGET_ACCENT_CLASSES[widget.accent];
              return (
                <div key={widget.id} className="space-y-2.5 rounded-lg border border-border/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`size-2 shrink-0 rounded-full ${accentStyle.dot}`}
                        />
                        <span className="text-xs font-medium text-foreground">{widget.name}</span>
                        <Badge size="sm" variant="secondary">
                          <Var>{widgetLayoutLabel(widget.body.layout, gt)}</Var>
                        </Badge>
                        {refresh ? (
                          <Badge size="sm" variant={refresh.on ? "success" : "outline"}>
                            {refresh.source === "command" ? (
                              <Var>{refreshCadenceLabel(refresh.everyMinutes, gt)}</Var>
                            ) : (
                              <T>Health sync</T>
                            )}
                          </Badge>
                        ) : (
                          <Badge size="sm" variant="outline">
                            <T>Manual</T>
                          </Badge>
                        )}
                        {refresh?.source === "command" && refresh.failure ? (
                          <Badge size="sm" variant="destructive">
                            <T>
                              Refresh error: <Var>{refresh.failure}</Var>
                            </T>
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {refresh ? (
                          refresh.on ? (
                            <T>Auto-refresh enabled</T>
                          ) : (
                            <T>Auto-refresh paused</T>
                          )
                        ) : (
                          <T>Updated on demand by agent</T>
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {refresh ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            <T>Auto-refresh</T>
                          </span>
                          <Switch
                            checked={refresh.on}
                            disabled={!canManageWidgets || isBusy}
                            aria-label={gt`Auto-refresh ${{ widget: widget.name }}`}
                            onCheckedChange={(checked) => {
                              void handleToggleWidgetAutoRefresh(widget, checked);
                            }}
                          />
                        </div>
                      ) : null}
                      {isCommandRefresh ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canManageWidgets || isBusy}
                          onClick={() => {
                            void handleRefreshWidget(widget);
                          }}
                        >
                          <RefreshCwIcon className="size-3.5" />
                          <T>Refresh now</T>
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canManageWidgets || isBusy}
                        onClick={() => {
                          void handleRemoveWidget(widget);
                        }}
                      >
                        <Trash2Icon className="size-3.5" />
                        <T>Remove</T>
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-md bg-muted/25 px-3 py-2.5">
                    <CustomWidgetBodyPreview
                      environmentId={activeEnvironmentId}
                      widgetId={widget.id}
                      widgetName={widget.name}
                      body={widget.body}
                      accent={widget.accent}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
