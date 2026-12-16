import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotTransfer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<{
    bots: number;
    channels: number;
    workflows: number;
  } | null>(null);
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
        agentIds: [],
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
                  bots: res.value.agents.length,
                  channels: res.value.channelCount,
                  workflows: res.value.workflowCount,
                });
              } else if (res._tag !== "Success") {
                reportOpenBotFailure(m(msg("Instance Transfer")), res);
              }
            });
          }}
        />
        {summary ? (
          <Text className="text-xs text-foreground">
            {`${summary.bots} · ${summary.channels} · ${summary.workflows}`}
          </Text>
        ) : null}

        <View className="gap-2 rounded-lg border border-border/60 p-3">
          <Text className="text-xs font-semibold text-foreground">
            {m(msg("Copy to Another Server"))}
          </Text>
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
            <Text className="text-xs text-foreground">{m(msg("Sidebar layout"))}</Text>
            <Switch value={includeSettings} onValueChange={setIncludeSettings} disabled={busy} />
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Include server preferences"))}</Text>
            <Switch
              value={includeServerPreferences}
              onValueChange={setIncludeServerPreferences}
              disabled={busy}
            />
          </View>

          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canTransfer || !targetUrl.trim()}
            label={m(msg("Copy to server"))}
            onPress={copyToServer}
          />
          {copyStatus ? <Text className="text-xs text-foreground-muted">{copyStatus}</Text> : null}
        </View>
      </View>
    </SettingsSection>
  );
}
