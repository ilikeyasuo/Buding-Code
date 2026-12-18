import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotTransferAgentSummary } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
        const base = `${importedAgents.length} bots · ${importedChannels.length} channels · ${importedChannelMessages ?? 0} messages · ${importedHistoryThreads ?? 0} history`;
        setCopyStatus(warnings.length > 0 ? `${base} (${warnings.join("; ")})` : base);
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
              "Inspect exportable bots, channels, and workflows, or copy this instance directly to another server.",
            ),
          )}
        </Text>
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
        {summary ? (
          <View
            layout={{ gap: 8, padding: 10 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={12} fontWeight="medium">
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
                    <Pressable key={agent.id} onPress={() => toggleAgent(agent.id)}>
                      <View layout={{ gap: 2, paddingTop: 4, paddingBottom: 4 }}>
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
          {copyStatus ? (
            <Text color={theme.secondary} fontSize={12}>
              {copyStatus}
            </Text>
          ) : null}
        </View>
      </View>
    </GroupedSection>
  );
}
