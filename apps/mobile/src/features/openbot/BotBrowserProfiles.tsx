import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotAgentBrowserProfile,
  OpenBotBrowserProfile,
  OpenBotBrowserProfilesAction,
} from "@t3tools/contracts/openbotBrowserProfiles";
import type { OpenBotClientBrowserAction } from "@t3tools/contracts/openbotClientBrowser";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

const BROWSER_PROFILE_HUES = [215, 30, 150, 320, 55, 185, 245, 0] as const;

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
    <View className="gap-4">
      <SettingsSection title={m(msg("Browser profiles"))}>
        <View className="gap-3 px-4 py-3">
          <BrowserProfilesBody environmentId={environmentId} bots={bots} />
        </View>
      </SettingsSection>
      <SettingsSection title={m(msg("Client Browser Hub"))}>
        <View className="gap-3 px-4 py-3">
          <ClientBrowserHubBody environmentId={environmentId} bots={bots} />
        </View>
      </SettingsSection>
    </View>
  );
}

function ClientBrowserHubBody({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotClientBrowser({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientBrowserAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotClientBrowserAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [openUrls, setOpenUrls] = useState<Record<string, string>>({});
  const [navUrls, setNavUrls] = useState<Record<string, string>>({});

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text className="text-xs text-foreground-muted">
        {m(msg("Could not load connected client browsers."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;
  const actorAgentId = bots[0]?.id ?? "mobile-user";
  const actorAgentName = bots[0]?.name ?? "Mobile";

  const exec = async (input: OpenBotClientBrowserAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Client Browser Hub")), res);
      return false;
    }
    return true;
  };

  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs text-foreground-muted">
          {snapshot.pendingCount > 0
            ? m(
                msg`${{ sessions: snapshot.sessions.length }} connected · ${{ pending: snapshot.pendingCount }} pending`,
              )
            : m(msg`${{ sessions: snapshot.sessions.length }} connected browsers`)}
        </Text>
        <Button
          size="compact"
          tone="secondary"
          disabled={!canManage || busy}
          label={m(msg("Refresh"))}
          onPress={() => void exec({ _tag: "list" })}
        />
      </View>

      {snapshot.sessions.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg("No shared client browser sessions are connected right now."))}
        </Text>
      ) : (
        snapshot.sessions.map((session) => {
          const openUrlDraft = openUrls[session.sessionId] ?? "";
          return (
            <View
              key={session.sessionId}
              className="gap-2 rounded-lg border border-border-subtle bg-subtle/40 p-2.5"
            >
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-semibold text-xs text-foreground" numberOfLines={1}>
                    {`${session.chromeKey} · ${session.memberId}`}
                  </Text>
                  <Text className="text-[11px] text-foreground-muted">
                    {`${session.status} · ${m(msg`${{ count: session.tabs.length }} tabs`)}`}
                  </Text>
                </View>
                <Button
                  size="compact"
                  tone="danger"
                  disabled={!canManage || busy}
                  label={m(msg("Disconnect"))}
                  onPress={() =>
                    void exec({ _tag: "disconnectSession", sessionId: session.sessionId })
                  }
                />
              </View>

              <View className="flex-row items-center gap-2">
                <TextInput
                  value={openUrlDraft}
                  onChangeText={(value) =>
                    setOpenUrls((prev) => ({ ...prev, [session.sessionId]: value }))
                  }
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={canManage && !busy}
                  placeholder={m(msg("Open URL (https://…)"))}
                  className="flex-1 rounded-lg border border-border bg-screen px-2.5 py-1.5 text-xs text-foreground"
                />
                <Button
                  size="compact"
                  tone="primary"
                  disabled={!canManage || busy || !openUrlDraft.trim()}
                  label={m(msg("Open"))}
                  onPress={() => {
                    const url = openUrlDraft.trim();
                    if (!url) return;
                    void exec({
                      _tag: "requestCommand",
                      sessionId: session.sessionId,
                      chromeKey: session.chromeKey,
                      memberId: session.memberId,
                      agentId: actorAgentId,
                      agentName: actorAgentName,
                      command: { kind: "open", url },
                    }).then((ok) => {
                      if (ok) setOpenUrls((prev) => ({ ...prev, [session.sessionId]: "" }));
                    });
                  }}
                />
              </View>

              {session.tabs.length === 0 ? (
                <Text className="text-[11px] text-foreground-muted">
                  {m(msg("No open tabs reported."))}
                </Text>
              ) : (
                session.tabs.map((tab) => {
                  const navKey = `${session.sessionId}:${tab.id}`;
                  const navDraft = navUrls[navKey] ?? "";
                  return (
                    <View
                      key={tab.id}
                      className="gap-1.5 rounded-lg border border-border-subtle bg-screen p-2"
                    >
                      <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                        {tab.active ? `● ${tab.title || tab.url}` : tab.title || tab.url}
                      </Text>
                      <Text className="text-[11px] text-foreground-muted" numberOfLines={1}>
                        {tab.url}
                      </Text>
                      <View className="flex-row items-center gap-1.5">
                        <TextInput
                          value={navDraft}
                          onChangeText={(value) =>
                            setNavUrls((prev) => ({ ...prev, [navKey]: value }))
                          }
                          autoCapitalize="none"
                          autoCorrect={false}
                          editable={canManage && !busy}
                          placeholder={m(msg("Navigate to URL…"))}
                          className="flex-1 rounded-lg border border-border px-2 py-1 text-xs text-foreground"
                        />
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={!canManage || busy || !navDraft.trim()}
                          label={m(msg("Go"))}
                          onPress={() => {
                            const url = navDraft.trim();
                            if (!url) return;
                            void exec({
                              _tag: "requestCommand",
                              sessionId: session.sessionId,
                              chromeKey: session.chromeKey,
                              memberId: session.memberId,
                              agentId: actorAgentId,
                              agentName: actorAgentName,
                              command: { kind: "navigate", tabId: tab.id, url },
                            }).then((ok) => {
                              if (ok) setNavUrls((prev) => ({ ...prev, [navKey]: "" }));
                            });
                          }}
                        />
                      </View>
                      <View className="flex-row flex-wrap gap-1.5">
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={!canManage || busy}
                          label={m(msg("Reload"))}
                          onPress={() =>
                            void exec({
                              _tag: "requestCommand",
                              sessionId: session.sessionId,
                              chromeKey: session.chromeKey,
                              memberId: session.memberId,
                              agentId: actorAgentId,
                              agentName: actorAgentName,
                              command: { kind: "navigate", tabId: tab.id, direction: "reload" },
                            })
                          }
                        />
                        <Button
                          size="compact"
                          tone="danger"
                          disabled={!canManage || busy}
                          label={m(msg("Close tab"))}
                          onPress={() =>
                            void exec({
                              _tag: "requestCommand",
                              sessionId: session.sessionId,
                              chromeKey: session.chromeKey,
                              memberId: session.memberId,
                              agentId: actorAgentId,
                              agentName: actorAgentName,
                              command: { kind: "close_tab", tabId: tab.id },
                            })
                          }
                        />
                      </View>
                    </View>
                  );
                })
              )}
            </View>
          );
        })
      )}
    </View>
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
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [editingProfileName, setEditingProfileName] = useState("");
  const [editingProfileHue, setEditingProfileHue] = useState<number | null>(null);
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

  const startEditProfile = (profile: OpenBotBrowserProfile) => {
    setEditingProfileId(profile.id);
    setEditingProfileName(profile.name);
    setEditingProfileHue(profile.hue);
  };

  const cancelEditProfile = () => {
    setEditingProfileId(null);
    setEditingProfileName("");
    setEditingProfileHue(null);
  };

  const saveEditProfile = (profile: OpenBotBrowserProfile) => {
    const name = editingProfileName.trim();
    if (!name) return;
    const hue =
      editingProfileHue !== null &&
      (BROWSER_PROFILE_HUES as readonly number[]).includes(editingProfileHue)
        ? editingProfileHue
        : undefined;
    void exec({
      _tag: "updateProfile",
      profileId: profile.id,
      name,
      ...(hue !== undefined ? { hue } : {}),
    }).then((ok) => {
      if (ok) cancelEditProfile();
    });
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
            const isEditing = editingProfileId === profile.id;
            return (
              <View
                key={profile.id}
                className="gap-2 rounded-lg border border-border-subtle bg-subtle/40 p-2.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1 flex-row items-center gap-2">
                    <View
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: `hsl(${profile.hue}, 70%, 50%)` }}
                    />
                    <Text className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">
                      {profile.name}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-1.5">
                    {!isEditing ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={!canManage || busy}
                        label={m(msg("Edit"))}
                        onPress={() => startEditProfile(profile)}
                      />
                    ) : null}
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
                            void exec({ _tag: "deleteProfile", profileId: profile.id }).then(
                              (ok) => {
                                if (ok && editingProfileId === profile.id) cancelEditProfile();
                              },
                            );
                          },
                        });
                      }}
                    />
                  </View>
                </View>
                {isEditing ? (
                  <View className="gap-2 rounded-lg border border-border-subtle bg-screen p-2">
                    <TextInput
                      value={editingProfileName}
                      onChangeText={setEditingProfileName}
                      placeholder={m(msg("Profile name"))}
                      maxLength={80}
                      editable={canManage && !busy}
                      className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                    />
                    <View className="flex-row flex-wrap items-center gap-2">
                      {BROWSER_PROFILE_HUES.map((hue) => {
                        const selected = (editingProfileHue ?? profile.hue) === hue;
                        return (
                          <Pressable
                            key={hue}
                            accessibilityRole="button"
                            accessibilityLabel={m(msg`Profile color ${{ hue }}`)}
                            accessibilityState={{ selected, disabled: !canManage || busy }}
                            disabled={!canManage || busy}
                            onPress={() => setEditingProfileHue(hue)}
                            className={`h-6 w-6 rounded-full border-2 ${
                              selected ? "border-foreground" : "border-transparent"
                            }`}
                            style={{ backgroundColor: `hsl(${hue}, 70%, 50%)` }}
                          />
                        );
                      })}
                    </View>
                    <View className="flex-row gap-2">
                      <Button
                        size="compact"
                        tone="primary"
                        disabled={!canManage || busy || !editingProfileName.trim()}
                        label={m(msg("Save"))}
                        onPress={() => saveEditProfile(profile)}
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Cancel"))}
                        onPress={cancelEditProfile}
                      />
                    </View>
                  </View>
                ) : null}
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
