import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
} from "@t3tools/contracts/openbotTransfer";
import * as DocumentPicker from "expo-document-picker";
import { File, FileMode, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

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
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer, { reportFailure: false });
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
      if (exported._tag !== "Success") {
        reportOpenBotFailure(m(msg("Export ZIP archive")), exported);
      }
      return;
    }
    const { token, fileName, size } = exported.value;
    const chunks: Uint8Array[] = [];
    let offset = 0;
    while (offset < size || (size === 0 && chunks.length === 0)) {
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
        if (part._tag !== "Success") {
          reportOpenBotFailure(m(msg("Export ZIP archive")), part);
        }
        return;
      }
      chunks.push(part.value.bytes);
      offset += part.value.bytes.byteLength;
      if (part.value.done || part.value.bytes.byteLength === 0) break;
    }
    const merged = concatUint8Arrays(chunks);
    const safeName = fileName.replaceAll(/[^a-zA-Z0-9._-]/g, "_") || "openbot-transfer.zip";
    const file = new File(Paths.cache, safeName);
    if (file.exists) file.delete();
    file.create();
    file.write(merged);
    setBusy(false);
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(file.uri, {
        mimeType: "application/zip",
        dialogTitle: safeName,
      });
    }
    setStatusMessage(
      `${m(msg("Exported archive"))}: ${safeName} (${formatBytes(merged.byteLength)})`,
    );
  };

  const pickAndPreviewImport = async () => {
    setBusy(true);
    setStatusMessage(null);
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/zip", "application/x-zip-compressed", "application/json"],
      multiple: false,
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets[0]) {
      setBusy(false);
      return;
    }
    const file = new File(picked.assets[0].uri);
    const size = file.size;
    if (size <= 0) {
      file.delete();
      setBusy(false);
      setStatusMessage(m(msg("Selected file is empty.")));
      return;
    }
    const opened = await runTransfer({
      environmentId,
      input: { _tag: "uploadOpen", size },
    });
    if (opened._tag !== "Success" || opened.value._tag !== "opened") {
      file.delete();
      setBusy(false);
      if (opened._tag !== "Success") reportOpenBotFailure(m(msg("Import archive")), opened);
      return;
    }
    const uploadId = opened.value.uploadId;
    const handle = file.open(FileMode.ReadOnly);
    let offset = 0;
    let uploadFailed = false;
    while (offset < size) {
      const length = Math.min(OPENBOT_TRANSFER_PART_BYTES, size - offset);
      const bytes = await handle.readBytes(length);
      const partRes = await runTransfer({
        environmentId,
        input: { _tag: "uploadPart", uploadId, offset, bytes },
      });
      if (partRes._tag !== "Success") {
        uploadFailed = true;
        reportOpenBotFailure(m(msg("Import archive")), partRes);
        break;
      }
      offset += bytes.byteLength;
    }
    handle.close();
    file.delete();
    if (uploadFailed) {
      setBusy(false);
      return;
    }
    const previewRes = await runTransfer({
      environmentId,
      input: { _tag: "preview", uploadId },
    });
    setBusy(false);
    if (previewRes._tag !== "Success" || previewRes.value._tag !== "preview") {
      if (previewRes._tag !== "Success") reportOpenBotFailure(m(msg("Import archive")), previewRes);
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
    const res = await runTransfer({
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
      if (res._tag !== "Success") reportOpenBotFailure(m(msg("Import archive")), res);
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
    await runTransfer({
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
    void runTransfer({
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
        reportOpenBotFailure(m(msg("Copy to Another Server")), res);
      }
    });
  };

  return (
    <SettingsSection title={m(msg("Instance Transfer"))}>
      <View className="gap-3 px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          {m(
            msg(
              "Inspect exportable bots, channels, and workflows, export or import ZIP archives, or copy this instance directly to another server.",
            ),
          )}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="secondary"
            disabled={busy || !canTransfer}
            label={m(msg("Inspect instance"))}
            onPress={() => {
              setBusy(true);
              void runTransfer({ environmentId, input: { _tag: "summary" } }).then((res) => {
                setBusy(false);
                if (res._tag === "Success" && res.value._tag === "summary") {
                  setSummary({
                    agents: res.value.agents,
                    channels: res.value.channelCount,
                    workflows: res.value.workflowCount,
                  });
                  setSelectedAgentIds(res.value.agents.map((agent) => agent.id));
                } else if (res._tag !== "Success") {
                  reportOpenBotFailure(m(msg("Instance Transfer")), res);
                }
              });
            }}
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canTransfer}
            label={m(msg("Export ZIP"))}
            onPress={() => void exportZipArchive()}
          />
          <Button
            size="compact"
            tone="secondary"
            disabled={busy || !canTransfer}
            label={m(msg("Import archive"))}
            onPress={() => void pickAndPreviewImport()}
          />
        </View>

        {importPreview ? (
          <View className="gap-2 rounded-lg border border-border p-3">
            <Text className="text-xs font-semibold text-foreground">
              {m(msg("Archive preview"))}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {`${importPreview.agents.length} ${m(msg("bots"))} · ${importPreview.channels.length} ${m(msg("channels"))} · ${importPreview.workflowCount} ${m(msg("workflows"))}`}
            </Text>
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="primary"
                disabled={busy || !canTransfer}
                label={m(msg("Apply import"))}
                onPress={() => void applyImportPreview()}
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={busy || !canTransfer}
                label={m(msg("Discard"))}
                onPress={() => void discardImportPreview()}
              />
            </View>
          </View>
        ) : null}

        {summary ? (
          <View className="gap-2 rounded-lg border border-border/60 p-3">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-xs font-medium text-foreground">
                {`${summary.agents.length} ${m(msg("bots"))} · ${summary.channels} ${m(msg("channels"))} · ${summary.workflows} ${m(msg("workflows"))}`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {`${m(msg("Est. size"))}: ${formatBytes(estimatedBytes)}`}
              </Text>
            </View>
            {agents.length > 0 ? (
              <View className="gap-1.5">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-xs font-semibold text-foreground">
                    {`${m(msg("Selected bots"))} (${selectedAgentIds.length}/${agents.length})`}
                  </Text>
                  <View className="flex-row gap-1.5">
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("All"))}
                      onPress={() => setSelectedAgentIds(agents.map((agent) => agent.id))}
                    />
                    <Button
                      size="compact"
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
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked }}
                      onPress={() => toggleAgent(agent.id)}
                      className="flex-row items-center justify-between gap-2 rounded-md border border-border/50 px-2.5 py-2"
                    >
                      <View className="min-w-0 flex-1">
                        <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                          {`${checked ? "☑ " : "☐ "}${agent.name}`}
                        </Text>
                        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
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

        <View className="gap-2 rounded-lg border border-border/60 p-3">
          <Text className="text-xs font-semibold text-foreground">
            {m(msg("Copy to Another Server"))}
          </Text>
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-xs text-foreground-muted">{m(msg("Preset"))}:</Text>
            <Button
              size="compact"
              tone={isTemplatesPreset ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Templates only"))}
              onPress={applyTemplatesPreset}
            />
            <Button
              size="compact"
              tone={isEverythingPreset ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Everything"))}
              onPress={applyEverythingPreset}
            />
          </View>
          <TextInput
            value={targetUrl}
            onChangeText={setTargetUrl}
            placeholder={m(msg("Target server URL (https://...)"))}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy && canTransfer}
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          />
          <TextInput
            value={authToken}
            onChangeText={setAuthToken}
            placeholder={m(msg("Auth token (optional)"))}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            editable={!busy && canTransfer}
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          />

          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Workspace files"))}</Text>
            <Switch value={includeFiles} onValueChange={setIncludeFiles} disabled={busy} />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Channels"))}</Text>
            <Switch value={includeChannels} onValueChange={setIncludeChannels} disabled={busy} />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Include channel messages"))}</Text>
            <Switch
              value={includeChannels && includeChannelMessages}
              onValueChange={setIncludeChannelMessages}
              disabled={busy || !includeChannels}
            />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">
              {m(msg("Include conversation history"))}
            </Text>
            <Switch value={includeHistory} onValueChange={setIncludeHistory} disabled={busy} />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Workflows"))}</Text>
            <Switch value={includeWorkflows} onValueChange={setIncludeWorkflows} disabled={busy} />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Settings"))}</Text>
            <Switch value={includeSettings} onValueChange={setIncludeSettings} disabled={busy} />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Server preferences"))}</Text>
            <Switch
              value={includeServerPreferences}
              onValueChange={setIncludeServerPreferences}
              disabled={busy}
            />
          </View>
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canTransfer || targetUrl.trim().length === 0}
            label={m(msg("Copy to Server"))}
            onPress={copyToServer}
          />
          {statusMessage ? (
            <Text className="text-xs text-foreground-muted">{statusMessage}</Text>
          ) : null}
        </View>
      </View>
    </SettingsSection>
  );
}
