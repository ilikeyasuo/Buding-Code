import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotTransferAgentSummary } from "@t3tools/contracts";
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
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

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

  const copyToServer = () => {
    const trimmedUrl = targetUrl.trim();
    if (!trimmedUrl) return;
    setBusy(true);
    setCopyStatus(null);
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
        const base = `${importedAgents.length} bots · ${importedChannels.length} channels · ${importedChannelMessages ?? 0} messages · ${importedHistoryThreads ?? 0} history`;
        setCopyStatus(warnings.length > 0 ? `${base} (${warnings.join("; ")})` : base);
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
              "Inspect exportable bots, channels, and workflows, or copy this instance directly to another server.",
            ),
          )}
        </Text>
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
          {copyStatus ? <Text className="text-xs text-foreground-muted">{copyStatus}</Text> : null}
        </View>
      </View>
    </SettingsSection>
  );
}
