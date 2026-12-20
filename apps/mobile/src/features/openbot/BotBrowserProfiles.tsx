import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import type {
  EnvironmentId,
  OpenBotAgentBrowserProfile,
  OpenBotBot,
  OpenBotBrowserProfilesAction,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

function agentProfileKey(profile: OpenBotAgentBrowserProfile | undefined): string {
  if (!profile || profile.kind === "shared") return "shared";
  if (profile.kind === "agent") return "agent";
  return `profile:${profile.profileId}`;
}

export function BotBrowserProfiles({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();

  return (
    <SettingsSection title={m(msg("Browser profiles"))}>
      <View className="gap-3 px-4 py-3">
        <BrowserProfilesBody environmentId={environmentId} bots={bots} />
      </View>
    </SettingsSection>
  );
}

function BrowserProfilesBody({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const navigation = useNavigation();
  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotBrowserProfiles({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotBrowserProfilesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotBrowserProfilesAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [proxyAddress, setProxyAddress] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text className="text-xs text-foreground-muted">
        {m(msg("Could not load browser profiles."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;

  const exec = async (input: OpenBotBrowserProfilesAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Browser profiles")), res);
      return false;
    }
    return true;
  };

  return (
    <View className="gap-4">
      <View className="gap-2">
        <Text className="font-t3-medium text-xs text-foreground-muted">{m(msg("Profiles"))}</Text>
        {snapshot.profiles.length === 0 ? (
          <Text className="text-xs text-foreground-muted">
            {m(msg("No named browser profiles yet."))}
          </Text>
        ) : (
          snapshot.profiles.map((profile) => {
            const assignedProxyId = snapshot.assignments[profile.id] ?? profile.proxyId ?? null;
            return (
              <View
                key={profile.id}
                className="gap-2 rounded-lg border border-border-subtle bg-subtle/40 p-2.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="font-t3-medium text-xs text-foreground">{profile.name}</Text>
                  <Button
                    size="compact"
                    tone="danger"
                    disabled={!canManage || busy}
                    label={m(msg("Delete"))}
                    onPress={() => {
                      Dialog.confirm({
                        title: m(msg("Delete browser profile?")),
                        message: profile.name,
                        confirmText: m(msg("Delete")),
                        destructive: true,
                        onConfirm: () => {
                          void exec({ _tag: "deleteProfile", profileId: profile.id });
                        },
                      });
                    }}
                  />
                </View>
                {snapshot.proxies.length > 0 ? (
                  <View className="flex-row flex-wrap items-center gap-1.5">
                    <Text className="text-[11px] text-foreground-muted">{m(msg("Proxy:"))}</Text>
                    <Button
                      size="compact"
                      tone={assignedProxyId === null ? "primary" : "secondary"}
                      disabled={!canManage || busy}
                      label={m(msg("Direct"))}
                      onPress={() =>
                        void exec({
                          _tag: "assignProfileProxy",
                          profileId: profile.id,
                          proxyId: null,
                        })
                      }
                    />
                    {snapshot.proxies.map((proxy) => (
                      <Button
                        key={proxy.id}
                        size="compact"
                        tone={assignedProxyId === proxy.id ? "primary" : "secondary"}
                        disabled={!canManage || busy}
                        label={proxy.kind === "address" ? `${proxy.host}:${proxy.port}` : proxy.id}
                        onPress={() =>
                          void exec({
                            _tag: "assignProfileProxy",
                            profileId: profile.id,
                            proxyId: proxy.id,
                          })
                        }
                      />
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })
        )}
        <View className="flex-row items-center gap-2">
          <TextInput
            value={profileName}
            onChangeText={setProfileName}
            placeholder={m(msg("New profile name"))}
            editable={canManage && !busy}
            className="flex-1 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
          />
          <Button
            size="compact"
            tone="primary"
            disabled={!canManage || busy || !profileName.trim()}
            label={m(msg("Add"))}
            onPress={() => {
              const name = profileName.trim();
              if (!name) return;
              void exec({ _tag: "createProfile", name }).then((ok) => {
                if (ok) setProfileName("");
              });
            }}
          />
        </View>
      </View>

      <View className="gap-2">
        <Text className="font-t3-medium text-xs text-foreground-muted">{m(msg("Proxies"))}</Text>
        {snapshot.proxies.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{m(msg("No proxies configured."))}</Text>
        ) : (
          snapshot.proxies.map((proxy) => (
            <View
              key={proxy.id}
              className="flex-row items-center justify-between gap-2 rounded-lg border border-border-subtle bg-subtle/40 px-2.5 py-2"
            >
              <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                {proxy.kind === "address"
                  ? `${proxy.scheme}://${proxy.host}:${proxy.port}`
                  : `${m(msg("Computer"))} (${proxy.memberId})`}
              </Text>
              <Button
                size="compact"
                tone="danger"
                disabled={!canManage || busy}
                label={m(msg("Delete"))}
                onPress={() => void exec({ _tag: "deleteProxy", proxyId: proxy.id })}
              />
            </View>
          ))
        )}
        <View className="flex-row items-center gap-2">
          <TextInput
            value={proxyAddress}
            onChangeText={setProxyAddress}
            placeholder={m(msg("http://host:port or socks5://host:port"))}
            autoCapitalize="none"
            autoCorrect={false}
            editable={canManage && !busy}
            className="flex-1 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
          />
          <Button
            size="compact"
            tone="secondary"
            disabled={!canManage || busy || !proxyAddress.trim()}
            label={m(msg("Add"))}
            onPress={() => {
              const address = proxyAddress.trim();
              if (!address) return;
              void exec({ _tag: "saveProxy", address }).then((ok) => {
                if (ok) setProxyAddress("");
              });
            }}
          />
        </View>
      </View>

      {bots.length > 0 ? (
        <View className="gap-2">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            {m(msg("Bot browser assignments"))}
          </Text>
          {bots.map((bot) => {
            const currentKey = agentProfileKey(snapshot.agentProfiles[bot.id]);
            const latestThread = directThreads(environmentId, bot)[0];
            return (
              <View
                key={bot.id}
                className="gap-1.5 rounded-lg border border-border-subtle bg-subtle/40 p-2.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="font-t3-medium text-xs text-foreground">{bot.name}</Text>
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={!latestThread}
                    label={m(msg("Live Browser"))}
                    onPress={() => {
                      if (!latestThread) return;
                      navigation.dispatch(
                        StackActions.push("ThreadBrowserPreview", {
                          environmentId,
                          threadId: latestThread.id,
                        }),
                      );
                    }}
                  />
                </View>
                <View className="flex-row flex-wrap gap-1.5">
                  <Button
                    size="compact"
                    tone={currentKey === "shared" ? "primary" : "secondary"}
                    disabled={!canManage || busy}
                    label={m(msg("Shared"))}
                    onPress={() =>
                      void exec({
                        _tag: "setAgentProfile",
                        agentId: bot.id,
                        profile: { kind: "shared" },
                      })
                    }
                  />
                  <Button
                    size="compact"
                    tone={currentKey === "agent" ? "primary" : "secondary"}
                    disabled={!canManage || busy}
                    label={m(msg("Dedicated"))}
                    onPress={() =>
                      void exec({
                        _tag: "setAgentProfile",
                        agentId: bot.id,
                        profile: { kind: "agent" },
                      })
                    }
                  />
                  {snapshot.profiles.map((profile) => (
                    <Button
                      key={profile.id}
                      size="compact"
                      tone={currentKey === `profile:${profile.id}` ? "primary" : "secondary"}
                      disabled={!canManage || busy}
                      label={profile.name}
                      onPress={() =>
                        void exec({
                          _tag: "setAgentProfile",
                          agentId: bot.id,
                          profile: { kind: "profile", profileId: profile.id },
                        })
                      }
                    />
                  ))}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
