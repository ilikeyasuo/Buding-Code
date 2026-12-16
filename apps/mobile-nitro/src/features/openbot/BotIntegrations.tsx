import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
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

export function BotIntegrations({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Connectors & External Channels"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <IntegrationsContent environmentId={environmentId} /> : null}
      </View>
    </GroupedSection>
  );
}

function IntegrationsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const github = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const messaging = useAtomValue(serverEnvironment.openbotMessaging({ environmentId, input: {} }));
  const canGitHub = useAtomValue(
    serverEnvironment.openbotGitHubAction.permissionAtom(environmentId),
  );
  const canMessaging = useAtomValue(
    serverEnvironment.openbotMessagingAction.permissionAtom(environmentId),
  );
  const [ghToken, setGhToken] = useState("");

  const connectGitHub = async () => {
    if (!ghToken.trim()) return;
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
      environmentId,
      input: { _tag: "connect", token: ghToken.trim() },
    });
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res, m);
    setGhToken("");
  };

  return (
    <View layout={{ gap: 10 }}>
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("GitHub"))}
      </Text>
      {AsyncResult.isSuccess(github) ? (
        github.value.connected ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text color={theme.foreground} fontSize={15} layout={{ flex: 1 }}>
              {`@${github.value.login}`}
            </Text>
            <Button
              compact
              tone="secondary"
              disabled={!canGitHub}
              label={m(msg("Disconnect"))}
              onPress={() =>
                void runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
                  environmentId,
                  input: { _tag: "disconnect" },
                })
              }
            />
          </View>
        ) : (
          <View layout={{ gap: 8 }}>
            <TextInput
              defaultValue={ghToken}
              onTextChanged={(event) => setGhToken(event.text)}
              placeholder={m(msg("GitHub token"))}
              layout={{ minHeight: 34 }}
            />
            <Button
              compact
              disabled={!canGitHub}
              label={m(msg("Connect GitHub"))}
              onPress={() => void connectGitHub()}
            />
          </View>
        )
      ) : (
        <Text color={theme.secondary} fontSize={13}>
          {m(msg("Loading…"))}
        </Text>
      )}

      <Text color={theme.secondary} fontSize={13}>
        {m(msg("External messaging"))}
      </Text>
      {AsyncResult.isSuccess(messaging) ? (
        messaging.value.connections.length === 0 ? (
          <Text color={theme.secondary} fontSize={13}>
            {m(msg("No external messaging bots connected yet."))}
          </Text>
        ) : (
          messaging.value.connections.map((conn) => (
            <View key={conn.id} layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={15}>
                  {conn.name}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {`${conn.platform} · ${conn.accountLabel ?? conn.state}`}
                </Text>
              </View>
              <Button
                compact
                tone={conn.enabled ? "primary" : "secondary"}
                disabled={!canMessaging}
                label={conn.enabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
                    environmentId,
                    input: { _tag: "update", id: conn.id, enabled: !conn.enabled },
                  })
                }
              />
            </View>
          ))
        )
      ) : (
        <Text color={theme.secondary} fontSize={13}>
          {m(msg("Loading…"))}
        </Text>
      )}
    </View>
  );
}
