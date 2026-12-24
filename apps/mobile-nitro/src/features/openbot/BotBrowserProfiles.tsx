import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
    <View layout={{ gap: 16 }}>
      <GroupedSection title={m(msg("Browser profiles"))}>
        <View layout={{ padding: 14, gap: 10 }}>
          <BrowserProfilesBody environmentId={environmentId} bots={bots} />
        </View>
      </GroupedSection>
      <GroupedSection title={m(msg("Client Browser Hub"))}>
        <View layout={{ padding: 14, gap: 10 }}>
          <ClientBrowserHubBody environmentId={environmentId} bots={bots} />
        </View>
      </GroupedSection>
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
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotClientBrowser({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientBrowserAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [inputRev, setInputRev] = useState(0);
  const [openUrls, setOpenUrls] = useState<Record<string, string>>({});
  const [navUrls, setNavUrls] = useState<Record<string, string>>({});

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text fontSize={12} color={theme.secondary}>
        {m(msg("Could not load connected client browsers."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text fontSize={12} color={theme.secondary}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;
  const actorAgentId = bots[0]?.id ?? "mobile-user";
  const actorAgentName = bots[0]?.name ?? "Mobile";

  const exec = async (input: OpenBotClientBrowserAction) => {
    setBusy(true);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotClientBrowserAction,
      { environmentId, input },
    ).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Client Browser Hub")), res, m);
      return false;
    }
    return true;
  };

  return (
    <View layout={{ gap: 10 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text fontSize={12} color={theme.secondary}>
          {snapshot.pendingCount > 0
            ? m(
                msg`${{ sessions: snapshot.sessions.length }} connected · ${{ pending: snapshot.pendingCount }} pending`,
              )
            : m(msg`${{ sessions: snapshot.sessions.length }} connected browsers`)}
        </Text>
        <Button
          compact
          tone="secondary"
          disabled={!canManage || busy}
          label={m(msg("Refresh"))}
          onPress={() => void exec({ _tag: "list" })}
        />
      </View>

      {snapshot.sessions.length === 0 ? (
        <Text fontSize={12} color={theme.secondary}>
          {m(msg("No shared client browser sessions are connected right now."))}
        </Text>
      ) : (
        snapshot.sessions.map((session) => {
          const openUrlDraft = openUrls[session.sessionId] ?? "";
          return (
            <View
              key={session.sessionId}
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text
                    fontSize={12}
                    fontWeight="semibold"
                    color={theme.foreground}
                    numberOfLines={1}
                  >
                    {`${session.chromeKey} · ${session.memberId}`}
                  </Text>
                  <Text fontSize={11} color={theme.secondary}>
                    {`${session.status} · ${m(msg`${{ count: session.tabs.length }} tabs`)}`}
                  </Text>
                </View>
                <Button
                  compact
                  tone="danger"
                  disabled={!canManage || busy}
                  label={m(msg("Disconnect"))}
                  onPress={() =>
                    void exec({ _tag: "disconnectSession", sessionId: session.sessionId })
                  }
                />
              </View>

              <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View
                  layout={{
                    flex: 1,
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 4,
                    paddingBottom: 4,
                  }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`cb-open-${session.sessionId}-${inputRev}`}
                    defaultValue={openUrlDraft}
                    placeholder={m(msg("Open URL (https://…)"))}
                    onTextChanged={(e) =>
                      setOpenUrls((prev) => ({ ...prev, [session.sessionId]: e.text }))
                    }
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <Button
                  compact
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
                      if (ok) {
                        setOpenUrls((prev) => ({ ...prev, [session.sessionId]: "" }));
                        setInputRev((rev) => rev + 1);
                      }
                    });
                  }}
                />
              </View>

              {session.tabs.length === 0 ? (
                <Text fontSize={11} color={theme.secondary}>
                  {m(msg("No open tabs reported."))}
                </Text>
              ) : (
                session.tabs.map((tab) => {
                  const navKey = `${session.sessionId}:${tab.id}`;
                  const navDraft = navUrls[navKey] ?? "";
                  return (
                    <View
                      key={tab.id}
                      layout={{ gap: 6, padding: 8 }}
                      style={{ background: theme.screen, cornerRadius: 8 }}
                    >
                      <Text
                        fontSize={12}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {tab.active ? `● ${tab.title || tab.url}` : tab.title || tab.url}
                      </Text>
                      <Text fontSize={11} color={theme.secondary} numberOfLines={1}>
                        {tab.url}
                      </Text>
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <View
                          layout={{
                            flex: 1,
                            paddingLeft: 8,
                            paddingRight: 8,
                            paddingTop: 3,
                            paddingBottom: 3,
                          }}
                          style={{ background: theme.subtle, cornerRadius: 6 }}
                        >
                          <TextInput
                            key={`cb-nav-${navKey}-${inputRev}`}
                            defaultValue={navDraft}
                            placeholder={m(msg("Navigate to URL…"))}
                            onTextChanged={(e) =>
                              setNavUrls((prev) => ({ ...prev, [navKey]: e.text }))
                            }
                            layout={{ minHeight: 26 }}
                          />
                        </View>
                        <Button
                          compact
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
                              if (ok) {
                                setNavUrls((prev) => ({ ...prev, [navKey]: "" }));
                                setInputRev((rev) => rev + 1);
                              }
                            });
                          }}
                        />
                      </View>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Button
                          compact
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
                          compact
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
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotBrowserProfiles({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotBrowserProfilesAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [editingProfileName, setEditingProfileName] = useState("");
  const [editingProfileHue, setEditingProfileHue] = useState<number | null>(null);
  const [editRev, setEditRev] = useState(0);
  const [proxyAddress, setProxyAddress] = useState("");
  const [inputRev, setInputRev] = useState(0);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text fontSize={12} color={theme.secondary}>
        {m(msg("Could not load browser profiles."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text fontSize={12} color={theme.secondary}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;

  const exec = async (input: OpenBotBrowserProfilesAction) => {
    setBusy(true);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotBrowserProfilesAction,
      { environmentId, input },
    ).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Browser profiles")), res, m);
      return false;
    }
    return true;
  };

  const startEditProfile = (profile: OpenBotBrowserProfile) => {
    setEditingProfileId(profile.id);
    setEditingProfileName(profile.name);
    setEditingProfileHue(profile.hue);
    setEditRev((rev) => rev + 1);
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
    <View layout={{ gap: 12, paddingTop: 4 }}>
      <View layout={{ gap: 6 }}>
        <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
          {m(msg("Profiles"))}
        </Text>
        {snapshot.profiles.length === 0 ? (
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("No named browser profiles yet."))}
          </Text>
        ) : (
          snapshot.profiles.map((profile) => {
            const assignedProxyId = snapshot.assignments[profile.id] ?? profile.proxyId ?? null;
            const isEditing = editingProfileId === profile.id;
            return (
              <View
                key={profile.id}
                layout={{ gap: 6, padding: 10 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View
                      layout={{ width: 10, height: 10 }}
                      style={{ background: `hsl(${profile.hue}, 70%, 50%)`, cornerRadius: 5 }}
                    />
                    <Text
                      fontSize={13}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                      layout={{ flex: 1 }}
                    >
                      {profile.name}
                    </Text>
                  </View>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {!isEditing ? (
                      <Button
                        compact
                        tone="secondary"
                        disabled={!canManage || busy}
                        label={m(msg("Edit"))}
                        onPress={() => startEditProfile(profile)}
                      />
                    ) : null}
                    <Button
                      compact
                      tone="danger"
                      disabled={!canManage || busy}
                      label={m(msg("Delete"))}
                      onPress={() => {
                        void confirmAlert({
                          title: m(msg("Delete browser profile?")),
                          message: profile.name,
                          confirmTitle: m(msg("Delete")),
                          destructive: true,
                        }).then((confirmed) => {
                          if (!confirmed) return;
                          void exec({ _tag: "deleteProfile", profileId: profile.id }).then((ok) => {
                            if (ok && editingProfileId === profile.id) cancelEditProfile();
                          });
                        });
                      }}
                    />
                  </View>
                </View>
                {isEditing ? (
                  <View
                    layout={{ gap: 8, padding: 8 }}
                    style={{ background: theme.screen, cornerRadius: 8 }}
                  >
                    <View
                      layout={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 4,
                        paddingBottom: 4,
                      }}
                      style={{ background: theme.subtle, cornerRadius: 6 }}
                    >
                      <TextInput
                        key={`edit-profile-${profile.id}-${editRev}`}
                        defaultValue={editingProfileName}
                        placeholder={m(msg("Profile name"))}
                        onBeforeTextChange={(edit) =>
                          edit.proposedText.length > 80 ? edit.text : edit.proposedText
                        }
                        onTextChanged={(event) => setEditingProfileName(event.text)}
                        layout={{ minHeight: 28 }}
                      />
                    </View>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {BROWSER_PROFILE_HUES.map((hue) => {
                        const selected = (editingProfileHue ?? profile.hue) === hue;
                        return (
                          <Pressable
                            key={hue}
                            onPress={() => {
                              if (canManage && !busy) setEditingProfileHue(hue);
                            }}
                          >
                            <View
                              layout={{ width: 24, height: 24, borderWidth: 2 }}
                              style={{
                                background: `hsl(${hue}, 70%, 50%)`,
                                cornerRadius: 12,
                                borderColor: selected ? theme.foreground : "transparent",
                              }}
                            />
                          </Pressable>
                        );
                      })}
                    </View>
                    <View layout={{ flexDirection: "row", gap: 6 }}>
                      <Button
                        compact
                        tone="primary"
                        disabled={!canManage || busy || !editingProfileName.trim()}
                        label={m(msg("Save"))}
                        onPress={() => saveEditProfile(profile)}
                      />
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Cancel"))}
                        onPress={cancelEditProfile}
                      />
                    </View>
                  </View>
                ) : null}
                {snapshot.proxies.length > 0 ? (
                  <View
                    layout={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Text fontSize={11} color={theme.secondary}>
                      {m(msg("Proxy:"))}
                    </Text>
                    <Button
                      compact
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
                        compact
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
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            layout={{ flex: 1, paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
            style={{ background: theme.screen, cornerRadius: 8 }}
          >
            <TextInput
              key={`profile-${inputRev}`}
              defaultValue={profileName}
              placeholder={m(msg("New profile name"))}
              onTextChanged={(event) => setProfileName(event.text)}
              layout={{ minHeight: 30 }}
            />
          </View>
          <Button
            compact
            tone="primary"
            disabled={!canManage || busy || !profileName.trim()}
            label={m(msg("Add"))}
            onPress={() => {
              const name = profileName.trim();
              if (!name) return;
              void exec({ _tag: "createProfile", name }).then((ok) => {
                if (ok) {
                  setProfileName("");
                  setInputRev((rev) => rev + 1);
                }
              });
            }}
          />
        </View>
      </View>

      <View layout={{ gap: 6 }}>
        <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
          {m(msg("Proxies"))}
        </Text>
        {snapshot.proxies.length === 0 ? (
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("No proxies configured."))}
          </Text>
        ) : (
          snapshot.proxies.map((proxy) => (
            <View
              key={proxy.id}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: 8,
              }}
              style={{ background: theme.subtle, cornerRadius: 8 }}
            >
              <Text fontSize={12} color={theme.foreground} numberOfLines={1} layout={{ flex: 1 }}>
                {proxy.kind === "address"
                  ? `${proxy.scheme}://${proxy.host}:${proxy.port}`
                  : `${m(msg("Computer"))} (${proxy.memberId})`}
              </Text>
              <Button
                compact
                tone="danger"
                disabled={!canManage || busy}
                label={m(msg("Delete"))}
                onPress={() => void exec({ _tag: "deleteProxy", proxyId: proxy.id })}
              />
            </View>
          ))
        )}
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            layout={{ flex: 1, paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
            style={{ background: theme.screen, cornerRadius: 8 }}
          >
            <TextInput
              key={`proxy-${inputRev}`}
              defaultValue={proxyAddress}
              placeholder={m(msg("http://host:port or socks5://host:port"))}
              onTextChanged={(event) => setProxyAddress(event.text)}
              layout={{ minHeight: 30 }}
            />
          </View>
          <Button
            compact
            tone="secondary"
            disabled={!canManage || busy || !proxyAddress.trim()}
            label={m(msg("Add"))}
            onPress={() => {
              const address = proxyAddress.trim();
              if (!address) return;
              void exec({ _tag: "saveProxy", address }).then((ok) => {
                if (ok) {
                  setProxyAddress("");
                  setInputRev((rev) => rev + 1);
                }
              });
            }}
          />
        </View>
      </View>

      {bots.length > 0 ? (
        <View layout={{ gap: 6 }}>
          <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
            {m(msg("Bot browser assignments"))}
          </Text>
          {bots.map((bot) => {
            const currentKey = agentProfileKey(snapshot.agentProfiles[bot.id]);
            const latestThread = directThreads(environmentId, bot)[0];
            return (
              <View
                key={bot.id}
                layout={{ gap: 6, padding: 10 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
                    {bot.name}
                  </Text>
                  <Button
                    compact
                    tone="secondary"
                    disabled={!latestThread}
                    label={m(msg("Live Browser"))}
                    onPress={() => {
                      if (!latestThread) return;
                      navigation.push("ThreadBrowserPreview", {
                        environmentId,
                        threadId: latestThread.id,
                      });
                    }}
                  />
                </View>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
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
                    compact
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
                      compact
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
