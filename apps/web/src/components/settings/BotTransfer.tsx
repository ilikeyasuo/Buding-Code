import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { DownloadIcon, RefreshCwIcon, SendIcon, UploadIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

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

interface RemoteCopySummary {
  readonly targetUrl: string;
  readonly importedAgents: number;
  readonly importedChannels: number;
  readonly importedWorkflows: number;
  readonly importedChannelMessages: number;
  readonly importedHistoryThreads: number;
  readonly appliedServerPreferences: boolean;
  readonly warnings: readonly string[];
}

export function BotTransferPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const summarySeqRef = useRef(0);

  const [busy, setBusy] = useState(false);
  const [summaryState, setSummaryState] = useState<{
    readonly environmentId: EnvironmentId;
    readonly agents: readonly OpenBotTransferAgentSummary[];
    readonly channelCount: number;
    readonly workflowCount: number;
  } | null>(null);
  const [inspectSettledEnvId, setInspectSettledEnvId] = useState<EnvironmentId | null>(null);
  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeChannels, setIncludeChannels] = useState(true);
  const [includeChannelMessages, setIncludeChannelMessages] = useState(true);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [includeWorkflows, setIncludeWorkflows] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeServerPreferences, setIncludeServerPreferences] = useState(true);

  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [importAgentKeys, setImportAgentKeys] = useState<readonly string[]>([]);
  const [importChannelKeys, setImportChannelKeys] = useState<readonly string[]>([]);
  const [importChannelMessages, setImportChannelMessages] = useState(true);
  const [importHistory, setImportHistory] = useState(true);
  const [importWorkflows, setImportWorkflows] = useState(true);
  const [importSettings, setImportSettings] = useState(true);
  const [importServerPreferences, setImportServerPreferences] = useState(true);

  const [remoteUrl, setRemoteUrl] = useState("");
  const [remoteToken, setRemoteToken] = useState("");
  const [remoteResult, setRemoteResult] = useState<RemoteCopySummary | null>(null);

  const summaryLoaded = summaryState?.environmentId === environmentId;
  const agents = summaryLoaded ? summaryState.agents : [];
  const channelCount = summaryLoaded ? summaryState.channelCount : 0;
  const workflowCount = summaryLoaded ? summaryState.workflowCount : 0;
  const inspecting = canTransfer && !summaryLoaded && inspectSettledEnvId !== environmentId;

  const loadSummary = async () => {
    const seq = ++summarySeqRef.current;
    setBusy(true);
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
      setSelectedAgentIds(res.value.agents.map((a) => a.id));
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
          setSelectedAgentIds(res.value.agents.map((a) => a.id));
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
      return;
    }
    const { token, fileName, size } = exported.value;
    const chunks: Uint8Array[] = [];
    let offset = 0;
    let done = false;
    while (!done) {
      const part = await runTransfer({
        environmentId,
        input: {
          _tag: "downloadPart",
          token,
          offset,
          length: OPENBOT_TRANSFER_PART_BYTES,
        },
      });
      if (part._tag !== "Success" || part.value._tag !== "part") {
        setBusy(false);
        return;
      }
      chunks.push(part.value.bytes);
      offset = part.value.offset;
      done = part.value.done;
    }
    setBusy(false);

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
    toastManager.add({ type: "success", title: gt`Instance archive downloaded` });
  };

  const handleFileSelected = async (file: File) => {
    setBusy(true);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const opened = await runTransfer({
      environmentId,
      input: { _tag: "uploadOpen", size: bytes.byteLength },
    });
    if (opened._tag !== "Success" || opened.value._tag !== "opened") {
      setBusy(false);
      return;
    }
    const uploadId = opened.value.uploadId;
    let offset = 0;
    while (offset < bytes.byteLength) {
      const end = Math.min(offset + OPENBOT_TRANSFER_PART_BYTES, bytes.byteLength);
      const slice = bytes.subarray(offset, end);
      const part = await runTransfer({
        environmentId,
        input: { _tag: "uploadPart", uploadId, offset, bytes: slice },
      });
      if (part._tag !== "Success" || part.value._tag !== "received") {
        setBusy(false);
        return;
      }
      offset = part.value.offset;
    }
    const prev = await runTransfer({
      environmentId,
      input: { _tag: "preview", uploadId },
    });
    setBusy(false);
    if (prev._tag === "Success" && prev.value._tag === "preview") {
      setPreview(prev.value);
      setImportAgentKeys(prev.value.agents.map((a) => a.key));
      setImportChannelKeys(prev.value.channels.map((c) => c.key));
      setImportChannelMessages((prev.value.channelMessageCount ?? 0) > 0);
      setImportHistory((prev.value.historyThreadCount ?? 0) > 0);
      setImportWorkflows(prev.value.workflowCount > 0);
      setImportSettings(prev.value.hasSettings);
      setImportServerPreferences(prev.value.hasServerPreferences === true);
    }
  };

  const applyImport = async () => {
    if (!preview) return;
    setBusy(true);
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
    if (res._tag === "Success" && res.value._tag === "applied") {
      const { importedAgents, importedChannels, importedWorkflows } = res.value;
      setPreview(null);
      toastManager.add({
        type: "success",
        title: gt`Imported ${importedAgents.length} bots, ${importedChannels.length} channels, ${importedWorkflows} workflows`,
      });
      void loadSummary();
    }
  };

  const copyToRemoteServer = async () => {
    const trimmedUrl = remoteUrl.trim();
    if (!trimmedUrl) return;
    setBusy(true);
    setRemoteResult(null);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const trimmedToken = remoteToken.trim();
    const res = await runTransfer({
      environmentId,
      input: {
        _tag: "copyToRemote",
        targetUrl: trimmedUrl,
        ...(trimmedToken ? { authToken: trimmedToken } : {}),
        agentIds: [...selectedAgentIds],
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
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "copiedToRemote") {
      setRemoteResult({
        targetUrl: res.value.targetUrl,
        importedAgents: res.value.importedAgents.length,
        importedChannels: res.value.importedChannels.length,
        importedWorkflows: res.value.importedWorkflows,
        importedChannelMessages: res.value.importedChannelMessages ?? 0,
        importedHistoryThreads: res.value.importedHistoryThreads ?? 0,
        appliedServerPreferences: res.value.appliedServerPreferences === true,
        warnings: res.value.warnings,
      });
      toastManager.add({
        type: "success",
        title: gt`Copied ${res.value.importedAgents.length} bots and ${res.value.importedChannels.length} channels to ${res.value.targetUrl}`,
      });
    }
  };

  const toggleId = (list: readonly string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  const previewChannelMessages = preview?.channelMessageCount ?? 0;
  const previewHistoryThreads = preview?.historyThreadCount ?? 0;
  const previewSelectedBytes = preview
    ? preview.agents
        .filter((agent) => importAgentKeys.includes(agent.key))
        .reduce((total, agent) => total + agent.fileBytes, 0)
    : 0;

  const allFileBytes = agents.reduce((total, agent) => total + agent.fileBytes, 0);
  const estimatedExportBytes = includeFiles
    ? agents
        .filter((agent) => selectedAgentIds.includes(agent.id))
        .reduce((total, agent) => total + agent.fileBytes, 0)
    : 0;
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          <T>
            Export, restore, or copy a complete OpenBot instance (bots, files, memories, routines,
            channels, messages, conversation history, workflows, and server preferences). Secrets in
            Vault and connectors are never exported.
          </T>
        </p>
        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canTransfer}
            onClick={() => void loadSummary()}
          >
            <RefreshCwIcon className="size-3.5" />
            {summaryLoaded ? <T>Refresh</T> : <T>Inspect instance</T>}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canTransfer}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon className="size-3.5" />
            <T>Import instance ZIP</T>
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".openbot,.zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleFileSelected(file);
            }}
          />
        </div>
      </div>

      {!summaryLoaded && inspecting ? (
        <p className="text-xs text-muted-foreground">
          <T>Inspecting instance…</T>
        </p>
      ) : null}

      {summaryLoaded ? (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <Badge variant="secondary">
                <T>
                  <Var>{agents.length}</Var> bots
                </T>
              </Badge>
              <Badge variant="secondary">
                <T>
                  <Var>{channelCount}</Var> channels
                </T>
              </Badge>
              <Badge variant="secondary">
                <T>
                  <Var>{workflowCount}</Var> workflows
                </T>
              </Badge>
              <Badge variant="outline">
                {allFileBytes > 0 && estimatedExportBytes !== allFileBytes ? (
                  <T>
                    Est. size: <Var>{formatBytes(estimatedExportBytes)}</Var> of{" "}
                    <Var>{formatBytes(allFileBytes)}</Var>
                  </T>
                ) : (
                  <T>
                    Est. size: <Var>{formatBytes(estimatedExportBytes)}</Var>
                  </T>
                )}
              </Badge>
            </div>
            <Button
              size="xs"
              disabled={
                busy ||
                !canTransfer ||
                (selectedAgentIds.length === 0 && !includeWorkflows && !includeServerPreferences)
              }
              onClick={() => void exportInstance()}
            >
              <DownloadIcon className="size-3.5" />
              <T>Export instance ZIP</T>
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">
              <T>Scope preset:</T>
            </span>
            <Button
              size="xs"
              variant={isTemplatesPreset ? "secondary" : "outline"}
              disabled={busy}
              onClick={applyTemplatesPreset}
            >
              <T>Templates only</T>
            </Button>
            <Button
              size="xs"
              variant={isEverythingPreset ? "secondary" : "outline"}
              disabled={busy}
              onClick={applyEverythingPreset}
            >
              <T>Everything</T>
            </Button>
            {!isTemplatesPreset && !isEverythingPreset ? (
              <Badge size="sm" variant="outline">
                <T>Custom</T>
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeFiles}
                onCheckedChange={(v) => setIncludeFiles(Boolean(v))}
              />
              <T>Workspace files</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeChannels}
                onCheckedChange={(v) => setIncludeChannels(Boolean(v))}
              />
              <T>Channels</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeChannels && includeChannelMessages}
                disabled={!includeChannels}
                onCheckedChange={(v) => setIncludeChannelMessages(Boolean(v))}
              />
              <T>Include channel messages</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeHistory}
                onCheckedChange={(v) => setIncludeHistory(Boolean(v))}
              />
              <T>Include conversation history</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeWorkflows}
                onCheckedChange={(v) => setIncludeWorkflows(Boolean(v))}
              />
              <T>Workflows</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeSettings}
                onCheckedChange={(v) => setIncludeSettings(Boolean(v))}
              />
              <T>Sidebar layout</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeServerPreferences}
                onCheckedChange={(v) => setIncludeServerPreferences(Boolean(v))}
              />
              <T>Include server preferences</T>
            </label>
          </div>

          {agents.length > 0 ? (
            <div className="space-y-1">
              {agents.map((agent) => (
                <label
                  key={agent.id}
                  className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                >
                  <span className="flex items-center gap-2">
                    <Checkbox
                      checked={selectedAgentIds.includes(agent.id)}
                      onCheckedChange={() =>
                        setSelectedAgentIds((prev) => toggleId(prev, agent.id))
                      }
                    />
                    <span className="font-medium">{agent.name}</span>
                  </span>
                  <span className="text-muted-foreground">
                    <T>
                      <Var>{agent.memoryCount}</Var> memories · <Var>{agent.routineCount}</Var>{" "}
                      routines · <Var>{agent.fileCount}</Var> files (
                      <Var>{formatBytes(agent.fileBytes)}</Var>)
                    </T>
                  </span>
                </label>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {preview ? (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-accent/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold">
                <T>Instance archive ready to import</T>
              </div>
              <div className="text-xs text-muted-foreground">
                {preview.appVersion}
                {preview.exportedAt ? ` · ${preview.exportedAt}` : ""}
                {previewSelectedBytes > 0 ? ` · ${formatBytes(previewSelectedBytes)}` : ""}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  await runTransfer({
                    environmentId,
                    input: { _tag: "discard", token: preview.token },
                  });
                  setPreview(null);
                }}
              >
                <T>Discard</T>
              </Button>
              <Button size="xs" disabled={busy || !canTransfer} onClick={() => void applyImport()}>
                <T>Restore selected</T>
              </Button>
            </div>
          </div>

          {previewChannelMessages > 0 || previewHistoryThreads > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {previewChannelMessages > 0 ? (
                <Badge variant="secondary">
                  <T>
                    <Var>{previewChannelMessages}</Var> channel messages
                  </T>
                </Badge>
              ) : null}
              {previewHistoryThreads > 0 ? (
                <Badge variant="secondary">
                  <T>
                    <Var>{previewHistoryThreads}</Var> history threads
                  </T>
                </Badge>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1">
            {preview.agents.map((agent) => (
              <label
                key={agent.key}
                className="flex items-center justify-between rounded border border-border/60 bg-background px-2.5 py-1.5 text-xs"
              >
                <span className="flex items-center gap-2">
                  <Checkbox
                    checked={importAgentKeys.includes(agent.key)}
                    onCheckedChange={() => setImportAgentKeys((prev) => toggleId(prev, agent.key))}
                  />
                  <span className="font-medium">{agent.name}</span>
                  {agent.nameExists ? (
                    <Badge variant="outline">
                      <T>Creates new copy</T>
                    </Badge>
                  ) : null}
                </span>
                <span className="text-muted-foreground">
                  <T>
                    <Var>{agent.memoryCount}</Var> memories · <Var>{agent.routineCount}</Var>{" "}
                    routines · <Var>{agent.fileCount}</Var> files (
                    <Var>{formatBytes(agent.fileBytes)}</Var>)
                  </T>
                </span>
              </label>
            ))}
            {preview.channels.map((ch) => (
              <label
                key={ch.key}
                className="flex items-center justify-between rounded border border-border/60 bg-background px-2.5 py-1.5 text-xs"
              >
                <span className="flex items-center gap-2">
                  <Checkbox
                    checked={importChannelKeys.includes(ch.key)}
                    onCheckedChange={() => setImportChannelKeys((prev) => toggleId(prev, ch.key))}
                  />
                  <span>#{ch.name}</span>
                </span>
                <span className="text-muted-foreground">
                  <T>
                    <Var>{ch.memberKeys.length}</Var> members
                  </T>
                  {(ch.messageCount ?? 0) > 0 ? (
                    <>
                      {" · "}
                      <T>
                        <Var>{ch.messageCount ?? 0}</Var> messages
                      </T>
                    </>
                  ) : null}
                </span>
              </label>
            ))}
          </div>

          <div className="flex flex-wrap gap-3 text-xs">
            {previewChannelMessages > 0 ? (
              <label className="flex items-center gap-1.5">
                <Checkbox
                  checked={importChannelMessages}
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
                  onCheckedChange={(v) => setImportSettings(Boolean(v))}
                />
                <T>Import sidebar settings</T>
              </label>
            ) : null}
            {preview.hasServerPreferences ? (
              <label className="flex items-center gap-1.5">
                <Checkbox
                  checked={importServerPreferences}
                  onCheckedChange={(v) => setImportServerPreferences(Boolean(v))}
                />
                <T>Include server preferences</T>
              </label>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="space-y-2.5 rounded-lg border border-border p-3">
        <div>
          <div className="text-xs font-semibold">
            <T>Copy to Another Server</T>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Send the selected bots, channels, messages, history, and preferences directly to
              another server over HTTPS (or localhost).
            </T>
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            size="compact"
            type="url"
            value={remoteUrl}
            onChange={(event) => setRemoteUrl(event.target.value)}
            placeholder={gt`Target server URL (https://...)`}
            disabled={busy || !canTransfer}
          />
          <Input
            size="compact"
            type="password"
            value={remoteToken}
            onChange={(event) => setRemoteToken(event.target.value)}
            placeholder={gt`Auth token (optional)`}
            disabled={busy || !canTransfer}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeChannelMessages}
                disabled={!includeChannels}
                onCheckedChange={(v) => setIncludeChannelMessages(Boolean(v))}
              />
              <T>Channel messages</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeHistory}
                onCheckedChange={(v) => setIncludeHistory(Boolean(v))}
              />
              <T>History</T>
            </label>
            <label className="flex items-center gap-1.5">
              <Checkbox
                checked={includeServerPreferences}
                onCheckedChange={(v) => setIncludeServerPreferences(Boolean(v))}
              />
              <T>Server preferences</T>
            </label>
          </div>
          <Button
            size="xs"
            disabled={busy || !canTransfer || !remoteUrl.trim()}
            onClick={() => void copyToRemoteServer()}
          >
            <SendIcon className="size-3.5" />
            <T>Copy to server</T>
          </Button>
        </div>
        {remoteResult ? (
          <div className="space-y-1 rounded border border-border/60 bg-accent/20 px-2.5 py-2 text-xs">
            <div className="font-medium">
              <T>
                Copied to <Var>{remoteResult.targetUrl}</Var>:{" "}
                <Var>{remoteResult.importedAgents}</Var> bots ·{" "}
                <Var>{remoteResult.importedChannels}</Var> channels ·{" "}
                <Var>{remoteResult.importedChannelMessages}</Var> messages ·{" "}
                <Var>{remoteResult.importedHistoryThreads}</Var> history threads
              </T>
            </div>
            {remoteResult.warnings.length > 0 ? (
              <div className="text-muted-foreground">{remoteResult.warnings.join(" · ")}</div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
