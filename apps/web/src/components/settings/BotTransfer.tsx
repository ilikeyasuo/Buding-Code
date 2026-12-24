import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
} from "@t3tools/contracts/openbotTransfer";
import { part, plural, T, useGT, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ArrowRightIcon,
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  DownloadIcon,
  FolderOpenIcon,
  HashIcon,
  MonitorIcon,
  RefreshCwIcon,
  SettingsIcon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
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
import { CopyBotsDialog } from "./CopyBotsDialog";

type TransferScreen = "home" | "export" | "import";

interface PreviewState {
  readonly token: string;
  readonly appVersion: string;
  readonly exportedAt: string | null;
  readonly agents: readonly OpenBotTransferPreviewAgent[];
  readonly channels: readonly OpenBotTransferPreviewChannel[];
  readonly workflowCount: number;
  readonly hasSettings: boolean;
  readonly channelMessageCount?: number | undefined;
  readonly historyThreadCount?: number | undefined;
  readonly hasServerPreferences?: boolean | undefined;
  readonly warnings: readonly string[];
}

interface ExportSavedState {
  readonly fileName: string;
  readonly warnings: readonly string[];
}

interface ImportDoneState {
  readonly importedAgents: number;
  readonly importedChannels: number;
  readonly importedWorkflows: number;
  readonly skipped: ReadonlyArray<{ readonly name: string; readonly reason: string }>;
  readonly warnings: readonly string[];
}

function formatExportDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function toggleId(list: readonly string[], item: string): string[] {
  return list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item];
}

export function BotTransferPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const summarySeqRef = useRef(0);

  const [screen, setScreen] = useState<TransferScreen>("home");
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [summaryState, setSummaryState] = useState<{
    readonly environmentId: EnvironmentId;
    readonly agents: readonly OpenBotTransferAgentSummary[];
    readonly channelCount: number;
    readonly workflowCount: number;
  } | null>(null);
  const [inspectSettledEnvId, setInspectSettledEnvId] = useState<EnvironmentId | null>(null);

  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [choosingExportAgents, setChoosingExportAgents] = useState(false);
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeChannels, setIncludeChannels] = useState(true);
  const [includeChannelMessages, setIncludeChannelMessages] = useState(true);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [includeWorkflows, setIncludeWorkflows] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeServerPreferences, setIncludeServerPreferences] = useState(true);
  const [exportProgress, setExportProgress] = useState<TransferUploadState | null>(null);
  const [exportSaved, setExportSaved] = useState<ExportSavedState | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const [uploadProgress, setUploadProgress] = useState<TransferUploadState | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [importDone, setImportDone] = useState<ImportDoneState | null>(null);
  const [importAgentKeys, setImportAgentKeys] = useState<readonly string[]>([]);
  const [importChannelKeys, setImportChannelKeys] = useState<readonly string[]>([]);
  const [importChannelMessages, setImportChannelMessages] = useState(true);
  const [importHistory, setImportHistory] = useState(true);
  const [importWorkflows, setImportWorkflows] = useState(true);
  const [importSettings, setImportSettings] = useState(true);
  const [importServerPreferences, setImportServerPreferences] = useState(true);
  const [confirmingImportDuplicates, setConfirmingImportDuplicates] = useState(false);

  const summaryLoaded = summaryState?.environmentId === environmentId;
  const agents = summaryLoaded ? summaryState.agents : [];
  const channelCount = summaryLoaded ? summaryState.channelCount : 0;
  const workflowCount = summaryLoaded ? summaryState.workflowCount : 0;
  const inspecting = canTransfer && !summaryLoaded && inspectSettledEnvId !== environmentId;

  const loadSummary = async () => {
    const seq = ++summarySeqRef.current;
    setBusy(true);
    setExportError(null);
    const res = await runTransfer({ environmentId, input: { _tag: "summary" } });
    if (summarySeqRef.current !== seq) return;
    setBusy(false);
    setInspectSettledEnvId(environmentId);
    if (res._tag === "Success" && res.value._tag === "summary") {
      setSummaryState({
        environmentId,
        agents: res.value.agents,
        channelCount: res.value.channelCount,
        workflowCount: res.value.workflowCount,
      });
      setSelectedAgentIds(res.value.agents.map((agent) => agent.id));
    }
  };

  const fetchSummaryForEnvironment = useEffectEvent((targetEnvironmentId: EnvironmentId) => {
    const seq = ++summarySeqRef.current;
    void runTransfer({ environmentId: targetEnvironmentId, input: { _tag: "summary" } }).then(
      (res) => {
        if (summarySeqRef.current !== seq) return;
        setInspectSettledEnvId(targetEnvironmentId);
        if (res._tag === "Success" && res.value._tag === "summary") {
          setSummaryState({
            environmentId: targetEnvironmentId,
            agents: res.value.agents,
            channelCount: res.value.channelCount,
            workflowCount: res.value.workflowCount,
          });
          setSelectedAgentIds(res.value.agents.map((agent) => agent.id));
        }
      },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-inspect the instance summary when the panel mounts or the target environment changes.
  useEffect(() => {
    if (!canTransfer) return;
    fetchSummaryForEnvironment(environmentId);
  }, [environmentId, canTransfer]);

  const applyTemplatesPreset = () => {
    setIncludeFiles(false);
    setIncludeChannels(true);
    setIncludeChannelMessages(false);
    setIncludeHistory(false);
    setIncludeWorkflows(true);
    setIncludeSettings(true);
    setIncludeServerPreferences(false);
  };

  const applyEverythingPreset = () => {
    setIncludeFiles(true);
    setIncludeChannels(true);
    setIncludeChannelMessages(true);
    setIncludeHistory(true);
    setIncludeWorkflows(true);
    setIncludeSettings(true);
    setIncludeServerPreferences(true);
    if (selectedAgentIds.length === 0 && agents.length > 0) {
      setSelectedAgentIds(agents.map((agent) => agent.id));
    }
  };

  const exportInstance = async () => {
    setBusy(true);
    setExportError(null);
    setExportSaved(null);
    setExportProgress(null);

    const exported = await runTransfer({
      environmentId,
      input: {
        _tag: "export",
        agentIds: [...selectedAgentIds],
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
      setBusy(false);
      setExportError(gt`The export did not finish.`);
      return;
    }

    const { token, fileName, size, warnings } = exported.value;
    const chunks: Uint8Array[] = [];
    let offset = 0;
    let done = false;
    setExportProgress({ sent: 0, total: size, phase: "downloading" });

    while (!done) {
      const partRes = await runTransfer({
        environmentId,
        input: {
          _tag: "downloadPart",
          token,
          offset,
          length: OPENBOT_TRANSFER_PART_BYTES,
        },
      });
      if (partRes._tag !== "Success" || partRes.value._tag !== "part") {
        setBusy(false);
        setExportProgress(null);
        setExportError(gt`Could not download the exported archive.`);
        return;
      }
      chunks.push(partRes.value.bytes);
      offset = partRes.value.offset;
      done = partRes.value.done;
      setExportProgress({ sent: offset, total: size, phase: "downloading" });
    }
    setBusy(false);
    setExportProgress(null);

    const total = new Uint8Array(size);
    let pos = 0;
    for (const chunk of chunks) {
      total.set(chunk, pos);
      pos += chunk.byteLength;
    }
    const blob = new Blob([total], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    setExportSaved({ fileName, warnings });
    toastManager.add({ type: "success", title: gt`Instance archive downloaded` });
  };

  const handleFileSelected = async (file: File) => {
    setBusy(true);
    setImportError(null);
    setImportDone(null);
    setUploadProgress({ sent: 0, total: file.size, phase: "uploading" });

    const bytes = new Uint8Array(await file.arrayBuffer());
    const opened = await runTransfer({
      environmentId,
      input: { _tag: "uploadOpen", size: bytes.byteLength },
    });
    if (opened._tag !== "Success" || opened.value._tag !== "opened") {
      setBusy(false);
      setUploadProgress(null);
      setImportError(gt`Could not start uploading the archive.`);
      return;
    }

    const uploadId = opened.value.uploadId;
    let offset = 0;
    while (offset < bytes.byteLength) {
      const end = Math.min(offset + OPENBOT_TRANSFER_PART_BYTES, bytes.byteLength);
      const slice = bytes.subarray(offset, end);
      const partRes = await runTransfer({
        environmentId,
        input: { _tag: "uploadPart", uploadId, offset, bytes: slice },
      });
      if (partRes._tag !== "Success" || partRes.value._tag !== "received") {
        setBusy(false);
        setUploadProgress(null);
        setImportError(gt`Upload was interrupted before the file finished sending.`);
        return;
      }
      offset = partRes.value.offset;
      setUploadProgress({ sent: offset, total: bytes.byteLength, phase: "uploading" });
    }

    setUploadProgress({ sent: bytes.byteLength, total: bytes.byteLength, phase: "reading" });
    const prevRes = await runTransfer({
      environmentId,
      input: { _tag: "preview", uploadId },
    });
    setBusy(false);
    setUploadProgress(null);

    if (prevRes._tag !== "Success" || prevRes.value._tag !== "preview") {
      setImportError(gt`The file could not be opened.`);
      return;
    }

    setPreview(prevRes.value);
    setImportAgentKeys(prevRes.value.agents.map((agent) => agent.key));
    setImportChannelKeys(prevRes.value.channels.map((channel) => channel.key));
    setImportChannelMessages((prevRes.value.channelMessageCount ?? 0) > 0);
    setImportHistory((prevRes.value.historyThreadCount ?? 0) > 0);
    setImportWorkflows(prevRes.value.workflowCount > 0);
    setImportSettings(prevRes.value.hasSettings);
    setImportServerPreferences(prevRes.value.hasServerPreferences === true);
  };

  const applyImport = async () => {
    if (!preview) return;
    setBusy(true);
    setImportError(null);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const res = await runTransfer({
      environmentId,
      input: {
        _tag: "apply",
        token: preview.token,
        agentKeys: [...importAgentKeys],
        channelKeys: [...importChannelKeys],
        includeChannelMessages: importChannelMessages,
        includeHistory: importHistory,
        includeWorkflows: importWorkflows,
        includeSettings: importSettings,
        includeServerPreferences: importServerPreferences,
        timezone,
      },
    });
    setBusy(false);
    if (res._tag !== "Success" || res.value._tag !== "applied") {
      setImportError(gt`The import did not finish.`);
      return;
    }
    const { importedAgents, importedChannels, importedWorkflows, skipped, warnings } = res.value;
    setPreview(null);
    setImportDone({
      importedAgents: importedAgents.length,
      importedChannels: importedChannels.length,
      importedWorkflows,
      skipped,
      warnings,
    });
    toastManager.add({
      type: "success",
      title: gt`Imported ${{ bots: importedAgents.length }} bots, ${{ channels: importedChannels.length }} channels, ${{ workflows: importedWorkflows }} workflows`,
    });
    void loadSummary();
  };

  const discardPreview = async () => {
    if (!preview) return;
    const token = preview.token;
    setPreview(null);
    setImportError(null);
    await runTransfer({ environmentId, input: { _tag: "discard", token } });
  };

  const selectedExportAgents = agents.filter((agent) => selectedAgentIds.includes(agent.id));
  const allFileBytes = agents.reduce((total, agent) => total + agent.fileBytes, 0);
  const selectedFileBytes = selectedExportAgents.reduce(
    (total, agent) => total + agent.fileBytes,
    0,
  );
  const estimatedExportBytes = includeFiles ? selectedFileBytes : 0;

  const isTemplatesPreset =
    !includeFiles &&
    includeChannels &&
    !includeChannelMessages &&
    !includeHistory &&
    includeWorkflows &&
    includeSettings &&
    !includeServerPreferences;
  const isEverythingPreset =
    includeFiles &&
    includeChannels &&
    includeChannelMessages &&
    includeHistory &&
    includeWorkflows &&
    includeSettings &&
    includeServerPreferences;
  const exportPreset = isTemplatesPreset
    ? "templates"
    : isEverythingPreset
      ? "everything"
      : "custom";

  const previewChannelMessages = preview?.channelMessageCount ?? 0;
  const previewHistoryThreads = preview?.historyThreadCount ?? 0;
  const selectedPreviewAgents = preview
    ? preview.agents.filter((agent) => importAgentKeys.includes(agent.key))
    : [];
  const previewDuplicates = selectedPreviewAgents.filter((agent) => agent.nameExists);
  const previewSelectedBytes = selectedPreviewAgents.reduce(
    (total, agent) => total + agent.fileBytes,
    0,
  );
  const previewSelectedMemories = selectedPreviewAgents.reduce(
    (total, agent) => total + agent.memoryCount,
    0,
  );
  const previewSelectedRoutines = selectedPreviewAgents.reduce(
    (total, agent) => total + agent.routineCount,
    0,
  );

  return (
    <div className="space-y-4" aria-busy={busy || undefined}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".openbot,.zip,application/zip"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) {
            setScreen("import");
            void handleFileSelected(file);
          }
        }}
      />

      {screen === "home" ? (
        <div className="space-y-4">
          <header className="space-y-1">
            <h3 className="text-sm font-semibold">
              <T>Move this server to another computer</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              <T>
                Your bots, their skills, routines, memories, channels, workflows, and files go into
                one archive.
              </T>
            </p>
          </header>

          <ol
            aria-label={gt`How a transfer works`}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground"
          >
            <li className="flex items-center gap-1.5">
              <MonitorIcon className="size-3.5 shrink-0" aria-hidden />
              <T>Export from the old server</T>
            </li>
            <ArrowRightIcon className="size-3.5 shrink-0 opacity-60" aria-hidden />
            <li className="flex items-center gap-1.5">
              <FolderOpenIcon className="size-3.5 shrink-0" aria-hidden />
              <T>Copy the .zip file</T>
            </li>
            <ArrowRightIcon className="size-3.5 shrink-0 opacity-60" aria-hidden />
            <li className="flex items-center gap-1.5">
              <MonitorIcon className="size-3.5 shrink-0" aria-hidden />
              <T>Import into the new server</T>
            </li>
          </ol>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <button
              type="button"
              disabled={!canTransfer}
              onClick={() => {
                setExportError(null);
                setExportSaved(null);
                setScreen("export");
              }}
              className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border bg-background p-3 text-left transition-colors hover:bg-accent/50 disabled:pointer-events-none disabled:opacity-60"
            >
              <DownloadIcon className="size-4 text-muted-foreground" aria-hidden />
              <span className="text-xs font-semibold">
                <T>Export from this server</T>
              </span>
              <span className="text-xs text-muted-foreground">
                <T>Save its bots and server settings to a file.</T>
              </span>
            </button>

            <button
              type="button"
              disabled={!canTransfer}
              onClick={() => {
                setImportError(null);
                setImportDone(null);
                setScreen("import");
              }}
              className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border bg-background p-3 text-left transition-colors hover:bg-accent/50 disabled:pointer-events-none disabled:opacity-60"
            >
              <UploadIcon className="size-4 text-muted-foreground" aria-hidden />
              <span className="text-xs font-semibold">
                <T>Import into this server</T>
              </span>
              <span className="text-xs text-muted-foreground">
                <T>Add the bots and server settings from a file.</T>
              </span>
            </button>

            <button
              type="button"
              disabled={!canTransfer}
              onClick={() => setCopyDialogOpen(true)}
              className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border bg-background p-3 text-left transition-colors hover:bg-accent/50 disabled:pointer-events-none disabled:opacity-60"
            >
              <ArrowLeftRightIcon className="size-4 text-muted-foreground" aria-hidden />
              <span className="text-xs font-semibold">
                <T>Copy to another server</T>
              </span>
              <span className="text-xs text-muted-foreground">
                <T>Send bots to another of your connected servers.</T>
              </span>
            </button>
          </div>

          <BotTransferNotMoved variant="transfer" />
        </div>
      ) : null}

      {screen === "export" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setExportError(null);
                setExportSaved(null);
                setScreen("home");
              }}
            >
              <ArrowLeftIcon className="size-3.5" aria-hidden />
              <T>Back</T>
            </Button>
            {!exportSaved ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy || !canTransfer}
                onClick={() => void loadSummary()}
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
                {summaryLoaded ? <T>Refresh</T> : <T>Inspect instance</T>}
              </Button>
            ) : null}
          </div>

          {exportSaved ? (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="space-y-1">
                <p className="flex items-center gap-1.5 text-sm font-semibold" role="status">
                  <CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden />
                  <T>Export saved</T>
                </p>
                <p className="font-mono text-xs text-muted-foreground wrap-anywhere">
                  {exportSaved.fileName}
                </p>
              </div>
              {exportSaved.warnings.length > 0 ? (
                <BotTransferNotes title={gt`Check these`} notes={exportSaved.warnings} />
              ) : null}
              <ol className="space-y-2.5 text-xs">
                <li className="flex gap-2.5">
                  <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-semibold"
                  >
                    1
                  </span>
                  <div className="space-y-0.5">
                    <div className="font-medium">
                      <T>Copy the file to the computer of the new server</T>
                    </div>
                    <div className="text-muted-foreground">
                      <T>Use a USB drive, AirDrop, or a cloud folder.</T>
                    </div>
                  </div>
                </li>
                <li className="flex gap-2.5">
                  <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-semibold"
                  >
                    2
                  </span>
                  <div className="space-y-0.5">
                    <div className="font-medium">
                      <T>Open Settings → Maintenance → Transfer on the new server</T>
                    </div>
                    <div className="text-muted-foreground">
                      <T>
                        Choose “Import into this server” and the file. You see what is in it before
                        anything changes.
                      </T>
                    </div>
                  </div>
                </li>
              </ol>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setExportSaved(null)}
                >
                  <T>Export again</T>
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <h3 className="text-sm font-semibold">
                <T>Export this server</T>
              </h3>

              {exportError ? (
                <BotTransferAlert title={gt`The export did not finish`} description={exportError} />
              ) : null}

              {!summaryLoaded && inspecting ? (
                <p className="text-xs text-muted-foreground">
                  <T>Reading your bots…</T>
                </p>
              ) : null}

              {summaryLoaded ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2.5">
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <span className="text-sm font-semibold">
                        {formatBytes(estimatedExportBytes)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        <T>
                          of <Var>{formatBytes(allFileBytes)}</Var> in workspace files
                        </T>
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <ToggleGroup
                        aria-label={gt`What goes into the file`}
                        value={[exportPreset === "custom" ? "" : exportPreset]}
                        onValueChange={([value]) => {
                          if (busy) return;
                          if (value === "templates") applyTemplatesPreset();
                          else if (value === "everything") applyEverythingPreset();
                        }}
                      >
                        <ToggleGroupItem value="templates" disabled={busy}>
                          <T>Templates</T>
                        </ToggleGroupItem>
                        <ToggleGroupItem value="everything" disabled={busy}>
                          <T>Everything</T>
                        </ToggleGroupItem>
                      </ToggleGroup>
                      {exportPreset === "custom" ? (
                        <Badge variant="outline" size="sm">
                          <T>Custom</T>
                        </Badge>
                      ) : null}
                    </div>
                  </div>

                  <div className="divide-y divide-border/60 rounded-lg border border-border">
                    <ExportSwitchRow
                      label={gt`Bots and their setup`}
                      description={gt`${plural({ count: selectedExportAgents.length }, { one: part`${{ count: selectedExportAgents.length }} bot`, other: part`${{ count: selectedExportAgents.length }} bots` })} · ${plural({ count: channelCount }, { one: part`${{ count: channelCount }} channel`, other: part`${{ count: channelCount }} channels` })} · ${plural({ count: workflowCount }, { one: part`${{ count: workflowCount }} workflow`, other: part`${{ count: workflowCount }} workflows` })}. Always in the file.`}
                      checked
                      disabled
                      onCheckedChange={() => undefined}
                    />
                    <ExportSwitchRow
                      label={gt`Workspace files`}
                      description={gt`${{ size: formatBytes(selectedFileBytes) }} · Files your bots made, and the Shared folder.`}
                      checked={includeFiles}
                      disabled={busy}
                      onCheckedChange={setIncludeFiles}
                    />
                    <ExportSwitchRow
                      label={gt`Channels`}
                      description={gt`Channel definitions, members, shared instructions, memories, and routines.`}
                      checked={includeChannels}
                      disabled={busy}
                      onCheckedChange={setIncludeChannels}
                    />
                    <ExportSwitchRow
                      label={gt`Channel messages`}
                      description={gt`Messages and routine run history of exported channels.`}
                      checked={includeChannels && includeChannelMessages}
                      disabled={busy || !includeChannels}
                      onCheckedChange={setIncludeChannelMessages}
                    />
                    <ExportSwitchRow
                      label={gt`Chat history`}
                      description={gt`Direct chats and side threads so bots can continue with context.`}
                      checked={includeHistory}
                      disabled={busy}
                      onCheckedChange={setIncludeHistory}
                    />
                    <ExportSwitchRow
                      label={gt`Workflows`}
                      description={gt`Saved routine flows and visual workflows.`}
                      checked={includeWorkflows}
                      disabled={busy}
                      onCheckedChange={setIncludeWorkflows}
                    />
                    <ExportSwitchRow
                      label={gt`Sidebar layout and settings`}
                      description={gt`Sidebar sections, custom model providers, MCP server definitions, and shared skills.`}
                      checked={includeSettings}
                      disabled={busy}
                      onCheckedChange={setIncludeSettings}
                    />
                    <ExportSwitchRow
                      label={gt`Server preferences`}
                      description={gt`Time zone, memory and skill settings, and server-level preferences.`}
                      checked={includeServerPreferences}
                      disabled={busy}
                      onCheckedChange={setIncludeServerPreferences}
                    />
                  </div>

                  {agents.length > 0 ? (
                    <div className="space-y-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="link"
                        aria-expanded={choosingExportAgents}
                        onClick={() => setChoosingExportAgents((prev) => !prev)}
                      >
                        {choosingExportAgents ? (
                          <T>Hide bots</T>
                        ) : (
                          <T>
                            Choose bots (<Var>{selectedExportAgents.length}</Var> of{" "}
                            <Var>{agents.length}</Var>)
                          </T>
                        )}
                      </Button>

                      {choosingExportAgents ? (
                        <ul className="space-y-1">
                          {agents.map((agent) => (
                            <li key={agent.id}>
                              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs">
                                <span className="flex min-w-0 items-center gap-2">
                                  <Checkbox
                                    checked={selectedAgentIds.includes(agent.id)}
                                    disabled={busy}
                                    aria-label={gt`Include ${{ name: agent.name }}`}
                                    onCheckedChange={() =>
                                      setSelectedAgentIds((prev) => toggleId(prev, agent.id))
                                    }
                                  />
                                  <MemberAvatar
                                    id={agent.id}
                                    name={agent.name}
                                    className="size-6"
                                  />
                                  <span className="truncate font-medium">{agent.name}</span>
                                </span>
                                <span className="shrink-0 text-muted-foreground">
                                  <T>
                                    <Var>{agent.memoryCount}</Var> memories ·{" "}
                                    <Var>{agent.routineCount}</Var> routines
                                  </T>
                                  {includeFiles && agent.fileCount > 0 ? (
                                    <>
                                      {" · "}
                                      <T>
                                        <Var>{agent.fileCount}</Var> files (
                                        <Var>{formatBytes(agent.fileBytes)}</Var>)
                                      </T>
                                    </>
                                  ) : null}
                                </span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}

                  {exportProgress ? <BotTransferUploadProgress progress={exportProgress} /> : null}

                  <BotTransferNotMoved variant="transfer" />

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        busy ||
                        !canTransfer ||
                        (selectedAgentIds.length === 0 &&
                          !includeWorkflows &&
                          !includeServerPreferences)
                      }
                      onClick={() => void exportInstance()}
                    >
                      <DownloadIcon className="size-3.5" aria-hidden />
                      {busy ? <T>Exporting…</T> : <T>Save export file…</T>}
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {screen === "import" ? (
        <div className="space-y-4">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (preview) void discardPreview();
              setImportError(null);
              setImportDone(null);
              setScreen("home");
            }}
          >
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>Back</T>
          </Button>

          {!preview && !importDone ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">
                  <T>Import into this server</T>
                </h3>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Choose the file you exported from the other server. It ends in .zip or .openbot.
                  </T>
                </p>
              </div>

              {importError ? (
                <BotTransferAlert
                  title={gt`The file could not be opened`}
                  description={importError}
                />
              ) : null}

              <div>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !canTransfer}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon className="size-3.5" aria-hidden />
                  {busy ? <T>Reading the file…</T> : <T>Choose file…</T>}
                </Button>
              </div>

              {uploadProgress ? <BotTransferUploadProgress progress={uploadProgress} /> : null}

              <BotTransferNotMoved variant="transfer" />
            </div>
          ) : null}

          {preview ? (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold">
                  <T>This file contains</T>
                </h3>
                <p className="text-xs text-muted-foreground">
                  {preview.exportedAt ? (
                    <T>
                      OpenBot <Var>{preview.appVersion}</Var> · exported{" "}
                      <Var>{formatExportDate(preview.exportedAt)}</Var>
                    </T>
                  ) : (
                    <T>
                      OpenBot <Var>{preview.appVersion}</Var>
                    </T>
                  )}
                </p>
              </div>

              <ul
                aria-label={gt`What the file contains`}
                className="grid gap-1.5 rounded-lg border border-border/70 bg-muted/25 p-2.5 text-xs sm:grid-cols-3"
              >
                <li className="flex items-center gap-1.5">
                  <BotIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span>
                    {gt`${plural({ count: selectedPreviewAgents.length }, { one: part`${{ count: selectedPreviewAgents.length }} bot`, other: part`${{ count: selectedPreviewAgents.length }} bots` })}`}
                  </span>
                </li>
                <li className="flex items-center gap-1.5">
                  <CalendarClockIcon
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span>
                    {gt`${plural({ count: previewSelectedRoutines }, { one: part`${{ count: previewSelectedRoutines }} routine`, other: part`${{ count: previewSelectedRoutines }} routines` })}`}
                  </span>
                </li>
                <li className="flex items-center gap-1.5">
                  <BrainIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span>
                    {gt`${plural({ count: previewSelectedMemories }, { one: part`${{ count: previewSelectedMemories }} memory`, other: part`${{ count: previewSelectedMemories }} memories` })}`}
                  </span>
                </li>
                <li className="flex items-center gap-1.5">
                  <FolderOpenIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span>
                    {previewSelectedBytes > 0 ? (
                      <T>
                        <Var>{formatBytes(previewSelectedBytes)}</Var> of files
                      </T>
                    ) : (
                      <T>No files</T>
                    )}
                  </span>
                </li>
                <li className="flex items-center gap-1.5">
                  <HashIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span>
                    {gt`${plural({ count: importChannelKeys.length }, { one: part`${{ count: importChannelKeys.length }} channel`, other: part`${{ count: importChannelKeys.length }} channels` })}`}
                  </span>
                </li>
                <li className="flex items-center gap-1.5">
                  <SettingsIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span>{importSettings ? <T>Server settings</T> : <T>No server settings</T>}</span>
                </li>
              </ul>

              {importError ? (
                <BotTransferAlert title={gt`The import did not finish`} description={importError} />
              ) : null}

              {preview.warnings.length > 0 ? (
                <BotTransferNotes title={gt`Before the import starts`} notes={preview.warnings} />
              ) : null}

              {preview.agents.length > 0 ? (
                <ul aria-label={gt`Bots in the file`} className="space-y-1">
                  {preview.agents.map((agent) => (
                    <li key={agent.key}>
                      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-xs">
                        <span className="flex min-w-0 items-center gap-2">
                          <Checkbox
                            checked={importAgentKeys.includes(agent.key)}
                            disabled={busy}
                            aria-label={gt`Include ${{ name: agent.name }}`}
                            onCheckedChange={() =>
                              setImportAgentKeys((prev) => toggleId(prev, agent.key))
                            }
                          />
                          <MemberAvatar id={agent.key} name={agent.name} className="size-6" />
                          <span className="truncate font-medium">{agent.name}</span>
                          {agent.nameExists ? (
                            <Badge variant="outline" size="sm">
                              <T>Name already used</T>
                            </Badge>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          <T>
                            <Var>{agent.memoryCount}</Var> memories ·{" "}
                            <Var>{agent.routineCount}</Var> routines · <Var>{agent.fileCount}</Var>{" "}
                            files (<Var>{formatBytes(agent.fileBytes)}</Var>)
                          </T>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : null}

              {preview.channels.length > 0 ? (
                <ul className="space-y-1">
                  {preview.channels.map((channel) => (
                    <li key={channel.key}>
                      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-xs">
                        <span className="flex min-w-0 items-center gap-2">
                          <Checkbox
                            checked={importChannelKeys.includes(channel.key)}
                            disabled={busy}
                            aria-label={channel.name}
                            onCheckedChange={() =>
                              setImportChannelKeys((prev) => toggleId(prev, channel.key))
                            }
                          />
                          <span className="truncate font-medium">#{channel.name}</span>
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          <T>
                            <Var>{channel.memberKeys.length}</Var> members
                          </T>
                          {(channel.messageCount ?? 0) > 0 ? (
                            <>
                              {" · "}
                              <T>
                                <Var>{channel.messageCount ?? 0}</Var> messages
                              </T>
                            </>
                          ) : null}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="flex flex-wrap gap-3 text-xs">
                {previewChannelMessages > 0 ? (
                  <label className="flex items-center gap-1.5">
                    <Checkbox
                      checked={importChannelMessages}
                      disabled={busy}
                      onCheckedChange={(v) => setImportChannelMessages(Boolean(v))}
                    />
                    <T>
                      Include channel messages (<Var>{previewChannelMessages}</Var>)
                    </T>
                  </label>
                ) : null}
                {previewHistoryThreads > 0 ? (
                  <label className="flex items-center gap-1.5">
                    <Checkbox
                      checked={importHistory}
                      disabled={busy}
                      onCheckedChange={(v) => setImportHistory(Boolean(v))}
                    />
                    <T>
                      Include conversation history (<Var>{previewHistoryThreads}</Var>)
                    </T>
                  </label>
                ) : null}
                {preview.workflowCount > 0 ? (
                  <label className="flex items-center gap-1.5">
                    <Checkbox
                      checked={importWorkflows}
                      disabled={busy}
                      onCheckedChange={(v) => setImportWorkflows(Boolean(v))}
                    />
                    <T>
                      Import <Var>{preview.workflowCount}</Var> workflows
                    </T>
                  </label>
                ) : null}
                {preview.hasSettings ? (
                  <label className="flex items-center gap-1.5">
                    <Checkbox
                      checked={importSettings}
                      disabled={busy}
                      onCheckedChange={(v) => setImportSettings(Boolean(v))}
                    />
                    <T>Import server settings</T>
                  </label>
                ) : null}
                {preview.hasServerPreferences ? (
                  <label className="flex items-center gap-1.5">
                    <Checkbox
                      checked={importServerPreferences}
                      disabled={busy}
                      onCheckedChange={(v) => setImportServerPreferences(Boolean(v))}
                    />
                    <T>Import server preferences</T>
                  </label>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void discardPreview()}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={
                    busy ||
                    !canTransfer ||
                    (importAgentKeys.length === 0 &&
                      !importWorkflows &&
                      !importSettings &&
                      !importServerPreferences)
                  }
                  onClick={() =>
                    previewDuplicates.length > 0
                      ? setConfirmingImportDuplicates(true)
                      : void applyImport()
                  }
                >
                  {busy ? (
                    <T>Importing…</T>
                  ) : importAgentKeys.length > 0 ? (
                    gt`${plural({ count: importAgentKeys.length }, { one: part`Import ${{ count: importAgentKeys.length }} bot`, other: part`Import ${{ count: importAgentKeys.length }} bots` })}`
                  ) : (
                    <T>Import server settings</T>
                  )}
                </Button>
              </div>
            </div>
          ) : null}

          {importDone ? (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="space-y-1">
                <p className="flex items-center gap-1.5 text-sm font-semibold" role="status">
                  {importDone.importedAgents > 0 ? (
                    <CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden />
                  ) : null}
                  {gt`${plural({ count: importDone.importedAgents }, { one: part`${{ count: importDone.importedAgents }} bot imported`, other: part`${{ count: importDone.importedAgents }} bots imported` })}`}
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Imported bots use the approval rules of this server.{" "}
                    <Var>{importDone.importedChannels}</Var> channels ·{" "}
                    <Var>{importDone.importedWorkflows}</Var> workflows
                  </T>
                </p>
              </div>
              {importDone.skipped.length > 0 ? (
                <BotTransferNotes
                  title={gt`Not imported`}
                  notes={importDone.skipped.map((entry) => `${entry.name}: ${entry.reason}`)}
                />
              ) : null}
              {importDone.warnings.length > 0 ? (
                <BotTransferNotes title={gt`Check these`} notes={importDone.warnings} />
              ) : null}
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setImportDone(null);
                    setScreen("home");
                  }}
                >
                  <T>Done</T>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {copyDialogOpen ? (
        <CopyBotsDialog
          open
          onOpenChange={setCopyDialogOpen}
          environmentId={environmentId}
          onCopied={() => void loadSummary()}
        />
      ) : null}

      <AlertDialog open={confirmingImportDuplicates} onOpenChange={setConfirmingImportDuplicates}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Import duplicate bots?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                These bots already exist on this server:{" "}
                <Var>{previewDuplicates.map((agent) => agent.name).join(", ")}</Var>. The import
                adds a second copy of each one. Each copy is a separate bot with its own chats,
                files, and memories.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogAction
              onClick={() => {
                setConfirmingImportDuplicates(false);
                void applyImport();
              }}
            >
              <T>Import duplicates</T>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function ExportSwitchRow({
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <div className="min-w-0">
        <div className="text-xs font-medium">{label}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onCheckedChange={(value) => onCheckedChange(Boolean(value))}
      />
    </div>
  );
}
