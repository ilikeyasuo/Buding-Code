import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotMeetCall,
  OpenBotMeetCallStatus,
  OpenBotMeetModelSettings,
  OpenBotMeetTranscriptEntry,
} from "@t3tools/contracts/openbotMeet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  CpuIcon,
  ExternalLinkIcon,
  MessageSquarePlusIcon,
  PhoneOffIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SplitIcon,
  VideoIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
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
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { toastManager } from "../ui/toast";

const CALL_STATUS_LABELS: Readonly<Record<OpenBotMeetCallStatus, string>> = {
  joining: msg("Joining"),
  "waiting-admit": msg("Waiting for admit"),
  joined: msg("Joined"),
  ended: msg("Ended"),
  declined: msg("Declined"),
  failed: msg("Failed"),
};

interface MeetModelOption {
  readonly id: string;
  readonly name: string;
  readonly kind: "local" | "cloud";
}

function classifyMeetModelKind(modelId: string): "local" | "cloud" {
  const normalized = modelId.trim().toLowerCase();
  if (
    normalized.startsWith("whisper") ||
    normalized.startsWith("parakeet") ||
    normalized.startsWith("cohere-transcribe") ||
    normalized.startsWith("bark-") ||
    normalized.includes("local")
  ) {
    return "local";
  }
  return "cloud";
}

function buildMeetModelOptions(
  modelSettings: OpenBotMeetModelSettings | null,
): readonly MeetModelOption[] {
  const available = modelSettings?.available ?? [];
  return available.map((id) => {
    const kind = classifyMeetModelKind(id);
    const name =
      id === "server-default" && modelSettings?.serverModelName
        ? modelSettings.serverModelName
        : id;
    return { id, name, kind };
  });
}

function isInterruptedEntry(entry: OpenBotMeetTranscriptEntry): boolean {
  if (!entry.isAgent) return false;
  return /\b(interrupted|cancelled|canceled|timed out|failed to complete)\b/iu.test(entry.text);
}

function callStatusVariant(status: OpenBotMeetCallStatus) {
  switch (status) {
    case "joined":
      return "success" as const;
    case "joining":
    case "waiting-admit":
      return "info" as const;
    case "declined":
      return "warning" as const;
    case "failed":
      return "error" as const;
    case "ended":
      return "outline" as const;
  }
}

function isCallActive(status: OpenBotMeetCallStatus): boolean {
  return status === "joining" || status === "waiting-admit" || status === "joined";
}

function formatTranscriptClock(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function MeetGroupedModelSelect({
  value,
  options,
  defaultModelId,
  disabled,
  ariaLabel,
  showDefaultSuffix = false,
  onValueChange,
}: {
  readonly value: string;
  readonly options: readonly MeetModelOption[];
  readonly defaultModelId?: string | null | undefined;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly showDefaultSuffix?: boolean;
  readonly onValueChange: (modelId: string) => void;
}) {
  const gt = useGT();
  const localOptions = options.filter((option) => option.kind === "local");
  const cloudOptions = options.filter((option) => option.kind === "cloud");
  const optionNameById = new Map(options.map((option) => [option.id, option.name]));
  const selectedOption = options.find((option) => option.id === value);

  const renderLabel = (option: MeetModelOption) =>
    showDefaultSuffix && defaultModelId && option.id === defaultModelId
      ? gt`${{ name: option.name }} (default)`
      : option.name;

  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string" && next.length > 0) onValueChange(next);
      }}
    >
      <SelectTrigger size="xs" aria-label={ariaLabel}>
        <SelectValue>
          {(current: string) => (
            <span className="inline-flex items-center gap-1.5 truncate">
              {selectedOption?.kind === "cloud" ? (
                <CloudIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <CpuIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate">{optionNameById.get(current) ?? current}</span>
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {localOptions.length > 0 ? (
          <SelectGroup>
            <SelectGroupLabel>
              <T>Local models</T>
            </SelectGroupLabel>
            {localOptions.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {renderLabel(option)}
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
        {localOptions.length > 0 && cloudOptions.length > 0 ? <SelectSeparator /> : null}
        {cloudOptions.length > 0 ? (
          <SelectGroup>
            <SelectGroupLabel>
              <T>Cloud models</T>
            </SelectGroupLabel>
            {cloudOptions.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {renderLabel(option)}
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
      </SelectPopup>
    </Select>
  );
}

export function BotMeetPanel({
  environmentId,
  label = null,
  initialCallId = null,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
  readonly initialCallId?: string | null;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const meetLiveResult = useAtomValue(serverEnvironment.openbotMeet({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(serverEnvironment.openbotMeetAction.permissionAtom(environmentId));
  const runAction = useAtomCommand(serverEnvironment.openbotMeetAction, {
    reportFailure: false,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Transcript copied` }),
  });

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const liveSnapshot = AsyncResult.getOrElse(meetLiveResult, () => null);

  const [manualSnapshot, setManualSnapshot] = useState<{
    readonly calls: readonly OpenBotMeetCall[];
    readonly modelSettings: OpenBotMeetModelSettings;
  } | null>(null);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(initialCallId);
  const [seenInitialCallId, setSeenInitialCallId] = useState<string | null>(initialCallId);
  if (seenInitialCallId !== initialCallId) {
    setSeenInitialCallId(initialCallId);
    if (initialCallId) setSelectedCallId(initialCallId);
  }
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Join call form
  const [joinAgentId, setJoinAgentId] = useState("");
  const [joinCodeOrUrl, setJoinCodeOrUrl] = useState("");
  const [joinGuestName, setJoinGuestName] = useState("");
  const [joinModelId, setJoinModelId] = useState("");

  // Append note to transcript
  const [noteSpeaker, setNoteSpeaker] = useState("");
  const [noteText, setNoteText] = useState("");

  const calls = liveSnapshot?.calls ?? manualSnapshot?.calls ?? [];
  const modelSettings = liveSnapshot?.modelSettings ?? manualSnapshot?.modelSettings ?? null;
  const loading =
    !AsyncResult.isSuccess(meetLiveResult) &&
    !AsyncResult.isFailure(meetLiveResult) &&
    manualSnapshot === null;

  const effectiveJoinAgentId = joinAgentId || bots[0]?.id || "";
  const selectedCall = calls.find((call) => call.id === selectedCallId) ?? calls[0] ?? null;
  const availableModels = modelSettings?.available ?? [];
  const modelOptions = buildMeetModelOptions(modelSettings);

  const refreshCalls = async () => {
    setBusy(true);
    setErrorMessage(null);
    appAtomRegistry.refresh(serverEnvironment.openbotMeet({ environmentId, input: {} }));
    const result = await runAction({
      environmentId,
      input: { _tag: "listCalls", includeEnded: true },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "calls") {
      setManualSnapshot({
        calls: result.value.calls,
        modelSettings: result.value.modelSettings,
      });
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setErrorMessage(
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : gt`Could not load Google Meet calls.`,
      );
    }
  };

  const handleJoin = async () => {
    if (!effectiveJoinAgentId || !joinCodeOrUrl.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "join",
        agentId: effectiveJoinAgentId,
        codeOrUrl: joinCodeOrUrl.trim(),
        ...(joinGuestName.trim() ? { guestName: joinGuestName.trim() } : {}),
        ...(joinModelId ? { modelId: joinModelId } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "call") {
      const joinedCall = result.value.call;
      setJoinCodeOrUrl("");
      setJoinGuestName("");
      setSelectedCallId(joinedCall.id);
      toastManager.add({ type: "success", title: gt`Bot joining Google Meet` });
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not join Google Meet`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleReconnect = async (call: OpenBotMeetCall) => {
    setBusy(true);
    if (isCallActive(call.status)) {
      const leaveResult = await runAction({
        environmentId,
        input: { _tag: "leave", callId: call.id },
      });
      if (leaveResult._tag === "Failure" && !isAtomCommandInterrupted(leaveResult)) {
        setBusy(false);
        const error = squashAtomCommandFailure(leaveResult);
        toastManager.add({
          type: "error",
          title: gt`Could not reconnect to Google Meet`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : undefined,
        });
        return;
      }
    }
    const result = await runAction({
      environmentId,
      input: {
        _tag: "join",
        agentId: call.agentId,
        codeOrUrl: call.url || call.code,
        ...(call.threadId ? { threadId: call.threadId } : {}),
        ...(call.guestName ? { guestName: call.guestName } : {}),
        ...(call.modelId ? { modelId: call.modelId } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "call") {
      setSelectedCallId(result.value.call.id);
      toastManager.add({ type: "success", title: gt`Reconnecting to Google Meet` });
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not reconnect to Google Meet`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleLeave = async (call: OpenBotMeetCall) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "leave", callId: call.id },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "call") {
      toastManager.add({ type: "info", title: gt`Left Google Meet call` });
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not leave Google Meet`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleSetModel = async (callId: string | null, modelId: string) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setModelSettings", callId, modelId },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "modelSettings") {
      toastManager.add({ type: "success", title: gt`Meet model updated` });
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update Meet model`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleAppendTranscript = async (call: OpenBotMeetCall) => {
    if (!noteText.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "appendTranscript",
        callId: call.id,
        speaker: noteSpeaker.trim() || gt`Note`,
        text: noteText.trim(),
        isAgent: false,
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "call") {
      setNoteText("");
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not add transcript note`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleRetryInterrupted = async (
    call: OpenBotMeetCall,
    entry: OpenBotMeetTranscriptEntry,
  ) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "appendTranscript",
        callId: call.id,
        speaker: gt`Retry request`,
        text: gt`Retry: ${{ text: entry.text }}`,
        isAgent: false,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Retry requested in call` });
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not retry request`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleOpenLinkedThread = (threadId: string) => {
    onClose?.();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const selectedCallTranscriptText = selectedCall
    ? selectedCall.transcript
        .map((entry) => `[${formatTranscriptClock(entry.at)}] ${entry.speaker}: ${entry.text}`)
        .join("\n")
    : "";

  const selectedCallInterrupted = selectedCall
    ? selectedCall.transcript.filter(isInterruptedEntry)
    : [];

  const selectedCallMissingModel =
    selectedCall !== null &&
    availableModels.length > 0 &&
    !availableModels.includes(selectedCall.modelId);

  const selectedCallUsingFallback =
    selectedCall !== null &&
    isCallActive(selectedCall.status) &&
    (selectedCallMissingModel ||
      (selectedCall.modelId === "server-default" &&
        modelSettings !== null &&
        modelSettings.defaultModelId !== "server-default"));

  return (
    <div className="space-y-4 text-xs">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      {errorMessage ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
        >
          {errorMessage}
        </p>
      ) : null}

      <div className="space-y-3 rounded-lg border border-border/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-medium text-foreground">
              <T>Join Google Meet</T>
            </div>
            <p className="text-2xs text-muted-foreground">
              <T>
                Send a bot into a Google Meet call to transcribe the conversation and take notes.
              </T>
            </p>
          </div>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void refreshCalls()}>
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Refresh</T>
          </Button>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            size="sm"
            disabled={!canManage || busy}
            value={joinCodeOrUrl}
            placeholder={gt`Meet URL or code (e.g. abc-defg-hij)`}
            onChange={(event) => setJoinCodeOrUrl(event.target.value)}
          />
          <Select
            value={effectiveJoinAgentId}
            disabled={!canManage || busy || bots.length === 0}
            onValueChange={(value) => {
              if (typeof value === "string") setJoinAgentId(value);
            }}
          >
            <SelectTrigger size="xs" aria-label={gt`Bot joining call`}>
              <SelectValue>
                {(value: string) => (value ? (botNameById.get(value) ?? value) : gt`Select a bot`)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-40 flex-1">
            <Input
              size="sm"
              disabled={!canManage || busy}
              value={joinGuestName}
              placeholder={gt`Guest display name (optional)`}
              onChange={(event) => setJoinGuestName(event.target.value)}
            />
          </div>
          {modelOptions.length > 0 ? (
            <div className="w-56">
              <MeetGroupedModelSelect
                value={joinModelId || modelSettings?.modelId || availableModels[0] || ""}
                options={modelOptions}
                defaultModelId={modelSettings?.defaultModelId}
                disabled={!canManage || busy}
                ariaLabel={gt`Call transcription model`}
                onValueChange={(value) => setJoinModelId(value)}
              />
            </div>
          ) : null}
          <Button
            size="xs"
            disabled={!canManage || busy || !effectiveJoinAgentId || !joinCodeOrUrl.trim()}
            onClick={() => void handleJoin()}
          >
            <VideoIcon className="size-3" aria-hidden />
            <T>Join call</T>
          </Button>
        </div>

        {modelSettings ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
            <div>
              <div className="font-medium text-foreground">
                <T>Default Meet model</T>
              </div>
              <p className="text-2xs text-muted-foreground">
                {modelSettings.serverModelName ? (
                  <T>
                    Current: <Var>{modelSettings.modelId}</Var> (
                    <Var>{modelSettings.serverModelName}</Var>)
                  </T>
                ) : (
                  <T>
                    Current: <Var>{modelSettings.modelId}</Var>
                  </T>
                )}
              </p>
            </div>
            {modelOptions.length > 0 && canManage ? (
              <div className="w-56">
                <MeetGroupedModelSelect
                  value={modelSettings.modelId}
                  options={modelOptions}
                  defaultModelId={modelSettings.defaultModelId}
                  disabled={busy}
                  ariaLabel={gt`Default Meet model`}
                  onValueChange={(value) => {
                    if (value !== modelSettings.modelId) {
                      void handleSetModel(null, value);
                    }
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {loading ? (
        <p className="text-muted-foreground">
          <T>Loading Google Meet calls…</T>
        </p>
      ) : calls.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
          <T>No active or recent Google Meet calls.</T>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-[260px_1fr]">
          <div className="space-y-1.5 rounded-lg border p-2">
            {calls.map((call) => {
              const selected = selectedCall?.id === call.id;
              return (
                <button
                  key={call.id}
                  type="button"
                  onClick={() => setSelectedCallId(call.id)}
                  className={`w-full rounded-md border p-2 text-start transition ${
                    selected
                      ? "border-primary bg-accent/60"
                      : "border-transparent hover:bg-accent/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate font-mono font-medium text-foreground">
                      {call.code}
                    </span>
                    <Badge size="sm" variant={callStatusVariant(call.status)}>
                      {messages(CALL_STATUS_LABELS[call.status])}
                    </Badge>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-1 text-2xs text-muted-foreground">
                    <span className="truncate">
                      {botNameById.get(call.agentId) ?? call.agentId}
                    </span>
                    <span>
                      <T>
                        <Var>{call.transcript.length}</Var> lines
                      </T>
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedCall ? (
            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-sm font-semibold text-foreground">
                      {selectedCall.code}
                    </span>
                    <Badge size="sm" variant={callStatusVariant(selectedCall.status)}>
                      {messages(CALL_STATUS_LABELS[selectedCall.status])}
                    </Badge>
                    <Badge size="sm" variant="secondary">
                      <BotIcon className="size-3" aria-hidden />
                      {botNameById.get(selectedCall.agentId) ?? selectedCall.agentId}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    <span>
                      <T>
                        Joined{" "}
                        <Var>{formatDateTimeTimestamp(selectedCall.joinedAt, timestampFormat)}</Var>
                      </T>
                    </span>
                    {selectedCall.endedAt ? (
                      <span>
                        <T>
                          Ended{" "}
                          <Var>
                            {formatDateTimeTimestamp(selectedCall.endedAt, timestampFormat)}
                          </Var>
                        </T>
                      </span>
                    ) : null}
                    <a
                      href={selectedCall.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <T>Open Meet</T>
                      <ExternalLinkIcon className="size-3" aria-hidden />
                    </a>
                  </div>
                  {selectedCall.error ? (
                    <p role="alert" className="text-2xs text-destructive">
                      {selectedCall.error}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {modelOptions.length > 0 && canManage ? (
                    <div className="w-44">
                      <MeetGroupedModelSelect
                        value={selectedCall.modelId}
                        options={modelOptions}
                        defaultModelId={modelSettings?.defaultModelId}
                        showDefaultSuffix
                        disabled={busy}
                        ariaLabel={gt`Model for this call`}
                        onValueChange={(value) => {
                          if (value !== selectedCall.modelId) {
                            void handleSetModel(selectedCall.id, value);
                          }
                        }}
                      />
                    </div>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={selectedCall.transcript.length === 0}
                    aria-label={gt`Copy transcript`}
                    title={gt`Copy transcript`}
                    onClick={() => copyToClipboard(selectedCallTranscriptText, undefined)}
                  >
                    {isCopied ? (
                      <CheckIcon className="size-3" aria-hidden />
                    ) : (
                      <CopyIcon className="size-3" aria-hidden />
                    )}
                    <T>Copy</T>
                  </Button>
                  {canManage &&
                  (selectedCall.status === "joined" || !isCallActive(selectedCall.status)) ? (
                    <Button
                      size="xs"
                      variant={selectedCall.status === "joined" ? "ghost" : "outline"}
                      disabled={busy}
                      onClick={() => void handleReconnect(selectedCall)}
                    >
                      <RefreshCwIcon className="size-3" aria-hidden />
                      <T>Reconnect</T>
                    </Button>
                  ) : null}
                  {canManage && isCallActive(selectedCall.status) ? (
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      disabled={busy}
                      onClick={() => void handleLeave(selectedCall)}
                    >
                      <PhoneOffIcon className="size-3" aria-hidden />
                      {selectedCall.status === "joining" ? <T>Cancel</T> : <T>Leave call</T>}
                    </Button>
                  ) : null}
                </div>
              </div>

              {selectedCallUsingFallback ? (
                <div
                  role="status"
                  className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-2xs text-foreground"
                >
                  <T>
                    Using server fallback transcription model because the preferred model is not
                    available for this call.
                  </T>
                </div>
              ) : null}

              {selectedCall.threadId ||
              (canManage &&
                isCallActive(selectedCall.status) &&
                selectedCallInterrupted.length > 0) ? (
                <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2">
                  {selectedCall.threadId ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => handleOpenLinkedThread(selectedCall.threadId!)}
                    >
                      <SplitIcon className="size-3" aria-hidden />
                      <T>Open linked thread</T>
                      <ChevronRightIcon className="size-3" aria-hidden />
                    </Button>
                  ) : null}
                  {canManage &&
                  isCallActive(selectedCall.status) &&
                  selectedCallInterrupted.length > 0 ? (
                    <div className="space-y-1">
                      {selectedCallInterrupted.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-warning/30 bg-background px-2 py-1.5 text-2xs"
                        >
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">
                            <T>
                              Interrupted: <Var>{entry.text}</Var>
                            </T>
                          </span>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void handleRetryInterrupted(selectedCall, entry)}
                          >
                            <RotateCcwIcon className="size-3" aria-hidden />
                            <T>Retry</T>
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="max-h-80 space-y-2 overflow-y-auto pe-1">
                {selectedCall.transcript.length === 0 ? (
                  <p className="py-4 text-center text-muted-foreground">
                    <T>No transcript entries yet.</T>
                  </p>
                ) : (
                  selectedCall.transcript.map((entry) => (
                    <div
                      key={entry.id}
                      className="space-y-0.5 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-2xs">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-foreground">{entry.speaker}</span>
                          {entry.isAgent ? (
                            <Badge size="sm" variant="info">
                              <T>Bot</T>
                            </Badge>
                          ) : null}
                        </div>
                        <span className="text-muted-foreground">
                          {formatDateTimeTimestamp(entry.at, timestampFormat)}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-foreground">{entry.text}</p>
                    </div>
                  ))
                )}
              </div>

              {canManage && isCallActive(selectedCall.status) ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2">
                  <div className="w-32">
                    <Input
                      size="sm"
                      value={noteSpeaker}
                      placeholder={gt`Speaker`}
                      onChange={(event) => setNoteSpeaker(event.target.value)}
                    />
                  </div>
                  <div className="min-w-44 flex-1">
                    <Input
                      size="sm"
                      value={noteText}
                      placeholder={gt`Add transcript note…`}
                      onChange={(event) => setNoteText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleAppendTranscript(selectedCall);
                        }
                      }}
                    />
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || !noteText.trim()}
                    onClick={() => void handleAppendTranscript(selectedCall)}
                  >
                    <MessageSquarePlusIcon className="size-3" aria-hidden />
                    <T>Append</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default function BotMeet({
  environments,
  close,
  initialCallId = null,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
  readonly initialCallId?: string | null;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <T>Google Meet &amp; Live Transcription</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Join Google Meet calls with your bots, review live transcripts, and configure Meet
              models.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <BotMeetPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
                initialCallId={initialCallId}
                onClose={close}
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
