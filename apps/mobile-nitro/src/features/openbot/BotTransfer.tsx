import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export function BotTransfer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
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
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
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
                  bots: res.value.agents.length,
                  channels: res.value.channelCount,
                  workflows: res.value.workflowCount,
                });
              } else if (res._tag !== "Success") {
                reportOpenBotFailure(m(msg("Instance Transfer")), res, m);
              }
            });
          }}
        />
        {summary ? (
          <Text color={theme.foreground} fontSize={13}>
            {`${summary.bots} · ${summary.channels} · ${summary.workflows}`}
          </Text>
        ) : null}

        <View layout={{ gap: 8 }}>
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Copy to Another Server"))}
          </Text>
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
          {renderToggle(m(msg("Sidebar layout")), includeSettings, () =>
            setIncludeSettings((prev) => !prev),
          )}
          {renderToggle(m(msg("Include server preferences")), includeServerPreferences, () =>
            setIncludeServerPreferences((prev) => !prev),
          )}
          <Button
            compact
            tone="primary"
            disabled={busy || !canTransfer || !targetUrl.trim()}
            label={m(msg("Copy to server"))}
            onPress={copyToServer}
          />
          {copyStatus ? (
            <Text color={theme.foreground} fontSize={13}>
              {copyStatus}
            </Text>
          ) : null}
        </View>
      </View>
    </GroupedSection>
  );
}
