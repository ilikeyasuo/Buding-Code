import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotAgentBrowserProfile,
  OpenBotBrowserProfile,
  OpenBotBrowserProxy,
} from "@t3tools/contracts/openbotBrowserProfiles";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AppWindowIcon,
  GlobeIcon,
  PencilIcon,
  PictureInPicture2Icon,
  PlusIcon,
  ShieldIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { useOpenBotBrowserWindowState } from "../../openbotDesktopBridge";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { OpenBotClientBrowserHubPanel } from "./OpenBotClientBrowserHubPanel";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const PROFILE_HUES = [210, 150, 35, 280, 340, 190] as const;

function agentProfileKey(profile: OpenBotAgentBrowserProfile | undefined): string {
  if (!profile || profile.kind === "shared") return "shared";
  if (profile.kind === "agent") return "agent";
  return `profile:${profile.profileId}`;
}

function parseAgentProfileKey(value: string): OpenBotAgentBrowserProfile {
  if (value === "agent") return { kind: "agent" };
  if (value.startsWith("profile:")) {
    const profileId = value.slice("profile:".length).trim();
    if (profileId) return { kind: "profile", profileId };
  }
  return { kind: "shared" };
}

function proxyDisplayLabel(proxy: OpenBotBrowserProxy): string {
  if (proxy.kind === "computer") {
    return `computer:${proxy.memberId}`;
  }
  return `${proxy.scheme}://${proxy.host}:${proxy.port}`;
}

function ConnectedHostBrowserProfiles({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotBrowserProfiles({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotBrowserProfilesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotBrowserProfilesAction);
  const desktopBrowserWindow = useOpenBotBrowserWindowState();

  const [busy, setBusy] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [editingProfileName, setEditingProfileName] = useState("");
  const [newProxyAddress, setNewProxyAddress] = useState("");
  const [editingProxyId, setEditingProxyId] = useState<string | null>(null);
  const [editingProxyAddress, setEditingProxyAddress] = useState("");

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const queryError = AsyncResult.isFailure(snapshotResult)
    ? formatEnvironmentQueryError(snapshotResult.cause, messages)
    : null;

  const profiles = snapshot?.profiles ?? [];
  const proxies = snapshot?.proxies ?? [];
  const agentProfiles = snapshot?.agentProfiles ?? {};

  const dispatch = async (
    input: Parameters<typeof runAction>[0]["input"],
    successTitle?: string,
  ) => {
    setBusy(true);
    const result = await runAction({ environmentId, input });
    setBusy(false);
    if (result._tag === "Success" && successTitle) {
      toastManager.add({ type: "success", title: successTitle });
    }
    return result._tag === "Success";
  };

  const handleCreateProfile = async () => {
    const trimmed = newProfileName.trim();
    if (!trimmed) return;
    const hue = PROFILE_HUES[profiles.length % PROFILE_HUES.length] ?? 210;
    const ok = await dispatch(
      { _tag: "createProfile", name: trimmed, hue },
      gt`Browser profile created`,
    );
    if (ok) setNewProfileName("");
  };

  const handleRenameProfile = async (profile: OpenBotBrowserProfile) => {
    const trimmed = editingProfileName.trim();
    if (!trimmed) return;
    const ok = await dispatch(
      { _tag: "updateProfile", profileId: profile.id, name: trimmed },
      gt`Browser profile updated`,
    );
    if (ok) {
      setEditingProfileId(null);
      setEditingProfileName("");
    }
  };

  const handleDeleteProfile = async (profile: OpenBotBrowserProfile) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Delete browser profile "${{ name: profile.name }}"?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    await dispatch({ _tag: "deleteProfile", profileId: profile.id }, gt`Browser profile deleted`);
  };

  const handleSaveProxy = async () => {
    const trimmed = newProxyAddress.trim();
    if (!trimmed) return;
    const ok = await dispatch({ _tag: "saveProxy", address: trimmed }, gt`Browser proxy saved`);
    if (ok) setNewProxyAddress("");
  };

  const handleUpdateProxy = async (proxy: OpenBotBrowserProxy) => {
    const trimmed = editingProxyAddress.trim();
    if (!trimmed) return;
    const ok = await dispatch(
      {
        _tag: "saveProxy",
        proxyId: proxy.id,
        address: trimmed,
        ...(proxy.kind === "address" ? { previousAddress: proxy.address, keepPassword: true } : {}),
      },
      gt`Browser proxy updated`,
    );
    if (ok) {
      setEditingProxyId(null);
      setEditingProxyAddress("");
    }
  };

  const handleDeleteProxy = async (proxy: OpenBotBrowserProxy) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Delete proxy "${{ proxy: proxyDisplayLabel(proxy) }}"?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    await dispatch({ _tag: "deleteProxy", proxyId: proxy.id }, gt`Browser proxy deleted`);
  };

  const formatProxyChoice = (proxyId: string | null) => {
    if (!proxyId) return gt`Direct (no proxy)`;
    const found = proxies.find((item) => item.id === proxyId);
    return found ? proxyDisplayLabel(found) : proxyId;
  };

  const formatAgentChoice = (value: string) => {
    if (value === "shared") return gt`Shared browser`;
    if (value === "agent") return gt`Dedicated per bot`;
    if (value.startsWith("profile:")) {
      const id = value.slice("profile:".length);
      const found = profiles.find((item) => item.id === id);
      return found ? found.name : id;
    }
    return value;
  };

  return (
    <SettingsSection
      id="browser-host-profiles"
      title={gt`Host browser profiles & proxies`}
      description={gt`Manage server-hosted browser profiles, per-profile proxies, and bot browser profile assignments across desktop, web, and remote clients.`}
    >
      {queryError ? (
        <p role="alert" className="px-4 py-2 text-xs text-destructive">
          {queryError}
        </p>
      ) : null}

      <div className="space-y-4 px-4 py-3">
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <GlobeIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <T>Browser profiles</T>
              <Badge size="sm" variant="secondary">
                {profiles.length}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Input
                size="sm"
                value={newProfileName}
                disabled={!canManage || busy}
                aria-label={gt`New host browser profile name`}
                placeholder={gt`New profile name (e.g. Work)`}
                onChange={(event) => setNewProfileName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleCreateProfile();
                  }
                }}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || busy || !newProfileName.trim()}
                onClick={() => void handleCreateProfile()}
              >
                <PlusIcon className="size-3.5" aria-hidden />
                <T>Add profile</T>
              </Button>
            </div>
          </div>

          {profiles.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                No custom host browser profiles yet. Bots use the shared host browser unless
                assigned to a dedicated or named profile.
              </T>
            </p>
          ) : (
            <div className="space-y-2">
              {profiles.map((profile) => {
                const isEditing = editingProfileId === profile.id;
                return (
                  <div
                    key={profile.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: `hsl(${profile.hue} 70% 50%)` }}
                        aria-hidden
                      />
                      {isEditing ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            size="sm"
                            value={editingProfileName}
                            disabled={!canManage || busy}
                            aria-label={gt`Rename browser profile`}
                            onChange={(event) => setEditingProfileName(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void handleRenameProfile(profile);
                              }
                            }}
                          />
                          <Button
                            size="xs"
                            variant="default"
                            disabled={!canManage || busy || !editingProfileName.trim()}
                            onClick={() => void handleRenameProfile(profile)}
                          >
                            <T>Save</T>
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              setEditingProfileId(null);
                              setEditingProfileName("");
                            }}
                          >
                            <T>Cancel</T>
                          </Button>
                        </div>
                      ) : (
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">{profile.name}</div>
                          <div className="truncate font-mono text-2xs text-muted-foreground">
                            {profile.id}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Select
                        value={profile.proxyId ?? "__none__"}
                        disabled={!canManage || busy}
                        onValueChange={(value) => {
                          if (!value) return;
                          const nextProxyId = value === "__none__" ? null : value;
                          void dispatch(
                            {
                              _tag: "assignProfileProxy",
                              profileId: profile.id,
                              proxyId: nextProxyId,
                            },
                            nextProxyId ? gt`Assigned proxy to profile` : gt`Cleared profile proxy`,
                          );
                        }}
                      >
                        <SelectTrigger
                          size="xs"
                          aria-label={gt`Proxy for ${{ profile: profile.name }}`}
                        >
                          <SelectValue>
                            {(value: string) =>
                              formatProxyChoice(value === "__none__" ? null : value)
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="__none__">{gt`Direct (no proxy)`}</SelectItem>
                          {proxies.map((proxy) => (
                            <SelectItem key={proxy.id} value={proxy.id}>
                              {proxyDisplayLabel(proxy)}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      {desktopBrowserWindow.supported ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          aria-label={gt`Open browser window for ${{ profile: profile.name }}`}
                          title={gt`Open browser window`}
                          onClick={() =>
                            void desktopBrowserWindow.openWindow({
                              profileId: profile.id,
                              profileName: profile.name,
                            })
                          }
                        >
                          <AppWindowIcon className="size-3.5" aria-hidden />
                          <T>Open window</T>
                        </Button>
                      ) : null}
                      {!isEditing ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!canManage || busy}
                          aria-label={gt`Rename ${{ profile: profile.name }}`}
                          onClick={() => {
                            setEditingProfileId(profile.id);
                            setEditingProfileName(profile.name);
                          }}
                        >
                          <PencilIcon className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        disabled={!canManage || busy}
                        aria-label={gt`Delete ${{ profile: profile.name }}`}
                        onClick={() => void handleDeleteProfile(profile)}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="space-y-2.5 border-t border-border/60 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <ShieldIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <T>Browser proxies</T>
              <Badge size="sm" variant="secondary">
                {proxies.length}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Input
                size="sm"
                value={newProxyAddress}
                disabled={!canManage || busy}
                aria-label={gt`Proxy address`}
                placeholder={gt`socks5://user:pass@host:1080 or http://host:8080`}
                onChange={(event) => setNewProxyAddress(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleSaveProxy();
                  }
                }}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || busy || !newProxyAddress.trim()}
                onClick={() => void handleSaveProxy()}
              >
                <PlusIcon className="size-3.5" aria-hidden />
                <T>Add proxy</T>
              </Button>
            </div>
          </div>

          {proxies.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                No proxies configured. Add an HTTP, HTTPS, or SOCKS5 proxy to route individual
                browser profiles through a dedicated network.
              </T>
            </p>
          ) : (
            <div className="space-y-2">
              {proxies.map((proxy) => {
                const isEditing = editingProxyId === proxy.id;
                return (
                  <div
                    key={proxy.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
                  >
                    {isEditing ? (
                      <div className="flex flex-1 flex-wrap items-center gap-1.5">
                        <Input
                          size="sm"
                          value={editingProxyAddress}
                          disabled={!canManage || busy}
                          aria-label={gt`Edit proxy address`}
                          onChange={(event) => setEditingProxyAddress(event.target.value)}
                        />
                        <Button
                          size="xs"
                          variant="default"
                          disabled={!canManage || busy || !editingProxyAddress.trim()}
                          onClick={() => void handleUpdateProxy(proxy)}
                        >
                          <T>Save</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            setEditingProxyId(null);
                            setEditingProxyAddress("");
                          }}
                        >
                          <T>Cancel</T>
                        </Button>
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <span className="truncate font-mono">{proxyDisplayLabel(proxy)}</span>
                        {proxy.kind === "address" ? (
                          <>
                            <Badge size="sm" variant="outline">
                              {proxy.scheme.toUpperCase()}
                            </Badge>
                            {proxy.username ? (
                              <Badge size="sm" variant="secondary">
                                <T>
                                  Auth: <Var>{proxy.username}</Var>
                                </T>
                              </Badge>
                            ) : null}
                          </>
                        ) : (
                          <Badge size="sm" variant="secondary">
                            <T>Client computer relay</T>
                          </Badge>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-1">
                      {proxy.kind === "address" && !isEditing ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!canManage || busy}
                          aria-label={gt`Edit proxy`}
                          onClick={() => {
                            setEditingProxyId(proxy.id);
                            setEditingProxyAddress(proxy.address);
                          }}
                        >
                          <PencilIcon className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        disabled={!canManage || busy}
                        aria-label={gt`Delete proxy`}
                        onClick={() => void handleDeleteProxy(proxy)}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {bots.length > 0 ? (
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="text-xs font-medium">
              <T>Bot browser profile assignments</T>
            </div>
            <div className="space-y-1.5">
              {bots.map((bot) => {
                const value = agentProfileKey(agentProfiles[bot.id]);
                return (
                  <SettingsRow
                    key={bot.id}
                    title={bot.name}
                    description={bot.title || bot.id}
                    control={
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Select
                          value={value}
                          disabled={!canManage || busy}
                          onValueChange={(nextValue) => {
                            if (!nextValue) return;
                            void dispatch(
                              {
                                _tag: "setAgentProfile",
                                agentId: bot.id,
                                profile: parseAgentProfileKey(nextValue),
                              },
                              gt`Updated browser profile for ${{ bot: bot.name }}`,
                            );
                          }}
                        >
                          <SelectTrigger
                            size="xs"
                            aria-label={gt`Browser profile for ${{ bot: bot.name }}`}
                          >
                            <SelectValue>
                              {(selected: string) => formatAgentChoice(selected)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="shared">{gt`Shared browser`}</SelectItem>
                            <SelectItem value="agent">{gt`Dedicated per bot`}</SelectItem>
                            {profiles.map((profile) => (
                              <SelectItem key={profile.id} value={`profile:${profile.id}`}>
                                {profile.name}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        {desktopBrowserWindow.supported ? (
                          <>
                            <Button
                              size="icon-xs"
                              variant="outline"
                              disabled={busy}
                              aria-label={gt`Open Picture-in-Picture for ${{ bot: bot.name }}`}
                              title={gt`Picture-in-Picture`}
                              onClick={() => {
                                const assigned = agentProfiles[bot.id];
                                const profileId =
                                  assigned?.kind === "profile"
                                    ? assigned.profileId
                                    : assigned?.kind === "agent"
                                      ? `agent-${bot.id}`
                                      : "shared";
                                void desktopBrowserWindow.openPip({
                                  botId: bot.id,
                                  botName: bot.name,
                                  profileId,
                                  profileName: formatAgentChoice(value),
                                });
                              }}
                            >
                              <PictureInPicture2Icon aria-hidden />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="outline"
                              disabled={busy}
                              aria-label={gt`Open browser window for ${{ bot: bot.name }}`}
                              title={gt`Open browser window`}
                              onClick={() => {
                                const assigned = agentProfiles[bot.id];
                                const profileId =
                                  assigned?.kind === "profile"
                                    ? assigned.profileId
                                    : assigned?.kind === "agent"
                                      ? `agent-${bot.id}`
                                      : "shared";
                                void desktopBrowserWindow.openWindow({
                                  botId: bot.id,
                                  botName: bot.name,
                                  profileId,
                                  profileName: formatAgentChoice(value),
                                });
                              }}
                            >
                              <AppWindowIcon aria-hidden />
                            </Button>
                          </>
                        ) : null}
                      </div>
                    }
                  />
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

export function OpenBotBrowserProfilesSettings() {
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  if (!connected) return null;
  return (
    <div className="space-y-6">
      <ConnectedHostBrowserProfiles environmentId={environment.environmentId} />
      <SettingsSection
        {...setting("client-browser-hub")}
        id="client-browser-hub"
        description={
          <T>
            Inspect connected client browsers, manage shared tabs, and control client browser relay
            sessions.
          </T>
        }
      >
        <div className="p-4">
          <OpenBotClientBrowserHubPanel environmentId={environment.environmentId} />
        </div>
      </SettingsSection>
    </div>
  );
}
