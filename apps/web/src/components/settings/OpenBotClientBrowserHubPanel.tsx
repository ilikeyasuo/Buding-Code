import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotClientBrowserIssuedToken,
  OpenBotClientBrowserSession,
  OpenBotClientBrowserTab,
  OpenBotClientBrowserTokenRecord,
} from "@t3tools/contracts/openbotClientBrowser";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  KeyRoundIcon,
  MonitorIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

function normalizeNavUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function OpenBotClientBrowserHubPanel({
  environmentId,
  agentId = "user",
  agentName = "Operator",
  compact = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotClientBrowser({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientBrowserAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotClientBrowserAction);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openUrls, setOpenUrls] = useState<Record<string, string>>({});
  const [navUrls, setNavUrls] = useState<Record<string, string>>({});
  const [tokens, setTokens] = useState<readonly OpenBotClientBrowserTokenRecord[]>([]);
  const [tokenLabel, setTokenLabel] = useState("");
  const [issuedToken, setIssuedToken] = useState<OpenBotClientBrowserIssuedToken | null>(null);
  const { copyToClipboard: copyToken, isCopied: tokenCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Connection token copied` }),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch issued Chrome extension connection tokens when the panel mounts or environment changes.
  useEffect(() => {
    if (!canManage) return;
    let active = true;
    void runAction({
      environmentId,
      input: { _tag: "listTokens" },
    }).then((result) => {
      if (!active) return;
      if (result._tag === "Success" && result.value._tag === "tokens") {
        setTokens(result.value.tokens);
      }
    });
    return () => {
      active = false;
    };
  }, [canManage, environmentId, runAction]);

  const handleIssueToken = async () => {
    if (!canManage || busyKey !== null) return;
    setBusyKey("issueToken");
    const trimmedLabel = tokenLabel.trim();
    const result = await runAction({
      environmentId,
      input: {
        _tag: "issueToken",
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
      },
    });
    setBusyKey(null);
    if (result._tag === "Success" && result.value._tag === "issuedToken") {
      setIssuedToken(result.value.token);
      setTokens(result.value.tokens);
      setTokenLabel("");
      toastManager.add({ type: "success", title: gt`Connection token generated` });
    }
  };

  const handleRevokeToken = async (record: OpenBotClientBrowserTokenRecord) => {
    if (!canManage || busyKey !== null) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Revoke connection token "${{ label: record.label || record.tokenId }}"?`,
        {
          variant: "destructive",
        },
      ),
    );
    if (!confirmed) return;
    setBusyKey(`revoke:${record.tokenId}`);
    const result = await runAction({
      environmentId,
      input: { _tag: "revokeToken", tokenId: record.tokenId },
    });
    setBusyKey(null);
    if (result._tag === "Success" && result.value._tag === "tokenRevoked") {
      setTokens(result.value.tokens);
      setIssuedToken((prev) => (prev?.tokenId === record.tokenId ? null : prev));
      toastManager.add({ type: "info", title: gt`Connection token revoked` });
    }
  };

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const queryError = AsyncResult.isFailure(snapshotResult)
    ? formatEnvironmentQueryError(snapshotResult.cause, messages)
    : null;
  const sessions = snapshot?.sessions ?? [];
  const pendingCount = snapshot?.pendingCount ?? 0;

  const handleRefresh = async () => {
    setBusyKey("refresh");
    await runAction({
      environmentId,
      input: { _tag: "list" },
    });
    if (canManage) {
      const tokenRes = await runAction({
        environmentId,
        input: { _tag: "listTokens" },
      });
      if (tokenRes._tag === "Success" && tokenRes.value._tag === "tokens") {
        setTokens(tokenRes.value.tokens);
      }
    }
    setBusyKey(null);
  };

  const handleOpenTab = async (session: OpenBotClientBrowserSession) => {
    const url = normalizeNavUrl(openUrls[session.sessionId] ?? "");
    if (!url || !canManage) return;
    setBusyKey(`open:${session.sessionId}`);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "requestCommand",
        sessionId: session.sessionId,
        chromeKey: session.chromeKey,
        memberId: session.memberId,
        agentId,
        agentName,
        command: { kind: "open", url },
      },
    });
    setBusyKey(null);
    if (result._tag === "Success") {
      setOpenUrls((prev) => ({ ...prev, [session.sessionId]: "" }));
      toastManager.add({ type: "success", title: gt`Opened tab in client browser` });
    }
  };

  const handleNavigateTab = async (
    session: OpenBotClientBrowserSession,
    tab: OpenBotClientBrowserTab,
    options: { readonly url?: string; readonly direction?: "back" | "forward" | "reload" },
  ) => {
    if (!canManage) return;
    setBusyKey(`nav:${session.sessionId}:${tab.id}`);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "requestCommand",
        sessionId: session.sessionId,
        chromeKey: session.chromeKey,
        memberId: session.memberId,
        agentId,
        agentName,
        command: {
          kind: "navigate",
          tabId: tab.id,
          ...(options.url ? { url: options.url } : {}),
          ...(options.direction ? { direction: options.direction } : {}),
        },
      },
    });
    setBusyKey(null);
    if (result._tag === "Success" && options.url) {
      setNavUrls((prev) => ({ ...prev, [`${session.sessionId}:${tab.id}`]: "" }));
    }
  };

  const handleCloseTab = async (
    session: OpenBotClientBrowserSession,
    tab: OpenBotClientBrowserTab,
  ) => {
    if (!canManage) return;
    setBusyKey(`close:${session.sessionId}:${tab.id}`);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "requestCommand",
        sessionId: session.sessionId,
        chromeKey: session.chromeKey,
        memberId: session.memberId,
        agentId,
        agentName,
        command: { kind: "close_tab", tabId: tab.id },
      },
    });
    setBusyKey(null);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Closed client browser tab` });
    }
  };

  const handleDisconnectSession = async (session: OpenBotClientBrowserSession) => {
    if (!canManage) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect client browser session "${{ id: session.chromeKey || session.sessionId }}"?`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusyKey(`disconnect:${session.sessionId}`);
    const result = await runAction({
      environmentId,
      input: { _tag: "disconnectSession", sessionId: session.sessionId },
    });
    setBusyKey(null);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Client browser session disconnected` });
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <MonitorIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <T>Connected client browsers</T>
          <Badge size="sm" variant="secondary">
            {sessions.length}
          </Badge>
          {pendingCount > 0 ? (
            <Badge size="sm" variant="info">
              <T>
                <Var>{pendingCount}</Var> pending
              </T>
            </Badge>
          ) : null}
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busyKey !== null}
          aria-label={gt`Refresh client browsers`}
          onClick={() => void handleRefresh()}
        >
          <RefreshCwIcon className="size-3" aria-hidden />
          <T>Refresh</T>
        </Button>
      </div>

      {queryError ? (
        <p role="alert" className="text-xs text-destructive">
          {queryError}
        </p>
      ) : null}

      {sessions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No client browsers connected. Share tabs from a desktop browser or extension relay to
            let bots inspect and navigate live tabs.
          </T>
        </p>
      ) : (
        <div className={compact ? "max-h-64 space-y-2 overflow-y-auto" : "space-y-3"}>
          {sessions.map((session) => (
            <div
              key={session.sessionId}
              className="space-y-2 rounded-lg border border-border/70 p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate font-medium text-foreground">
                    {session.chromeKey || session.sessionId}
                  </span>
                  <Badge
                    size="sm"
                    variant={
                      session.status === "connected"
                        ? "success"
                        : session.status === "reconnecting"
                          ? "warning"
                          : "outline"
                    }
                  >
                    {session.status === "connected" ? (
                      <T>Connected</T>
                    ) : session.status === "reconnecting" ? (
                      <T>Reconnecting</T>
                    ) : (
                      session.status
                    )}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <T>
                      <Var>{session.tabs.length}</Var> tabs
                    </T>
                  </Badge>
                </div>
                {canManage ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busyKey !== null}
                    aria-label={gt`Disconnect session ${{ id: session.chromeKey || session.sessionId }}`}
                    onClick={() => void handleDisconnectSession(session)}
                  >
                    <UnplugIcon className="size-3" aria-hidden />
                    <T>Disconnect</T>
                  </Button>
                ) : null}
              </div>

              {canManage ? (
                <div className="flex items-center gap-1.5">
                  <Input
                    size="sm"
                    className="min-w-0 flex-1"
                    value={openUrls[session.sessionId] ?? ""}
                    disabled={busyKey !== null}
                    aria-label={gt`Open URL in client browser`}
                    placeholder={gt`Open URL in new tab (https://…)`}
                    onChange={(event) =>
                      setOpenUrls((prev) => ({
                        ...prev,
                        [session.sessionId]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleOpenTab(session);
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busyKey !== null || !(openUrls[session.sessionId] ?? "").trim()}
                    onClick={() => void handleOpenTab(session)}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Open tab</T>
                  </Button>
                </div>
              ) : null}

              {session.tabs.length === 0 ? (
                <p className="text-2xs text-muted-foreground">
                  <T>No shared tabs reported by this client browser.</T>
                </p>
              ) : (
                <div className="space-y-1.5">
                  {session.tabs.map((tab) => {
                    const tabKey = `${session.sessionId}:${tab.id}`;
                    const navDraft = navUrls[tabKey] ?? "";
                    return (
                      <div
                        key={tab.id}
                        className="space-y-1.5 rounded-md border border-border/50 bg-muted/20 px-2.5 py-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">
                                {tab.title || tab.url}
                              </span>
                              {tab.active ? (
                                <Badge size="sm" variant="info">
                                  <T>Active</T>
                                </Badge>
                              ) : null}
                            </div>
                            <div className="truncate font-mono text-2xs text-muted-foreground">
                              {tab.url}
                            </div>
                          </div>
                          {canManage ? (
                            <div className="flex shrink-0 items-center gap-0.5">
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={busyKey !== null}
                                aria-label={gt`Navigate back`}
                                title={gt`Back`}
                                onClick={() =>
                                  void handleNavigateTab(session, tab, { direction: "back" })
                                }
                              >
                                <ArrowLeftIcon aria-hidden />
                              </Button>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={busyKey !== null}
                                aria-label={gt`Navigate forward`}
                                title={gt`Forward`}
                                onClick={() =>
                                  void handleNavigateTab(session, tab, { direction: "forward" })
                                }
                              >
                                <ArrowRightIcon aria-hidden />
                              </Button>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={busyKey !== null}
                                aria-label={gt`Reload tab`}
                                title={gt`Reload`}
                                onClick={() =>
                                  void handleNavigateTab(session, tab, { direction: "reload" })
                                }
                              >
                                <RefreshCwIcon aria-hidden />
                              </Button>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-destructive"
                                disabled={busyKey !== null}
                                aria-label={gt`Close tab`}
                                title={gt`Close tab`}
                                onClick={() => void handleCloseTab(session, tab)}
                              >
                                <XIcon aria-hidden />
                              </Button>
                            </div>
                          ) : null}
                        </div>

                        {canManage && !compact ? (
                          <div className="flex items-center gap-1.5">
                            <Input
                              size="sm"
                              className="min-w-0 flex-1"
                              value={navDraft}
                              disabled={busyKey !== null}
                              aria-label={gt`Navigate tab ${{ tab: tab.title || tab.id }} to URL`}
                              placeholder={gt`Navigate tab to URL…`}
                              onChange={(event) =>
                                setNavUrls((prev) => ({ ...prev, [tabKey]: event.target.value }))
                              }
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && navDraft.trim()) {
                                  event.preventDefault();
                                  void handleNavigateTab(session, tab, {
                                    url: normalizeNavUrl(navDraft),
                                  });
                                }
                              }}
                            />
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busyKey !== null || !navDraft.trim()}
                              onClick={() =>
                                void handleNavigateTab(session, tab, {
                                  url: normalizeNavUrl(navDraft),
                                })
                              }
                            >
                              <ExternalLinkIcon className="size-3" aria-hidden />
                              <T>Go</T>
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {canManage ? (
        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/15 p-2.5">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <T>Chrome extension connection tokens</T>
            <Badge size="sm" variant="secondary">
              {tokens.length}
            </Badge>
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              size="sm"
              className="min-w-0 flex-1"
              value={tokenLabel}
              disabled={busyKey !== null}
              aria-label={gt`Connection token label`}
              placeholder={gt`Token label (optional, e.g. Work Chrome)`}
              onChange={(event) => setTokenLabel(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleIssueToken();
                }
              }}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busyKey !== null}
              onClick={() => void handleIssueToken()}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Generate token</T>
            </Button>
          </div>

          {issuedToken ? (
            <div className="space-y-1.5 rounded-md border border-warning/40 bg-warning/10 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  <T>New connection token (shown once)</T>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => copyToken(issuedToken.token, undefined)}
                >
                  {tokenCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                  {tokenCopied ? <T>Copied</T> : <T>Copy token</T>}
                </Button>
              </div>
              <code className="block break-all rounded bg-background/80 px-2 py-1 font-mono text-2xs text-foreground select-all">
                {issuedToken.token}
              </code>
            </div>
          ) : null}

          {tokens.length > 0 ? (
            <ul className="divide-y divide-border/50 rounded-md border border-border/60 bg-background/70">
              {tokens.map((record) => (
                <li
                  key={record.tokenId}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">
                      {record.label || record.tokenId}
                    </div>
                    <div className="font-mono text-2xs text-muted-foreground">
                      {record.lastUsedAt ? (
                        <T>
                          Last used: <Var>{new Date(record.lastUsedAt).toLocaleString()}</Var>
                        </T>
                      ) : (
                        <T>Never used</T>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busyKey !== null}
                    aria-label={gt`Revoke token ${{ label: record.label || record.tokenId }}`}
                    onClick={() => void handleRevokeToken(record)}
                  >
                    <Trash2Icon className="size-3" aria-hidden />
                    <T>Revoke</T>
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
