import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  OPENBOT_MCP_ACCESS_ACTIONS,
  type EnvironmentId,
  type OpenBotMcpAccessConnection,
  type OpenBotMcpAccessPermissionAction,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CopyIcon,
  KeyRoundIcon,
  Link2Icon,
  PlusIcon,
  ServerIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsSection } from "./settingsLayout";

interface CreatedKeyBanner {
  readonly name: string;
  readonly connection: OpenBotMcpAccessConnection | null;
  readonly config: string | null;
}

const DEFAULT_ACTIONS: readonly OpenBotMcpAccessPermissionAction[] = ["tasks"];

function formatActionLabel(
  action: OpenBotMcpAccessPermissionAction,
  gt: ReturnType<typeof useGT>,
): string {
  switch (action) {
    case "tasks":
      return gt`Tasks`;
    case "control":
      return gt`Control`;
    case "files":
      return gt`Files`;
    case "publish":
      return gt`Publish`;
    case "delegate":
      return gt`Delegate`;
    case "routines":
      return gt`Routines`;
    case "workflows":
      return gt`Workflows`;
    case "chats":
      return gt`Chats`;
    case "memory":
      return gt`Memory`;
    case "channels":
      return gt`Channels`;
    case "agents":
      return gt`Agents`;
    case "library":
      return gt`Library`;
    case "tables":
      return gt`Tables`;
    case "dashboard":
      return gt`Dashboard`;
    case "crm":
      return gt`CRM`;
    case "admin":
      return gt`Admin`;
  }
}

export function OpenBotMcpAccessSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const stateResult = useAtomValue(
    serverEnvironment.openbotMcpAccess({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotMcpAccessAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotMcpAccessAction);

  const [busy, setBusy] = useState(false);
  const [publicOriginDraft, setPublicOriginDraft] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [selectedActions, setSelectedActions] =
    useState<readonly OpenBotMcpAccessPermissionAction[]>(DEFAULT_ACTIONS);
  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [selectedResourceIds, setSelectedResourceIds] = useState<readonly string[]>([]);
  const [redirectUriDraft, setRedirectUriDraft] = useState("");
  const [remoteKeyDraft, setRemoteKeyDraft] = useState(false);
  const [createdKey, setCreatedKey] = useState<CreatedKeyBanner | null>(null);
  const [inviteGrantName, setInviteGrantName] = useState("");
  const [createdInvite, setCreatedInvite] = useState<string | null>(null);
  const [redeemToken, setRedeemToken] = useState("");
  const [redeemName, setRedeemName] = useState("");
  const [deepLinkInviteUrl, setDeepLinkInviteUrl] = useState<string | null>(null);
  const [deepLinkMcpAuth, setDeepLinkMcpAuth] = useState<{
    readonly code: string;
    readonly state: string;
    readonly url: string;
    readonly forwarded: boolean;
  } | null>(null);

  const applyPendingInvite = useEffectEvent((inviteUrl: string, token: string) => {
    setRedeemToken(inviteUrl || token);
    setDeepLinkInviteUrl(inviteUrl || token);
  });

  const applyPendingMcpAuth = useEffectEvent((code: string, state: string, url: string) => {
    const forward = window.desktopBridge?.receiveProviderAuthCallback;
    if (forward) {
      void forward(url)
        .then(() => {
          setDeepLinkMcpAuth({ code, state, url, forwarded: true });
          toastManager.add({
            type: "success",
            title: gt`Completed MCP OAuth callback`,
          });
        })
        .catch(() => {
          setDeepLinkMcpAuth({ code, state, url, forwarded: false });
        });
      return;
    }
    setDeepLinkMcpAuth({ code, state, url, forwarded: false });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to queued openbot://mcp-invite and openbot://mcp-auth deep links from the external OS deep-link store.
  useEffect(() => {
    const unsubInvite = subscribeOpenBotDeepLink("mcp-invite", (entry) => {
      applyPendingInvite(entry.url, entry.token);
    });
    const unsubMcpAuth = subscribeOpenBotDeepLink("mcp-auth", (entry) => {
      applyPendingMcpAuth(entry.code, entry.state, entry.url);
    });
    return () => {
      unsubInvite();
      unsubMcpAuth();
    };
  }, []);

  const { copyToClipboard } = useCopyToClipboard<string>({
    target: {
      target: "MCP access credential",
      unavailableMessage: msg("Clipboard API is unavailable."),
      failureMessage: msg("Failed to copy value to the clipboard."),
    },
    onCopy: (label) => {
      toastManager.add({ type: "success", title: gt`Copied ${{ label }}` });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy to clipboard`,
        description: thrownErrorMessage(error, messages),
      });
    },
  });

  const renderSection = (content: React.ReactNode) => (
    <SettingsSection
      id="mcp-access"
      title={gt`MCP Access`}
      description={
        <T>
          Expose this environment over a Streamable HTTP MCP endpoint with scoped API keys and
          linked peer servers.
        </T>
      }
    >
      <div className="space-y-3 p-4">
        {deepLinkMcpAuth ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                {deepLinkMcpAuth.forwarded ? (
                  <T>MCP OAuth authorization forwarded</T>
                ) : (
                  <T>MCP OAuth callback received</T>
                )}
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {`${deepLinkMcpAuth.state} · ${deepLinkMcpAuth.code}`}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => copyToClipboard(deepLinkMcpAuth.code, gt`OAuth code`)}
              >
                <CopyIcon className="size-3.5" />
                <T>Copy code</T>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Dismiss OAuth callback banner`}
                onClick={() => setDeepLinkMcpAuth(null)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}
        {deepLinkInviteUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                <T>MCP server invite ready to redeem</T>
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {deepLinkInviteUrl}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {canManage ? (
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void runAction({
                      environmentId,
                      input: {
                        _tag: "redeemInvite",
                        invite: deepLinkInviteUrl,
                        ...(redeemName.trim() ? { name: redeemName.trim() } : {}),
                      },
                    }).then((res) => {
                      setBusy(false);
                      if (res._tag === "Success") {
                        setRedeemToken("");
                        setRedeemName("");
                        setDeepLinkInviteUrl(null);
                        toastManager.add({ type: "success", title: gt`Linked MCP server added` });
                      }
                    });
                  }}
                >
                  <Link2Icon className="size-3.5" />
                  <T>Redeem invite</T>
                </Button>
              ) : (
                <Badge size="sm" variant="outline">
                  <T>Read-only</T>
                </Badge>
              )}
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Dismiss invite banner`}
                onClick={() => setDeepLinkInviteUrl(null)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}
        {content}
      </div>
    </SettingsSection>
  );

  if (AsyncResult.isFailure(stateResult)) {
    return renderSection(
      <p role="alert" className="text-sm text-destructive">
        {formatEnvironmentQueryError(stateResult.cause, messages) ??
          gt`Could not load MCP Access status.`}
      </p>,
    );
  }

  const state = AsyncResult.getOrElse(stateResult, () => null);
  if (!state) {
    return renderSection(
      <p className="text-sm text-muted-foreground">
        <T>Loading MCP Access status...</T>
      </p>,
    );
  }

  const availableActions = state.actions.length > 0 ? state.actions : OPENBOT_MCP_ACCESS_ACTIONS;
  const localGrants = state.grants.filter((grant) => !grant.remote);
  const effectiveInviteGrantName =
    inviteGrantName && localGrants.some((grant) => grant.name === inviteGrantName)
      ? inviteGrantName
      : (localGrants[0]?.name ?? "");
  const originValue = publicOriginDraft ?? state.publicOrigin ?? "";
  const originDirty =
    publicOriginDraft !== null && publicOriginDraft !== (state.publicOrigin ?? "");
  const normalizedPublicOrigin = state.publicOrigin
    ? state.publicOrigin.replace(/\/+$/u, "")
    : null;
  const oauthDiscoveryUrl = normalizedPublicOrigin
    ? `${normalizedPublicOrigin}/openbot-mcp/.well-known/oauth-authorization-server`
    : state.endpointUrl
      ? `${state.endpointUrl.replace(/\/mcp\/?$/u, "").replace(/\/+$/u, "")}/.well-known/oauth-authorization-server`
      : null;
  const oauthAuthorizeUrl = normalizedPublicOrigin
    ? `${normalizedPublicOrigin}/openbot-mcp/oauth/authorize`
    : state.endpointUrl
      ? `${state.endpointUrl.replace(/\/mcp\/?$/u, "").replace(/\/+$/u, "")}/oauth/authorize`
      : null;

  const toggleActionSelection = (action: OpenBotMcpAccessPermissionAction, checked: boolean) => {
    setSelectedActions((prev) => {
      if (checked) {
        return prev.includes(action) ? prev : [...prev, action];
      }
      return prev.filter((item) => item !== action);
    });
  };

  const toggleAgentSelection = (agentId: string, checked: boolean) => {
    setSelectedAgentIds((prev) => {
      if (checked) {
        return prev.includes(agentId) ? prev : [...prev, agentId];
      }
      return prev.filter((item) => item !== agentId);
    });
  };

  const toggleResourceSelection = (resourceId: string, checked: boolean) => {
    setSelectedResourceIds((prev) => {
      if (checked) {
        return prev.includes(resourceId) ? prev : [...prev, resourceId];
      }
      return prev.filter((item) => item !== resourceId);
    });
  };

  const notifyActionFailure = (
    cause: Parameters<typeof formatEnvironmentQueryError>[0],
    fallback: string,
  ) => {
    toastManager.add({
      type: "error",
      title: fallback,
      description: formatEnvironmentQueryError(cause, messages) ?? undefined,
    });
  };

  const handleToggleEnabled = async (enabled: boolean) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "setEnabled", enabled },
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({
        type: "success",
        title: enabled ? gt`MCP Access enabled` : gt`MCP Access disabled`,
      });
    } else {
      notifyActionFailure(res.cause, gt`Could not update MCP Access`);
    }
  };

  const handleSaveOrigin = async () => {
    setBusy(true);
    const trimmed = originValue.trim();
    const res = await runAction({
      environmentId,
      input: {
        _tag: "setEnabled",
        enabled: state.enabled,
        publicOrigin: trimmed.length > 0 ? trimmed : null,
      },
    });
    setBusy(false);
    if (res._tag === "Success") {
      setPublicOriginDraft(null);
      toastManager.add({ type: "success", title: gt`Public origin saved` });
    } else {
      notifyActionFailure(res.cause, gt`Could not save public origin`);
    }
  };

  const handleCreateKey = async () => {
    const trimmedName = keyName.trim();
    if (!trimmedName || selectedActions.length === 0 || selectedAgentIds.length === 0) return;
    const trimmedRedirect = redirectUriDraft.trim();
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "createKey",
        name: trimmedName,
        agentIds: [...selectedAgentIds],
        actions: [...selectedActions],
        ...(selectedResourceIds.length > 0 ? { resourceIds: [...selectedResourceIds] } : {}),
        ...(trimmedRedirect.length > 0 ? { redirectUri: trimmedRedirect } : {}),
        ...(remoteKeyDraft ? { remoteKey: true } : {}),
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "keyCreated") {
      setCreatedKey({
        name: trimmedName,
        connection: res.value.connection,
        config: res.value.config,
      });
      setKeyName("");
      setSelectedActions(DEFAULT_ACTIONS);
      setSelectedAgentIds([]);
      setSelectedResourceIds([]);
      setRedirectUriDraft("");
      setRemoteKeyDraft(false);
      toastManager.add({
        type: "success",
        title: gt`API key ${{ name: trimmedName }} created`,
      });
    } else if (res._tag === "Failure") {
      notifyActionFailure(res.cause, gt`Could not create API key`);
    }
  };

  const handleRevokeKey = async (name: string) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "revokeKey", name },
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Revoked key ${{ name }}` });
    } else {
      notifyActionFailure(res.cause, gt`Could not revoke API key`);
    }
  };

  const handleCreateInvite = async () => {
    const trimmedName = effectiveInviteGrantName.trim();
    if (!trimmedName) return;
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "createInvite", name: trimmedName },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "inviteCreated") {
      setCreatedInvite(res.value.invite);
      toastManager.add({ type: "success", title: gt`Server link invite created` });
    } else if (res._tag === "Failure") {
      notifyActionFailure(res.cause, gt`Could not create server link invite`);
    }
  };

  const handleRedeemInvite = async () => {
    const trimmedInvite = redeemToken.trim();
    if (!trimmedInvite) return;
    const trimmedName = redeemName.trim();
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "redeemInvite",
        invite: trimmedInvite,
        ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "inviteRedeemed") {
      setRedeemToken("");
      setRedeemName("");
      toastManager.add({
        type: "success",
        title: gt`Linked server ${{ name: res.value.serverName }}`,
      });
    } else if (res._tag === "Failure") {
      notifyActionFailure(res.cause, gt`Could not redeem server invite`);
    }
  };

  const handleToggleLink = async (peerHostId: string, peerName: string, enabled: boolean) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "toggleServerLink", peerHostId, peerName, enabled },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      notifyActionFailure(res.cause, gt`Could not update linked server`);
    }
  };

  const handleRemoveLink = async (peerHostId: string, peerName: string) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "removeServerLink", peerHostId },
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Removed linked server ${{ name: peerName }}` });
    } else {
      notifyActionFailure(res.cause, gt`Could not remove linked server`);
    }
  };

  return renderSection(
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ServerIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium text-foreground">
            <T>Enable Streamable HTTP MCP Server</T>
          </span>
          <Badge variant={state.running ? "success" : "outline"}>
            {state.running ? <T>Running</T> : <T>Stopped</T>}
          </Badge>
          {state.hostId ? (
            <Badge variant="outline">
              <Var>{state.hostId}</Var>
            </Badge>
          ) : null}
        </div>
        <Switch
          checked={state.enabled}
          disabled={busy || !canManage}
          aria-label={gt`Enable Streamable HTTP MCP Server`}
          onCheckedChange={(checked) => {
            void handleToggleEnabled(checked);
          }}
        />
      </div>

      {state.endpointUrl || oauthDiscoveryUrl ? (
        <div className="space-y-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
          {state.endpointUrl ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-xs font-medium text-muted-foreground">
                  <T>Endpoint URL</T>
                </p>
                <p className="truncate font-mono text-xs text-foreground">{state.endpointUrl}</p>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  if (state.endpointUrl) {
                    copyToClipboard(state.endpointUrl, gt`Endpoint URL`);
                  }
                }}
              >
                <CopyIcon className="size-3.5" />
                <T>Copy</T>
              </Button>
            </div>
          ) : null}
          {oauthDiscoveryUrl ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-xs font-medium text-muted-foreground">
                  <T>OAuth metadata URL</T>
                </p>
                <p className="truncate font-mono text-xs text-foreground">{oauthDiscoveryUrl}</p>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => copyToClipboard(oauthDiscoveryUrl, gt`OAuth metadata URL`)}
              >
                <CopyIcon className="size-3.5" />
                <T>Copy</T>
              </Button>
            </div>
          ) : null}
          {oauthAuthorizeUrl ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-xs font-medium text-muted-foreground">
                  <T>OAuth authorize endpoint &amp; desktop callback</T>
                </p>
                <p className="truncate font-mono text-xs text-foreground">{oauthAuthorizeUrl}</p>
                <p className="font-mono text-2xs text-muted-foreground">openbot://mcp-auth</p>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => copyToClipboard("openbot://mcp-auth", gt`OAuth redirect URI`)}
              >
                <CopyIcon className="size-3.5" />
                <T>Copy callback</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
          <p className="text-xs text-muted-foreground">
            <T>API keys</T>
          </p>
          <p className="text-sm font-semibold text-foreground">{state.usage.totalGrants}</p>
        </div>
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
          <p className="text-xs text-muted-foreground">
            <T>Active runs</T>
          </p>
          <p className="text-sm font-semibold text-foreground">{state.usage.activeRuns}</p>
        </div>
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
          <p className="text-xs text-muted-foreground">
            <T>Runs / hour</T>
          </p>
          <p className="text-sm font-semibold text-foreground">{state.usage.runsLastHour}</p>
        </div>
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
          <p className="text-xs text-muted-foreground">
            <T>Usage cost</T>
          </p>
          <p className="text-sm font-semibold text-foreground">
            ${state.usage.totalCostUsd.toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
          <p className="text-xs text-muted-foreground">
            <T>Linked servers</T>
          </p>
          <p className="text-sm font-semibold text-foreground">{state.usage.linkedServers}</p>
        </div>
      </div>

      <div className="space-y-1.5 rounded-lg border border-border/70 p-3">
        <p className="text-xs font-medium text-foreground">
          <T>Public HTTPS origin (optional)</T>
        </p>
        <p className="text-xs text-muted-foreground">
          <T>Required when generating remote server link invites.</T>
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <div className="min-w-52 flex-1">
            <Input
              size="compact"
              font="mono"
              value={originValue}
              disabled={busy || !canManage}
              placeholder={gt`https://example.com`}
              aria-label={gt`Public HTTPS origin`}
              onValueChange={(value) => setPublicOriginDraft(value)}
            />
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage || !originDirty}
            onClick={() => {
              void handleSaveOrigin();
            }}
          >
            <T>Save origin</T>
          </Button>
        </div>
      </div>

      <div className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center gap-1.5">
          <KeyRoundIcon className="size-3.5 text-muted-foreground" />
          <h3 className="text-xs font-semibold text-foreground">
            <T>API Keys</T>
          </h3>
        </div>

        <div className="space-y-2.5 rounded-lg border border-border/70 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-44 flex-1">
              <Input
                size="compact"
                value={keyName}
                disabled={busy || !canManage}
                placeholder={gt`Key name (letters, numbers, hyphens)`}
                aria-label={gt`New API key name`}
                onValueChange={(value) => setKeyName(value)}
              />
            </div>
            <Button
              size="xs"
              variant="default"
              disabled={
                busy ||
                !canManage ||
                keyName.trim().length === 0 ||
                selectedActions.length === 0 ||
                selectedAgentIds.length === 0
              }
              onClick={() => {
                void handleCreateKey();
              }}
            >
              <PlusIcon className="size-3.5" />
              <T>Create key</T>
            </Button>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              <T>Permitted actions</T>
            </p>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {availableActions.map((action) => {
                const checked = selectedActions.includes(action);
                return (
                  <label
                    key={action}
                    className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs text-foreground"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={busy || !canManage}
                      onCheckedChange={(next) => toggleActionSelection(action, next === true)}
                    />
                    <span className="truncate">{formatActionLabel(action, gt)}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-muted-foreground">
                <T>Authorized bots (select at least one; empty grants access to 0 bots)</T>
              </p>
              {state.agents.length > 0 ? (
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy || !canManage}
                    onClick={() => setSelectedAgentIds(state.agents.map((agent) => agent.id))}
                  >
                    <T>Select all</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy || !canManage || selectedAgentIds.length === 0}
                    onClick={() => setSelectedAgentIds([])}
                  >
                    <T>Clear</T>
                  </Button>
                </div>
              ) : null}
            </div>
            {state.agents.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No eligible bots available on this environment yet.</T>
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {state.agents.map((agent) => {
                  const checked = selectedAgentIds.includes(agent.id);
                  return (
                    <label
                      key={agent.id}
                      className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border/60 px-2 py-1 text-xs text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={busy || !canManage}
                        onCheckedChange={(next) => toggleAgentSelection(agent.id, next === true)}
                      />
                      <span>{agent.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {state.resources.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                  <T>Resource scope (optional)</T>
                </p>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy || !canManage}
                    onClick={() =>
                      setSelectedResourceIds(state.resources.map((resource) => resource.id))
                    }
                  >
                    <T>Select all</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy || !canManage || selectedResourceIds.length === 0}
                    onClick={() => setSelectedResourceIds([])}
                  >
                    <T>Clear</T>
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {state.resources.map((resource) => {
                  const checked = selectedResourceIds.includes(resource.id);
                  return (
                    <label
                      key={resource.id}
                      className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border/60 px-2 py-1 text-xs text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={busy || !canManage}
                        onCheckedChange={(next) =>
                          toggleResourceSelection(resource.id, next === true)
                        }
                      />
                      <span>{resource.name}</span>
                      <Badge size="sm" variant="outline">
                        {resource.action}
                      </Badge>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="grid gap-2 border-t border-border/60 pt-2 sm:grid-cols-2">
            <Input
              size="compact"
              font="mono"
              value={redirectUriDraft}
              disabled={busy || !canManage}
              placeholder={gt`OAuth redirect URI (optional, e.g. openbot://mcp-auth)`}
              aria-label={gt`OAuth redirect URI`}
              onValueChange={(value) => setRedirectUriDraft(value)}
            />
            <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-xs text-foreground">
              <Checkbox
                checked={remoteKeyDraft}
                disabled={busy || !canManage}
                onCheckedChange={(next) => setRemoteKeyDraft(next === true)}
              />
              <span>
                <T>Remote MCP key (for HTTPS / relay clients)</T>
              </span>
            </label>
          </div>
        </div>

        {createdKey ? (
          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-foreground">
                  <T>
                    New API key created: <Var>{createdKey.name}</Var>
                  </T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>Copy and store this key now. The full secret is only shown once.</T>
                </p>
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Dismiss key secret`}
                onClick={() => setCreatedKey(null)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
            {createdKey.connection ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5">
                  <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">
                    {createdKey.connection.apiKey}
                  </code>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (createdKey.connection) {
                        copyToClipboard(createdKey.connection.apiKey, gt`API key`);
                      }
                    }}
                  >
                    <CopyIcon className="size-3.5" />
                    <T>Copy key</T>
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate font-mono">{createdKey.connection.url}</span>
                  {createdKey.config ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        if (createdKey.config) {
                          copyToClipboard(createdKey.config, gt`MCP config`);
                        }
                      }}
                    >
                      <CopyIcon className="size-3.5" />
                      <T>Copy client config</T>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {state.grants.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No API keys yet. Create a key above to connect external MCP clients.</T>
          </p>
        ) : (
          <div className="space-y-2">
            {state.grants.map((grant) => (
              <div
                key={grant.name}
                className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground">{grant.name}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                      {grant.keyPreview}
                    </code>
                    {grant.remote ? (
                      <Badge size="sm" variant="info">
                        <T>Remote</T>
                      </Badge>
                    ) : null}
                    {grant.oauth ? (
                      <Badge size="sm" variant="secondary">
                        <T>OAuth</T>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {grant.actions.map((action) => (
                      <Badge key={action} size="sm" variant="outline">
                        <Var>{formatActionLabel(action, gt)}</Var>
                      </Badge>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {grant.agentIds.length > 0 ? (
                      <T>
                        <Var>{grant.agentIds.length}</Var> authorized bots · <Var>{grant.used}</Var>
                        /<Var>{grant.runsPerHour}</Var> runs/hr
                      </T>
                    ) : (
                      <T>
                        0 authorized bots · <Var>{grant.used}</Var>/<Var>{grant.runsPerHour}</Var>{" "}
                        runs/hr
                      </T>
                    )}
                    {grant.resourceIds.length > 0 ? (
                      <>
                        {" · "}
                        <T>
                          <Var>{grant.resourceIds.length}</Var> scoped resources
                        </T>
                      </>
                    ) : null}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canManage}
                  onClick={() => {
                    void handleRevokeKey(grant.name);
                  }}
                >
                  <Trash2Icon className="size-3.5" />
                  <T>Revoke</T>
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center gap-1.5">
          <Link2Icon className="size-3.5 text-muted-foreground" />
          <h3 className="text-xs font-semibold text-foreground">
            <T>Server Links &amp; Invites</T>
          </h3>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2 rounded-lg border border-border/70 p-3">
            <p className="text-xs font-medium text-foreground">
              <T>Create invite</T>
            </p>
            <p className="text-xs text-muted-foreground">
              <T>Choose an existing local API key grant to share a server link invite.</T>
            </p>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                {localGrants.length > 0 ? (
                  <Select
                    value={effectiveInviteGrantName}
                    onValueChange={(value) => {
                      if (value !== null) setInviteGrantName(value);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      disabled={busy || !canManage}
                      aria-label={gt`Local grant for server invite`}
                    >
                      <SelectValue placeholder={gt`Select local grant`} />
                    </SelectTrigger>
                    <SelectPopup>
                      {localGrants.map((grant) => (
                        <SelectItem key={grant.name} value={grant.name}>
                          {grant.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <T>Create a local API key above before creating an invite.</T>
                  </p>
                )}
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  busy ||
                  !canManage ||
                  !state.enabled ||
                  !state.publicOrigin ||
                  effectiveInviteGrantName.length === 0
                }
                onClick={() => {
                  void handleCreateInvite();
                }}
              >
                <T>Create</T>
              </Button>
            </div>
            {!state.enabled || !state.publicOrigin ? (
              <p className="text-xs text-muted-foreground">
                <T>Enable MCP Access and set a public HTTPS origin first.</T>
              </p>
            ) : null}
          </div>

          <div className="space-y-2 rounded-lg border border-border/70 p-3">
            <p className="text-xs font-medium text-foreground">
              <T>Redeem invite</T>
            </p>
            <p className="text-xs text-muted-foreground">
              <T>Paste an invite link from another host to add it as a linked MCP server.</T>
            </p>
            <div className="space-y-1.5">
              <Input
                size="compact"
                font="mono"
                value={redeemToken}
                disabled={busy || !canManage}
                placeholder={gt`Paste invite link or token`}
                aria-label={gt`Invite token`}
                onValueChange={(value) => setRedeemToken(value)}
              />
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    size="compact"
                    value={redeemName}
                    disabled={busy || !canManage}
                    placeholder={gt`Optional server name`}
                    aria-label={gt`Optional linked server name`}
                    onValueChange={(value) => setRedeemName(value)}
                  />
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canManage || redeemToken.trim().length === 0}
                  onClick={() => {
                    void handleRedeemInvite();
                  }}
                >
                  <T>Redeem</T>
                </Button>
              </div>
            </div>
          </div>
        </div>

        {createdInvite ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                <T>Server link invite ready</T>
              </p>
              <code className="block break-all font-mono text-xs text-muted-foreground">
                {createdInvite}
              </code>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => copyToClipboard(createdInvite, gt`server invite`)}
              >
                <CopyIcon className="size-3.5" />
                <T>Copy</T>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Dismiss invite`}
                onClick={() => setCreatedInvite(null)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}

        {state.links.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No linked servers configured yet.</T>
          </p>
        ) : (
          <div className="space-y-1.5">
            {state.links.map((link) => (
              <div
                key={link.hostId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground">{link.name}</span>
                    <Badge size="sm" variant={link.enabled ? "success" : "outline"}>
                      {link.enabled ? <T>Enabled</T> : <T>Paused</T>}
                    </Badge>
                  </div>
                  <p className="truncate font-mono text-xs text-muted-foreground">{link.hostId}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={link.enabled}
                    disabled={busy || !canManage}
                    aria-label={gt`Toggle linked server ${{ name: link.name }}`}
                    onCheckedChange={(enabled) => {
                      void handleToggleLink(link.hostId, link.name, enabled);
                    }}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || !canManage}
                    onClick={() => {
                      void handleRemoveLink(link.hostId, link.name);
                    }}
                  >
                    <Trash2Icon className="size-3.5" />
                    <T>Remove</T>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>,
  );
}
