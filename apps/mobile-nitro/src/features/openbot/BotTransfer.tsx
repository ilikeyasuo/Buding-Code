import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
} from "@t3tools/contracts/openbotTransfer";
import { T3UIKit } from "app-t3uikit";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { shareFile } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface TransferPreviewState {
  readonly token: string;
  readonly appVersion: string;
  readonly exportedAt: string | null;
  readonly agents: readonly OpenBotTransferPreviewAgent[];
  readonly channels: readonly OpenBotTransferPreviewChannel[];
  readonly workflowCount: number;
  readonly hasSettings: boolean;
  readonly channelMessageCount: number;
  readonly historyThreadCount: number;
  readonly hasServerPreferences: boolean;
  readonly warnings: readonly string[];
}

export function BotTransfer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<{
    readonly agents: readonly OpenBotTransferAgentSummary[];
    readonly channels: number;
    readonly workflows: number;
  } | null>(null);
  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeChannels, setIncludeChannels] = useState(true);
  const [includeChannelMessages, setIncludeChannelMessages] = useState(true);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [includeWorkflows, setIncludeWorkflows] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeServerPreferences, setIncludeServerPreferences] = useState(true);

  const [targetUrl, setTargetUrl] = useState("");
  const [authToken, setAuthToken] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [importPreview, setImportPreview] = useState<TransferPreviewState | null>(null);
  const [importAgentKeys, setImportAgentKeys] = useState<readonly string[]>([]);
  const [importChannelKeys, setImportChannelKeys] = useState<readonly string[]>([]);

  const agents = summary?.agents ?? [];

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

  const estimatedBytes = includeFiles
    ? agents
        .filter((agent) => selectedAgentIds.includes(agent.id))
        .reduce((total, agent) => total + agent.fileBytes, 0)
    : 0;

  const toggleAgent = (id: string) => {
    setSelectedAgentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const exportZipArchive = async () => {
    setBusy(true);
    setStatusMessage(null);
    const exported = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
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
      if (exported._tag !== "Success") {
        reportOpenBotFailure(m(msg("Export ZIP archive")), exported, m);
      }
      return;
    }
    const { token, fileName, size } = exported.value;
    const chunks: Uint8Array[] = [];
    let offset = 0;
    while (offset < size || (size === 0 && chunks.length === 0)) {
      const part = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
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
        if (part._tag !== "Success") {
          reportOpenBotFailure(m(msg("Export ZIP archive")), part, m);
        }
        return;
      }
      chunks.push(part.value.bytes);
      offset += part.value.bytes.byteLength;
      if (part.value.done || part.value.bytes.byteLength === 0) break;
    }
    const merged = concatUint8Arrays(chunks);
    const safeName = fileName.replaceAll(/[^a-zA-Z0-9._-]/g, "_") || "openbot-transfer.zip";
    await shareFile(merged, safeName);
    setBusy(false);
    setStatusMessage(
      `${m(msg("Exported archive"))}: ${safeName} (${formatBytes(merged.byteLength)})`,
    );
  };

  const pickAndPreviewImport = async () => {
    setBusy(true);
    setStatusMessage(null);
    const pickedResult = await new T3UIKit().pickDocuments({
      selectionLimit: 1,
      includeVideos: false,
      maxImageBytes: 0,
      maxImageEdge: 0,
      imageMimeTypes: [],
      maxVideoBytes: 0,
      shutterLabel: "",
      recordingLabel: "",
      startVideoLabel: "",
      stopVideoLabel: "",
    });
    const picked = pickedResult.attachments[0];
    if (!picked) {
      setBusy(false);
      return;
    }
    const platform = t3Platform();
    const cleanup = async () => {
      await platform.removeCacheFiles(picked.path);
      if (picked.thumbnailPath) await platform.removeCacheFiles(picked.thumbnailPath);
    };
    const size = picked.sizeBytes;
    if (size <= 0) {
      await cleanup();
      setBusy(false);
      setStatusMessage(m(msg("Selected file is empty.")));
      return;
    }
    const opened = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
      environmentId,
      input: { _tag: "uploadOpen", size },
    });
    if (opened._tag !== "Success" || opened.value._tag !== "opened") {
      await cleanup();
      setBusy(false);
      if (opened._tag !== "Success") reportOpenBotFailure(m(msg("Import archive")), opened, m);
      return;
    }
    const uploadId = opened.value.uploadId;
    let offset = 0;
    let uploadFailed = false;
    while (offset < size) {
      const length = Math.min(OPENBOT_TRANSFER_PART_BYTES, size - offset);
      const bytes = new Uint8Array(await platform.readCacheFilePart(picked.path, offset, length));
      const partRes = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
        environmentId,
        input: { _tag: "uploadPart", uploadId, offset, bytes },
      });
      if (partRes._tag !== "Success") {
        uploadFailed = true;
        reportOpenBotFailure(m(msg("Import archive")), partRes, m);
        break;
      }
      offset += bytes.byteLength;
    }
    await cleanup();
    if (uploadFailed) {
      setBusy(false);
      return;
    }
    const previewRes = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
      environmentId,
      input: { _tag: "preview", uploadId },
    });
    setBusy(false);
    if (previewRes._tag !== "Success" || previewRes.value._tag !== "preview") {
      if (previewRes._tag !== "Success") {
        reportOpenBotFailure(m(msg("Import archive")), previewRes, m);
      }
      return;
    }
    const preview = previewRes.value;
    setImportPreview({
      token: preview.token,
      appVersion: preview.appVersion,
      exportedAt: preview.exportedAt,
      agents: preview.agents,
      channels: preview.channels,
      workflowCount: preview.workflowCount,
      hasSettings: preview.hasSettings,
      channelMessageCount: preview.channelMessageCount ?? 0,
      historyThreadCount: preview.historyThreadCount ?? 0,
      hasServerPreferences: preview.hasServerPreferences ?? false,
      warnings: preview.warnings,
    });
    setImportAgentKeys(preview.agents.map((a) => a.key));
    setImportChannelKeys(preview.channels.map((c) => c.key));
  };

  const applyImportPreview = async () => {
    if (!importPreview) return;
    setBusy(true);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
      environmentId,
      input: {
        _tag: "apply",
        token: importPreview.token,
        agentKeys: [...importAgentKeys],
        channelKeys: [...importChannelKeys],
        includeChannelMessages: includeChannels && includeChannelMessages,
        includeHistory,
        includeWorkflows,
        includeSettings,
        includeServerPreferences,
        timezone,
      },
    });
    setBusy(false);
    if (res._tag !== "Success" || res.value._tag !== "applied") {
      if (res._tag !== "Success") reportOpenBotFailure(m(msg("Import archive")), res, m);
      return;
    }
    const applied = res.value;
    const summaryText = `${applied.importedAgents.length} ${m(msg("bots"))} · ${applied.importedChannels.length} ${m(msg("channels"))} · ${applied.importedChannelMessages ?? 0} ${m(msg("messages"))} · ${applied.importedHistoryThreads ?? 0} ${m(msg("history"))}`;
    setStatusMessage(
      applied.warnings.length > 0 ? `${summaryText} (${applied.warnings.join("; ")})` : summaryText,
    );
    setImportPreview(null);
  };

  const discardImportPreview = async () => {
    if (!importPreview) return;
    setBusy(true);
    await runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
      environmentId,
      input: { _tag: "discard", token: importPreview.token },
    });
    setBusy(false);
    setImportPreview(null);
  };

  const copyToServer = () => {
    const trimmedUrl = targetUrl.trim();
    if (!trimmedUrl) return;
    setBusy(true);
    setStatusMessage(null);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const trimmedToken = authToken.trim();
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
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
    }).then((res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "copiedToRemote") {
        const {
          importedAgents,
          importedChannels,
          importedChannelMessages,
          importedHistoryThreads,
          warnings,
        } = res.value;
        const base = `${importedAgents.length} ${m(msg("bots"))} · ${importedChannels.length} ${m(msg("channels"))} · ${importedChannelMessages ?? 0} ${m(msg("messages"))} · ${importedHistoryThreads ?? 0} ${m(msg("history"))}`;
        setStatusMessage(warnings.length > 0 ? `${base} (${warnings.join("; ")})` : base);
      } else if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Copy to Another Server")), res, m);
      }
    });
  };

  const renderToggle = (
    label: string,
    value: boolean,
    onToggle: () => void,
    disabled?: boolean,
  ) => (
    <View layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text color={theme.foreground} fontSize={13}>
        {label}
      </Text>
      <Button
        compact
        tone={value ? "primary" : "secondary"}
        label={value ? m(msg("On")) : m(msg("Off"))}
        disabled={busy || disabled}
        onPress={onToggle}
      />
    </View>
  );

  return (
    <GroupedSection title={m(msg("Instance Transfer"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Text color={theme.secondary} fontSize={12}>
          {m(
            msg(
              "Inspect exportable bots, channels, and workflows, export or import ZIP archives, or copy this instance directly to another server.",
            ),
          )}
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
            tone="secondary"
            disabled={busy || !canTransfer}
            label={m(msg("Inspect instance"))}
            onPress={() => {
              setBusy(true);
              void runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
                environmentId,
                input: { _tag: "summary" },
              }).then((res) => {
                setBusy(false);
                if (res._tag === "Success" && res.value._tag === "summary") {
                  setSummary({
                    agents: res.value.agents,
                    channels: res.value.channelCount,
                    workflows: res.value.workflowCount,
                  });
                  setSelectedAgentIds(res.value.agents.map((agent) => agent.id));
                } else if (res._tag !== "Success") {
                  reportOpenBotFailure(m(msg("Instance Transfer")), res, m);
                }
              });
            }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !canTransfer}
            label={m(msg("Export ZIP"))}
            onPress={() => void exportZipArchive()}
          />
          <Button
            compact
            tone="secondary"
            disabled={busy || !canTransfer}
            label={m(msg("Import archive"))}
            onPress={() => void pickAndPreviewImport()}
          />
        </View>

        {importPreview ? (
          <View layout={{ gap: 8, paddingVertical: 6 }}>
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Archive preview"))}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {`${importPreview.agents.length} ${m(msg("bots"))} · ${importPreview.channels.length} ${m(msg("channels"))} · ${importPreview.workflowCount} ${m(msg("workflows"))}`}
            </Text>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <Button
                compact
                tone="primary"
                disabled={busy || !canTransfer}
                label={m(msg("Apply import"))}
                onPress={() => void applyImportPreview()}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !canTransfer}
                label={m(msg("Discard"))}
                onPress={() => void discardImportPreview()}
              />
            </View>
          </View>
        ) : null}

        {summary ? (
          <View layout={{ gap: 8 }}>
            <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text color={theme.foreground} fontSize={12}>
                {`${summary.agents.length} ${m(msg("bots"))} · ${summary.channels} ${m(msg("channels"))} · ${summary.workflows} ${m(msg("workflows"))}`}
              </Text>
              <Text color={theme.secondary} fontSize={12}>
                {`${m(msg("Est. size"))}: ${formatBytes(estimatedBytes)}`}
              </Text>
            </View>
            {agents.length > 0 ? (
              <View layout={{ gap: 6 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                    {`${m(msg("Selected bots"))} (${selectedAgentIds.length}/${agents.length})`}
                  </Text>
                  <View layout={{ flexDirection: "row", gap: 6 }}>
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("All"))}
                      onPress={() => setSelectedAgentIds(agents.map((agent) => agent.id))}
                    />
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("None"))}
                      onPress={() => setSelectedAgentIds([])}
                    />
                  </View>
                </View>
                {agents.map((agent) => {
                  const checked = selectedAgentIds.includes(agent.id);
                  return (
                    <Pressable
                      key={agent.id}
                      onPress={() => toggleAgent(agent.id)}
                      layout={{ paddingVertical: 6, paddingHorizontal: 8 }}
                    >
                      <View layout={{ gap: 2 }}>
                        <Text color={theme.foreground} fontSize={13} numberOfLines={1}>
                          {`${checked ? "☑ " : "☐ "}${agent.name}`}
                        </Text>
                        <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                          {`${agent.routineCount} ${m(msg("routines"))} · ${agent.memoryCount} ${m(msg("memories"))} · ${formatBytes(agent.fileBytes)}`}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : null}

        <View layout={{ gap: 8 }}>
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Copy to Another Server"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text color={theme.secondary} fontSize={12}>
              {`${m(msg("Preset"))}:`}
            </Text>
            <Button
              compact
              tone={isTemplatesPreset ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Templates only"))}
              onPress={applyTemplatesPreset}
            />
            <Button
              compact
              tone={isEverythingPreset ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Everything"))}
              onPress={applyEverythingPreset}
            />
          </View>
          <TextInput
            defaultValue={targetUrl}
            placeholder={m(msg("Target server URL (https://...)"))}
            onTextChanged={(event) => setTargetUrl(event.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={authToken}
            placeholder={m(msg("Auth token (optional)"))}
            onTextChanged={(event) => setAuthToken(event.text)}
            layout={{ minHeight: 34 }}
          />
          {renderToggle(m(msg("Workspace files")), includeFiles, () =>
            setIncludeFiles((prev) => !prev),
          )}
          {renderToggle(m(msg("Channels")), includeChannels, () =>
            setIncludeChannels((prev) => !prev),
          )}
          {renderToggle(
            m(msg("Include channel messages")),
            includeChannels && includeChannelMessages,
            () => setIncludeChannelMessages((prev) => !prev),
            !includeChannels,
          )}
          {renderToggle(m(msg("Include conversation history")), includeHistory, () =>
            setIncludeHistory((prev) => !prev),
          )}
          {renderToggle(m(msg("Workflows")), includeWorkflows, () =>
            setIncludeWorkflows((prev) => !prev),
          )}
          {renderToggle(m(msg("Settings")), includeSettings, () =>
            setIncludeSettings((prev) => !prev),
          )}
          {renderToggle(m(msg("Server preferences")), includeServerPreferences, () =>
            setIncludeServerPreferences((prev) => !prev),
          )}
          <Button
            compact
            tone="primary"
            disabled={busy || !canTransfer || targetUrl.trim().length === 0}
            label={m(msg("Copy to Server"))}
            onPress={copyToServer}
          />
          {statusMessage ? (
            <Text color={theme.secondary} fontSize={12}>
              {statusMessage}
            </Text>
          ) : null}
        </View>
      </View>
    </GroupedSection>
  );
}
