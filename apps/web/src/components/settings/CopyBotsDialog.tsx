import { useNavigate } from "@tanstack/react-router";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAgentSummary,
} from "@t3tools/contracts/openbotTransfer";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { part, plural, T, useGT, Var } from "gt-react";
import { ArrowRightIcon, CheckCircle2Icon, SendIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  BotTransferAlert,
  BotTransferNotMoved,
  BotTransferNotes,
  BotTransferUploadProgress,
  type TransferUploadState,
} from "./BotTransferParts";

const SEARCH_FROM = 8;

type CopyMode = "connected" | "manual";
type CopyPhase = "idle" | "copying" | "done";

interface CopyResultSummary {
  readonly targetLabel: string;
  readonly importedAgents: number;
  readonly importedChannels: number;
  readonly importedWorkflows: number;
  readonly importedChannelMessages: number;
  readonly importedHistoryThreads: number;
  readonly skipped: ReadonlyArray<{ readonly name: string; readonly reason: string }>;
  readonly warnings: readonly string[];
}

export function CopyBotsDialog({
  open,
  onOpenChange,
  environmentId,
  onCopied,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly onCopied?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const connectedEnvironments = environments.filter(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  );
  const transferableIds = useEnvironmentsWithScope(connectedEnvironments, AuthAccessWriteScope);
  const transferableEnvironments = connectedEnvironments.filter((env) =>
    transferableIds.has(env.environmentId),
  );
  const hasMultipleConnected = transferableEnvironments.length >= 2;

  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer);

  const [mode, setMode] = useState<CopyMode>(() => (hasMultipleConnected ? "connected" : "manual"));
  const [fromId, setFromId] = useState<EnvironmentId>(environmentId);
  const [toId, setToId] = useState<EnvironmentId | null>(() => {
    const other = transferableEnvironments.find((env) => env.environmentId !== environmentId);
    return other?.environmentId ?? null;
  });

  const [fromSummaryState, setFromSummaryState] = useState<{
    readonly environmentId: EnvironmentId;
    readonly agents: readonly OpenBotTransferAgentSummary[] | null;
    readonly error: string | null;
  } | null>(null);
  const [toSummaryState, setToSummaryState] = useState<{
    readonly environmentId: EnvironmentId;
    readonly agents: readonly OpenBotTransferAgentSummary[] | null;
    readonly error: string | null;
  } | null>(null);

  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeChannels, setIncludeChannels] = useState(true);
  const [includeChannelMessages, setIncludeChannelMessages] = useState(false);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [includeWorkflows, setIncludeWorkflows] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeServerPreferences, setIncludeServerPreferences] = useState(false);

  const [remoteUrl, setRemoteUrl] = useState("");
  const [remoteToken, setRemoteToken] = useState("");

  const [phase, setPhase] = useState<CopyPhase>("idle");
  const [progress, setProgress] = useState<TransferUploadState | null>(null);
  const [result, setResult] = useState<CopyResultSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDuplicates, setConfirmingDuplicates] = useState(false);

  const fromSeqRef = useRef(0);
  const toSeqRef = useRef(0);

  const fetchSide = useEffectEvent((side: "from" | "to", targetId: EnvironmentId | null) => {
    if (!targetId) return;
    const seqRef = side === "from" ? fromSeqRef : toSeqRef;
    const seq = ++seqRef.current;
    void runTransfer({ environmentId: targetId, input: { _tag: "summary" } }).then((res) => {
      if (seqRef.current !== seq) return;
      if (res._tag === "Success" && res.value._tag === "summary") {
        const next = { environmentId: targetId, agents: res.value.agents, error: null };
        if (side === "from") setFromSummaryState(next);
        else setToSummaryState(next);
      } else {
        const next = {
          environmentId: targetId,
          agents: null,
          error: gt`The bots could not be read`,
        };
        if (side === "from") setFromSummaryState(next);
        else setToSummaryState(next);
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch source server bot list when the dialog is open or fromId changes.
  useEffect(() => {
    if (!open) return;
    fetchSide("from", fromId);
  }, [open, fromId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch destination server bot list when connected mode targets a server.
  useEffect(() => {
    if (!open || mode !== "connected") return;
    fetchSide("to", toId);
  }, [open, mode, toId]);

  const fromAgents = fromSummaryState?.environmentId === fromId ? fromSummaryState.agents : null;
  const fromError = fromSummaryState?.environmentId === fromId ? fromSummaryState.error : null;
  const toAgents = toSummaryState?.environmentId === toId ? toSummaryState.agents : null;
  const toError = toSummaryState?.environmentId === toId ? toSummaryState.error : null;

  const busy = phase === "copying";
  const done = phase === "done";
  const agents = fromAgents ?? [];
  const selected = agents.filter((agent) => !excluded.has(agent.id));
  const trimmedQuery = query.trim().toLowerCase();
  const visible = trimmedQuery
    ? agents.filter((agent) => agent.name.toLowerCase().includes(trimmedQuery))
    : agents;
  const takenNames = new Set((toAgents ?? []).map((agent) => agent.name.trim().toLowerCase()));
  const duplicates =
    mode === "connected"
      ? selected.filter((agent) => takenNames.has(agent.name.trim().toLowerCase()))
      : [];

  const fromServer =
    transferableEnvironments.find((env) => env.environmentId === fromId) ??
    environments.find((env) => env.environmentId === fromId) ??
    null;
  const toServer = transferableEnvironments.find((env) => env.environmentId === toId) ?? null;

  const loadError = fromError ?? (mode === "connected" ? toError : null);
  const readingDestination = mode === "connected" && toId !== null && toAgents === null && !toError;
  const allChecked = agents.length > 0 && selected.length === agents.length;

  const handleFromChange = (nextId: EnvironmentId) => {
    if (nextId === toId) setToId(fromId);
    setFromId(nextId);
    setExcluded(new Set());
    setQuery("");
    setPhase("idle");
    setProgress(null);
    setResult(null);
    setError(null);
  };

  const handleToChange = (nextId: EnvironmentId) => {
    if (nextId === fromId) setFromId(toId ?? nextId);
    setToId(nextId);
    setPhase("idle");
    setProgress(null);
    setResult(null);
    setError(null);
  };

  const toggleAgent = (agentId: string, include: boolean) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (include) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const copyToConnectedEnvironment = async () => {
    if (!toId || !toServer || selected.length === 0) return;
    setPhase("copying");
    setProgress(null);
    setError(null);
    setResult(null);

    const exported = await runTransfer({
      environmentId: fromId,
      input: {
        _tag: "export",
        agentIds: selected.map((agent) => agent.id),
        includeFiles,
        includeChannels,
        includeChannelMessages: includeChannels && includeChannelMessages,
        includeHistory,
        includeWorkflows,
        includeSettings,
        includeServerPreferences,
      },
    });
    if (exported._tag !== "Success" || exported.value._tag !== "exported") {
      setPhase("idle");
      setError(gt`Could not export the selected bots from the source server.`);
      return;
    }

    const { token: exportToken, size, warnings: exportWarnings } = exported.value;
    const chunks: Uint8Array[] = [];
    let downloadOffset = 0;
    let downloadDone = false;
    setProgress({ sent: 0, total: size, phase: "downloading" });

    while (!downloadDone) {
      const partRes = await runTransfer({
        environmentId: fromId,
        input: {
          _tag: "downloadPart",
          token: exportToken,
          offset: downloadOffset,
          length: OPENBOT_TRANSFER_PART_BYTES,
        },
      });
      if (partRes._tag !== "Success" || partRes.value._tag !== "part") {
        setPhase("idle");
        setProgress(null);
        setError(gt`Could not download the archive from the source server.`);
        return;
      }
      chunks.push(partRes.value.bytes);
      downloadOffset = partRes.value.offset;
      downloadDone = partRes.value.done;
      setProgress({ sent: downloadOffset, total: size, phase: "downloading" });
    }

    const archiveBytes = new Uint8Array(size);
    let pos = 0;
    for (const chunk of chunks) {
      archiveBytes.set(chunk, pos);
      pos += chunk.byteLength;
    }

    setProgress({ sent: 0, total: archiveBytes.byteLength, phase: "uploading" });
    const opened = await runTransfer({
      environmentId: toId,
      input: { _tag: "uploadOpen", size: archiveBytes.byteLength },
    });
    if (opened._tag !== "Success" || opened.value._tag !== "opened") {
      setPhase("idle");
      setProgress(null);
      setError(gt`Could not start upload on the destination server.`);
      return;
    }

    const uploadId = opened.value.uploadId;
    let uploadOffset = 0;
    while (uploadOffset < archiveBytes.byteLength) {
      const end = Math.min(uploadOffset + OPENBOT_TRANSFER_PART_BYTES, archiveBytes.byteLength);
      const slice = archiveBytes.subarray(uploadOffset, end);
      const partRes = await runTransfer({
        environmentId: toId,
        input: { _tag: "uploadPart", uploadId, offset: uploadOffset, bytes: slice },
      });
      if (partRes._tag !== "Success" || partRes.value._tag !== "received") {
        setPhase("idle");
        setProgress(null);
        setError(gt`Upload to the destination server was interrupted.`);
        return;
      }
      uploadOffset = partRes.value.offset;
      setProgress({ sent: uploadOffset, total: archiveBytes.byteLength, phase: "uploading" });
    }

    setProgress({
      sent: archiveBytes.byteLength,
      total: archiveBytes.byteLength,
      phase: "reading",
    });
    const prevRes = await runTransfer({
      environmentId: toId,
      input: { _tag: "preview", uploadId },
    });
    if (prevRes._tag !== "Success" || prevRes.value._tag !== "preview") {
      setPhase("idle");
      setProgress(null);
      setError(gt`The destination server could not read the transferred archive.`);
      return;
    }

    const preview = prevRes.value;
    setProgress({
      sent: archiveBytes.byteLength,
      total: archiveBytes.byteLength,
      phase: "applying",
    });
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const appliedRes = await runTransfer({
      environmentId: toId,
      input: {
        _tag: "apply",
        token: preview.token,
        agentKeys: preview.agents.map((agent) => agent.key),
        channelKeys: includeChannels ? preview.channels.map((channel) => channel.key) : [],
        includeChannelMessages: includeChannels && includeChannelMessages,
        includeHistory,
        includeWorkflows,
        includeSettings,
        includeServerPreferences,
        timezone,
      },
    });
    if (appliedRes._tag !== "Success" || appliedRes.value._tag !== "applied") {
      void runTransfer({ environmentId: toId, input: { _tag: "discard", token: preview.token } });
      setPhase("idle");
      setProgress(null);
      setError(gt`The destination server could not finish importing the bots.`);
      return;
    }

    const applied = appliedRes.value;
    setPhase("done");
    setProgress(null);
    setResult({
      targetLabel: toServer.label,
      importedAgents: applied.importedAgents.length,
      importedChannels: applied.importedChannels.length,
      importedWorkflows: applied.importedWorkflows,
      importedChannelMessages: applied.importedChannelMessages ?? 0,
      importedHistoryThreads: applied.importedHistoryThreads ?? 0,
      skipped: applied.skipped,
      warnings: [...exportWarnings, ...applied.warnings],
    });
    fetchSide("to", toId);
    onCopied?.();
    toastManager.add({
      type: "success",
      title: gt`Copied ${{ count: applied.importedAgents.length }} bots to ${{ server: toServer.label }}`,
    });
  };

  const copyToManualUrl = async () => {
    const trimmedUrl = remoteUrl.trim();
    if (!trimmedUrl || selected.length === 0) return;
    setPhase("copying");
    setProgress(null);
    setError(null);
    setResult(null);

    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const trimmedToken = remoteToken.trim();
    const res = await runTransfer({
      environmentId: fromId,
      input: {
        _tag: "copyToRemote",
        targetUrl: trimmedUrl,
        ...(trimmedToken ? { authToken: trimmedToken } : {}),
        agentIds: selected.map((agent) => agent.id),
        includeFiles,
        includeChannels,
        includeChannelMessages: includeChannels && includeChannelMessages,
        includeHistory,
        includeWorkflows,
        includeSettings,
        includeServerPreferences,
        timezone,
      },
    });
    if (res._tag !== "Success" || res.value._tag !== "copiedToRemote") {
      setPhase("idle");
      setError(gt`The copy did not finish.`);
      return;
    }
    setPhase("done");
    setResult({
      targetLabel: res.value.targetUrl,
      importedAgents: res.value.importedAgents.length,
      importedChannels: res.value.importedChannels.length,
      importedWorkflows: res.value.importedWorkflows,
      importedChannelMessages: res.value.importedChannelMessages ?? 0,
      importedHistoryThreads: res.value.importedHistoryThreads ?? 0,
      skipped: [],
      warnings: res.value.warnings,
    });
    onCopied?.();
    toastManager.add({
      type: "success",
      title: gt`Copied ${{ count: res.value.importedAgents.length }} bots to ${{ server: res.value.targetUrl }}`,
    });
  };

  const startCopy = () => {
    if (mode === "connected") void copyToConnectedEnvironment();
    else void copyToManualUrl();
  };

  const canSubmit =
    !busy &&
    selected.length > 0 &&
    (mode === "connected"
      ? Boolean(toId && toId !== fromId && !readingDestination)
      : Boolean(remoteUrl.trim()));

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && busy) return;
          onOpenChange(nextOpen);
        }}
      >
        <DialogPopup className="max-w-2xl" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>
              <T>Copy bots to another server</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Send selected bots directly to another connected server or enter a remote server URL
                manually.
              </T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-4" aria-busy={busy || undefined}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ToggleGroup
                  aria-label={gt`Destination mode`}
                  value={[mode]}
                  onValueChange={([value]) => {
                    if (busy) return;
                    if (value === "connected" || value === "manual") {
                      setMode(value);
                      setPhase("idle");
                      setResult(null);
                      setError(null);
                    }
                  }}
                >
                  <ToggleGroupItem value="connected" disabled={busy}>
                    <T>Connected servers</T>
                  </ToggleGroupItem>
                  <ToggleGroupItem value="manual" disabled={busy}>
                    <T>Manual server URL</T>
                  </ToggleGroupItem>
                </ToggleGroup>
                {mode === "connected" && !hasMultipleConnected ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Connect a second server in T3 Code, or switch to Manual server URL.</T>
                  </span>
                ) : null}
              </div>

              {mode === "connected" ? (
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-start">
                  <section className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">
                      <T>From</T>
                    </div>
                    <EnvironmentPicker
                      environments={transferableEnvironments}
                      value={fromId}
                      disabled={busy}
                      label={gt`From`}
                      onChange={handleFromChange}
                    />
                    {agents.length > SEARCH_FROM ? (
                      <Input
                        size="compact"
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={gt`Search bots`}
                        aria-label={gt`Search bots`}
                        disabled={busy}
                      />
                    ) : null}
                    <ul
                      aria-label={gt`Bots on ${{ server: fromServer?.label ?? "" }}`}
                      className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5"
                    >
                      {fromAgents === null ? (
                        <li className="px-2 py-3 text-xs text-muted-foreground">
                          <T>Reading your bots…</T>
                        </li>
                      ) : agents.length === 0 ? (
                        <li className="px-2 py-3 text-xs text-muted-foreground">
                          <T>This server has no bots.</T>
                        </li>
                      ) : (
                        <>
                          {!trimmedQuery ? (
                            <li>
                              <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent/40">
                                <Checkbox
                                  checked={allChecked}
                                  disabled={busy}
                                  onCheckedChange={(checked) =>
                                    setExcluded(
                                      checked
                                        ? new Set<string>()
                                        : new Set(agents.map((agent) => agent.id)),
                                    )
                                  }
                                />
                                <span className="font-medium">
                                  {gt`${plural({ count: agents.length }, { one: part`All ${{ count: agents.length }} bot`, other: part`All ${{ count: agents.length }} bots` })}`}
                                </span>
                              </label>
                            </li>
                          ) : null}
                          {visible.map((agent) => (
                            <li key={agent.id}>
                              <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent/40">
                                <Checkbox
                                  checked={!excluded.has(agent.id)}
                                  disabled={busy}
                                  aria-label={agent.name}
                                  onCheckedChange={(checked) =>
                                    toggleAgent(agent.id, Boolean(checked))
                                  }
                                />
                                <MemberAvatar id={agent.id} name={agent.name} className="size-5" />
                                <span className="min-w-0 flex-1 truncate font-medium">
                                  {agent.name}
                                </span>
                              </label>
                            </li>
                          ))}
                        </>
                      )}
                    </ul>
                  </section>

                  <div className="hidden pt-8 sm:flex sm:items-center sm:justify-center">
                    <ArrowRightIcon className="size-4 text-muted-foreground" aria-hidden />
                  </div>

                  <section className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">
                      <T>To</T>
                    </div>
                    <EnvironmentPicker
                      environments={transferableEnvironments}
                      value={toId}
                      disabled={busy || transferableEnvironments.length < 2}
                      label={gt`To`}
                      onChange={handleToChange}
                    />
                    <ul
                      aria-label={gt`Bots on ${{ server: toServer?.label ?? "" }}`}
                      className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5"
                    >
                      {!toServer ? (
                        <li className="px-2 py-3 text-xs text-muted-foreground">
                          <T>Choose a destination server.</T>
                        </li>
                      ) : toAgents === null ? (
                        <li className="px-2 py-3 text-xs text-muted-foreground">
                          <T>Reading destination bots…</T>
                        </li>
                      ) : (
                        <>
                          {!done
                            ? selected.map((agent) => {
                                const exists = takenNames.has(agent.name.trim().toLowerCase());
                                return (
                                  <li
                                    key={`incoming-${agent.id}`}
                                    className="flex items-center justify-between gap-2 rounded-md bg-accent/30 px-2 py-1.5 text-xs"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <MemberAvatar
                                        id={agent.id}
                                        name={agent.name}
                                        className="size-5"
                                      />
                                      <span className="truncate font-medium">{agent.name}</span>
                                    </span>
                                    <Badge variant={exists ? "outline" : "secondary"} size="sm">
                                      {exists ? <T>Name already used</T> : <T>New</T>}
                                    </Badge>
                                  </li>
                                );
                              })
                            : null}
                          {toAgents.map((agent) => (
                            <li
                              key={agent.id}
                              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground"
                            >
                              <MemberAvatar id={agent.id} name={agent.name} className="size-5" />
                              <span className="truncate">{agent.name}</span>
                            </li>
                          ))}
                          {toAgents.length === 0 && (done || selected.length === 0) ? (
                            <li className="px-2 py-3 text-xs text-muted-foreground">
                              <T>This server has no bots.</T>
                            </li>
                          ) : null}
                        </>
                      )}
                    </ul>
                  </section>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      size="compact"
                      type="url"
                      value={remoteUrl}
                      onChange={(event) => setRemoteUrl(event.target.value)}
                      placeholder={gt`Target server URL (https://...)`}
                      aria-label={gt`Target server URL`}
                      disabled={busy}
                    />
                    <Input
                      size="compact"
                      type="password"
                      value={remoteToken}
                      onChange={(event) => setRemoteToken(event.target.value)}
                      placeholder={gt`Auth token (optional)`}
                      aria-label={gt`Auth token`}
                      disabled={busy}
                    />
                  </div>
                  <ul className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5">
                    {fromAgents === null ? (
                      <li className="px-2 py-2 text-xs text-muted-foreground">
                        <T>Reading your bots…</T>
                      </li>
                    ) : agents.length === 0 ? (
                      <li className="px-2 py-2 text-xs text-muted-foreground">
                        <T>This server has no bots.</T>
                      </li>
                    ) : (
                      agents.map((agent) => (
                        <li key={agent.id}>
                          <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent/40">
                            <span className="flex min-w-0 items-center gap-2">
                              <Checkbox
                                checked={!excluded.has(agent.id)}
                                disabled={busy}
                                aria-label={agent.name}
                                onCheckedChange={(checked) =>
                                  toggleAgent(agent.id, Boolean(checked))
                                }
                              />
                              <MemberAvatar id={agent.id} name={agent.name} className="size-5" />
                              <span className="truncate font-medium">{agent.name}</span>
                            </span>
                            {agent.fileBytes > 0 ? (
                              <span className="shrink-0 text-muted-foreground">
                                {formatBytes(agent.fileBytes)}
                              </span>
                            ) : null}
                          </label>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              )}

              {!done ? (
                <div className="space-y-2.5 rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium">
                        <T>Workspace files</T>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        <T>Files your bots made, and the Shared folder.</T>
                      </div>
                    </div>
                    <Switch
                      checked={includeFiles}
                      disabled={busy}
                      aria-label={gt`Workspace files`}
                      onCheckedChange={(checked) => setIncludeFiles(Boolean(checked))}
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-border/60 pt-2.5 text-xs">
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={includeChannels}
                        disabled={busy}
                        onCheckedChange={(checked) => setIncludeChannels(Boolean(checked))}
                      />
                      <T>Channels</T>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={includeChannels && includeChannelMessages}
                        disabled={busy || !includeChannels}
                        onCheckedChange={(checked) => setIncludeChannelMessages(Boolean(checked))}
                      />
                      <T>Channel messages</T>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={includeHistory}
                        disabled={busy}
                        onCheckedChange={(checked) => setIncludeHistory(Boolean(checked))}
                      />
                      <T>Conversation history</T>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={includeWorkflows}
                        disabled={busy}
                        onCheckedChange={(checked) => setIncludeWorkflows(Boolean(checked))}
                      />
                      <T>Workflows</T>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={includeSettings}
                        disabled={busy}
                        onCheckedChange={(checked) => setIncludeSettings(Boolean(checked))}
                      />
                      <T>Sidebar layout</T>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={includeServerPreferences}
                        disabled={busy}
                        onCheckedChange={(checked) => setIncludeServerPreferences(Boolean(checked))}
                      />
                      <T>Server preferences</T>
                    </label>
                  </div>
                </div>
              ) : null}

              {loadError ? (
                <BotTransferAlert title={gt`The bots could not be read`} description={loadError} />
              ) : null}
              {error ? (
                <BotTransferAlert title={gt`The copy did not finish`} description={error} />
              ) : null}

              {busy && progress ? <BotTransferUploadProgress progress={progress} /> : null}

              {done && result ? (
                <div className="space-y-2.5">
                  <p className="flex items-center gap-1.5 text-sm font-semibold" role="status">
                    {result.importedAgents > 0 ? (
                      <CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden />
                    ) : null}
                    <T>
                      Copied <Var>{result.importedAgents}</Var> bots to{" "}
                      <Var>{result.targetLabel}</Var>
                    </T>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      <Var>{result.importedChannels}</Var> channels ·{" "}
                      <Var>{result.importedWorkflows}</Var> workflows ·{" "}
                      <Var>{result.importedChannelMessages}</Var> messages ·{" "}
                      <Var>{result.importedHistoryThreads}</Var> history threads
                    </T>
                  </p>
                  {result.skipped.length > 0 ? (
                    <BotTransferNotes
                      title={gt`Not imported`}
                      notes={result.skipped.map((entry) => `${entry.name}: ${entry.reason}`)}
                    />
                  ) : null}
                  {result.warnings.length > 0 ? (
                    <BotTransferNotes title={gt`Check these`} notes={result.warnings} />
                  ) : null}
                </div>
              ) : (
                <BotTransferNotMoved variant={includeFiles ? "copy" : "copyNoFiles"} />
              )}
            </div>
          </DialogPanel>

          <DialogFooter>
            {done ? (
              <>
                <Button
                  type="button"
                  variant={
                    mode === "connected" && toServer && toId !== environmentId ? "ghost" : "default"
                  }
                  onClick={() => onOpenChange(false)}
                >
                  <T>Done</T>
                </Button>
                {mode === "connected" && toServer && toId && toId !== environmentId ? (
                  <Button
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      void navigate({ to: "/settings/bots", search: { machine: toId } });
                    }}
                  >
                    <T>
                      Open <Var>{toServer.label}</Var>
                    </T>
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onOpenChange(false)}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() =>
                    duplicates.length > 0 ? setConfirmingDuplicates(true) : startCopy()
                  }
                >
                  <SendIcon className="size-3.5" aria-hidden />
                  {busy ? (
                    <T>Copying…</T>
                  ) : (
                    gt`${plural({ count: selected.length }, { one: part`Copy ${{ count: selected.length }} bot`, other: part`Copy ${{ count: selected.length }} bots` })}`
                  )}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog open={confirmingDuplicates} onOpenChange={setConfirmingDuplicates}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Copy duplicate bots?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                <Var>{toServer?.label ?? ""}</Var> already has bots with these names:{" "}
                <Var>{duplicates.map((agent) => agent.name).join(", ")}</Var>. The copy adds a
                second bot for each one. Each copy is a separate bot with its own chats, files, and
                memories.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogAction
              onClick={() => {
                setConfirmingDuplicates(false);
                startCopy();
              }}
            >
              <T>Copy duplicates</T>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function EnvironmentPicker({
  environments,
  value,
  disabled,
  label,
  onChange,
}: {
  readonly environments: readonly EnvironmentPresentation[];
  readonly value: EnvironmentId | null;
  readonly disabled: boolean;
  readonly label: string;
  readonly onChange: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const current = environments.find((env) => env.environmentId === value) ?? null;

  return (
    <Select<EnvironmentId>
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next && next !== value) onChange(next);
      }}
    >
      <SelectTrigger size="compact" aria-label={label}>
        <SelectValue placeholder={gt`Choose a server`}>
          {current ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <EnvironmentMachineIcon
                kind={resolveEnvironmentMachineKind(current.serverConfig)}
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="truncate">{current.label}</span>
            </span>
          ) : null}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {environments.map((env) => (
          <SelectItem key={env.environmentId} value={env.environmentId}>
            <span className="flex min-w-0 items-center gap-2">
              <EnvironmentMachineIcon
                kind={resolveEnvironmentMachineKind(env.serverConfig)}
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="truncate">{env.label}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
