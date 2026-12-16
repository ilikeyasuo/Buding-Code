import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { DownloadIcon, RefreshCwIcon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";

interface PreviewState {
  readonly token: string;
  readonly appVersion: string;
  readonly exportedAt: string | null;
  readonly agents: readonly OpenBotTransferPreviewAgent[];
  readonly channels: readonly OpenBotTransferPreviewChannel[];
  readonly workflowCount: number;
  readonly hasSettings: boolean;
  readonly warnings: readonly string[];
}

export function BotTransferPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState(false);
  const [summaryLoaded, setSummaryLoaded] = useState(false);
  const [agents, setAgents] = useState<readonly OpenBotTransferAgentSummary[]>([]);
  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [channelCount, setChannelCount] = useState(0);
  const [workflowCount, setWorkflowCount] = useState(0);
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeChannels, setIncludeChannels] = useState(true);
  const [includeWorkflows, setIncludeWorkflows] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);

  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [importAgentKeys, setImportAgentKeys] = useState<readonly string[]>([]);
  const [importChannelKeys, setImportChannelKeys] = useState<readonly string[]>([]);
  const [importWorkflows, setImportWorkflows] = useState(true);
  const [importSettings, setImportSettings] = useState(true);

  const loadSummary = async () => {
    setBusy(true);
    const res = await runTransfer({ environmentId, input: { _tag: "summary" } });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "summary") {
      setSummaryLoaded(true);
      setAgents(res.value.agents);
      setSelectedAgentIds(res.value.agents.map((a) => a.id));
      setChannelCount(res.value.channelCount);
      setWorkflowCount(res.value.workflowCount);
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
        includeWorkflows,
        includeSettings,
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
      setImportWorkflows(prev.value.workflowCount > 0);
      setImportSettings(prev.value.hasSettings);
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
        includeWorkflows: importWorkflows,
        includeSettings: importSettings,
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

  const toggleId = (list: readonly string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          <T>
            Export or restore a complete OpenBot instance archive (bots, files, memories, routines,
            channels, and workflows). Secrets in Vault and connectors are never exported.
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
            <T>Inspect instance</T>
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
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleFileSelected(file);
            }}
          />
        </div>
      </div>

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
            </div>
            <Button
              size="xs"
              disabled={
                busy || !canTransfer || (selectedAgentIds.length === 0 && !includeWorkflows)
              }
              onClick={() => void exportInstance()}
            >
              <DownloadIcon className="size-3.5" />
              <T>Export instance ZIP</T>
            </Button>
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
                      routines · <Var>{agent.fileCount}</Var> files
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
                    routines · <Var>{agent.fileCount}</Var> files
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
                </span>
              </label>
            ))}
          </div>

          <div className="flex flex-wrap gap-3 text-xs">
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
          </div>
        </div>
      ) : null}
    </div>
  );
}
