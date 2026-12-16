import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotIntegrations({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Connectors & External Channels"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <IntegrationsContent environmentId={environmentId} /> : null}
      </View>
    </SettingsSection>
  );
}

function IntegrationsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const github = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const messaging = useAtomValue(serverEnvironment.openbotMessaging({ environmentId, input: {} }));
  const canGitHub = useAtomValue(
    serverEnvironment.openbotGitHubAction.permissionAtom(environmentId),
  );
  const canMessaging = useAtomValue(
    serverEnvironment.openbotMessagingAction.permissionAtom(environmentId),
  );
  const runGitHub = useAtomCommand(serverEnvironment.openbotGitHubAction, { reportFailure: false });
  const runMessaging = useAtomCommand(serverEnvironment.openbotMessagingAction, {
    reportFailure: false,
  });
  const [ghToken, setGhToken] = useState("");

  const connectGitHub = async () => {
    if (!ghToken.trim()) return;
    const res = await runGitHub({
      environmentId,
      input: { _tag: "connect", token: ghToken.trim() },
    });
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res);
    setGhToken("");
  };

  return (
    <View className="gap-3">
      <View className="gap-2">
        <Text className="text-xs font-t3-semibold text-foreground-muted">{m(msg("GitHub"))}</Text>
        {AsyncResult.isSuccess(github) ? (
          github.value.connected ? (
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-sm text-foreground">@{github.value.login}</Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={!canGitHub}
                label={m(msg("Disconnect"))}
                onPress={() => void runGitHub({ environmentId, input: { _tag: "disconnect" } })}
              />
            </View>
          ) : (
            <View className="gap-2">
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={ghToken}
                onChangeText={setGhToken}
                secureTextEntry
                placeholder={m(msg("GitHub token"))}
              />
              <Button
                size="compact"
                disabled={!canGitHub}
                label={m(msg("Connect GitHub"))}
                onPress={() => void connectGitHub()}
              />
            </View>
          )
        ) : (
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        )}
      </View>

      <View className="gap-2 border-t border-border pt-2">
        <Text className="text-xs font-t3-semibold text-foreground-muted">
          {m(msg("External messaging"))}
        </Text>
        {AsyncResult.isSuccess(messaging) ? (
          messaging.value.connections.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("No external messaging bots connected yet."))}
            </Text>
          ) : (
            messaging.value.connections.map((conn) => (
              <View key={conn.id} className="flex-row items-center justify-between gap-2">
                <View className="flex-1">
                  <Text className="text-sm text-foreground">{conn.name}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {conn.platform} · {conn.accountLabel ?? conn.state}
                  </Text>
                </View>
                <Switch
                  value={conn.enabled}
                  disabled={!canMessaging}
                  onValueChange={(enabled) =>
                    void runMessaging({
                      environmentId,
                      input: { _tag: "update", id: conn.id, enabled },
                    })
                  }
                />
              </View>
            ))
          )
        ) : (
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        )}
      </View>
    </View>
  );
}
