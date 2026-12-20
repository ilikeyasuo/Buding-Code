import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotClientBrowserSession,
  OpenBotClientBrowserTab,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MonitorIcon,
  PlusIcon,
  RefreshCwIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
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
                  <Badge size="sm" variant={session.status === "connected" ? "success" : "warning"}>
                    {session.status === "connected" ? <T>Connected</T> : <T>Reconnecting</T>}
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
    </div>
  );
}
