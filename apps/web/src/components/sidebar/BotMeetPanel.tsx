import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotMeetCall,
  OpenBotMeetCallStatus,
  OpenBotMeetModelSettings,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  ExternalLinkIcon,
  MessageSquarePlusIcon,
  PhoneOffIcon,
  RefreshCwIcon,
  VideoIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";

const CALL_STATUS_LABELS: Readonly<Record<OpenBotMeetCallStatus, string>> = {
  joining: msg("Joining"),
  "waiting-admit": msg("Waiting for admit"),
  joined: msg("Joined"),
  ended: msg("Ended"),
  declined: msg("Declined"),
  failed: msg("Failed"),
};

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

export function BotMeetPanel({
  environmentId,
  label = null,
  initialCallId = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
  readonly initialCallId?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(serverEnvironment.openbotMeetAction.permissionAtom(environmentId));
  const runAction = useAtomCommand(serverEnvironment.openbotMeetAction, {
    reportFailure: false,
  });

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));

  const [calls, setCalls] = useState<readonly OpenBotMeetCall[]>([]);
  const [modelSettings, setModelSettings] = useState<OpenBotMeetModelSettings | null>(null);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(initialCallId);
  const [seenInitialCallId, setSeenInitialCallId] = useState<string | null>(initialCallId);
  if (seenInitialCallId !== initialCallId) {
    setSeenInitialCallId(initialCallId);
    if (initialCallId) setSelectedCallId(initialCallId);
  }
  const [loading, setLoading] = useState(true);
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

  const effectiveJoinAgentId = joinAgentId || bots[0]?.id || "";
  const selectedCall = calls.find((call) => call.id === selectedCallId) ?? calls[0] ?? null;

  const refreshCalls = async () => {
    setBusy(true);
    setErrorMessage(null);
    const result = await runAction({
      environmentId,
      input: { _tag: "listCalls", includeEnded: true },
    });
    setBusy(false);
    setLoading(false);
    if (result._tag === "Success" && result.value._tag === "calls") {
      setCalls(result.value.calls);
      setModelSettings(result.value.modelSettings);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch initial Google Meet calls and model settings from the server when the panel mounts or environment changes.
  useEffect(() => {
    let cancelled = false;
    void runAction({
      environmentId,
      input: { _tag: "listCalls", includeEnded: true },
    }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result._tag === "Success" && result.value._tag === "calls") {
        setCalls(result.value.calls);
        setModelSettings(result.value.modelSettings);
        setErrorMessage(null);
      } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setErrorMessage(
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Could not load Google Meet calls.`,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, gt, messages, runAction]);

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
      setCalls((prev) => [joinedCall, ...prev.filter((entry) => entry.id !== joinedCall.id)]);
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

  const handleLeave = async (call: OpenBotMeetCall) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "leave", callId: call.id },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "call") {
      const updated = result.value.call;
      setCalls((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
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
      setModelSettings(result.value.settings);
      toastManager.add({ type: "success", title: gt`Meet model updated` });
      if (callId !== null) {
        await refreshCalls();
      }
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
      const updated = result.value.call;
      setCalls((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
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

  const availableModels = modelSettings?.available ?? [];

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
          {availableModels.length > 0 ? (
            <div className="w-52">
              <Select
                value={joinModelId || modelSettings?.modelId || availableModels[0] || ""}
                disabled={!canManage || busy}
                onValueChange={(value) => {
                  if (typeof value === "string") setJoinModelId(value);
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Call transcription model`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {availableModels.map((modelId) => (
                    <SelectItem key={modelId} value={modelId}>
                      {modelId}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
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
            {availableModels.length > 0 && canManage ? (
              <div className="w-56">
                <Select
                  value={modelSettings.modelId}
                  disabled={busy}
                  onValueChange={(value) => {
                    if (typeof value === "string" && value !== modelSettings.modelId) {
                      void handleSetModel(null, value);
                    }
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Default Meet model`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {availableModels.map((modelId) => (
                      <SelectItem key={modelId} value={modelId}>
                        {modelId}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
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
                    <p className="text-2xs text-destructive">{selectedCall.error}</p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {canManage && isCallActive(selectedCall.status) ? (
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      disabled={busy}
                      onClick={() => void handleLeave(selectedCall)}
                    >
                      <PhoneOffIcon className="size-3" aria-hidden />
                      <T>Leave call</T>
                    </Button>
                  ) : null}
                </div>
              </div>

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
