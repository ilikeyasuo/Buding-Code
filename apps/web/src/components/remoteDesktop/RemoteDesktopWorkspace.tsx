import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotRemoteDesktopSession } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  DownloadIcon,
  LaptopIcon,
  MonitorIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

import { isElectron } from "../../env";
import { cn, isMacPlatform } from "../../lib/utils";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useIsClientHostEnvironment } from "../../state/clientHostEnvironment";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

interface RemoteDesktopUiState {
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
}

const useRemoteDesktopUiStore = create<RemoteDesktopUiState>(() => ({
  environmentId: null,
  visible: false,
}));

/** Opens (or resumes) the fullscreen Remote Desktop workspace for an environment. */
export function openRemoteDesktopWorkspace(environmentId: EnvironmentId) {
  useRemoteDesktopUiStore.setState({ environmentId, visible: true });
}

function hideRemoteDesktopWorkspace() {
  useRemoteDesktopUiStore.setState((current) => ({ ...current, visible: false }));
}

function clearRemoteDesktopWorkspace() {
  useRemoteDesktopUiStore.setState({ environmentId: null, visible: false });
}

/** OpenBot-style 1-click header button with a live dot whenever a remote session is active. */
export function RemoteDesktopHeaderButton({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const live = useAtomValue(serverEnvironment.openbotExtensions({ environmentId, input: {} }));
  const visibleEnvId = useRemoteDesktopUiStore((state) =>
    state.visible ? state.environmentId : null,
  );
  if (!canManage || !AsyncResult.isSuccess(live)) return null;
  const rd = live.value.remoteDesktop;
  const active = rd.running || (rd.sessions?.length ?? 0) > 0;
  const expanded = visibleEnvId === environmentId;
  const label = active ? gt`Resume remote desktop` : gt`Open remote desktop`;

  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-expanded={expanded}
          className="relative shrink-0 [-webkit-app-region:no-drag]"
          onClick={() => openRemoteDesktopWorkspace(environmentId)}
        >
          <MonitorIcon className="size-3.5" aria-hidden />
          {active ? (
            <span
              aria-hidden
              className="absolute top-1 right-1 size-1.5 rounded-full bg-success ring-2 ring-background"
            />
          ) : null}
        </Button>
      }
    />
  );
}

/** Mounted once at the app root so Settings or any conversation header can open Remote Desktop. */
export function RemoteDesktopWorkspaceHost() {
  const environmentId = useRemoteDesktopUiStore((state) => state.environmentId);
  const visible = useRemoteDesktopUiStore((state) => state.visible);
  if (!environmentId || !visible) return null;
  return <RemoteDesktopWorkspaceOverlay key={environmentId} environmentId={environmentId} />;
}

type ViewerState = "idle" | "connecting" | "connected" | "error";

function isViewerStateMessage(data: unknown): data is {
  readonly source: "openbot-moonlight";
  readonly type: "viewer-state";
  readonly sessionId: string;
  readonly state: "connecting" | "connected" | "error";
  readonly message?: string;
} {
  if (!data || typeof data !== "object") return false;
  const record = data as Record<string, unknown>;
  return (
    record.source === "openbot-moonlight" &&
    record.type === "viewer-state" &&
    typeof record.sessionId === "string" &&
    (record.state === "connecting" || record.state === "connected" || record.state === "error")
  );
}

function RemoteDesktopWorkspaceOverlay({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const environments = useOpenBotEnvironments();
  const isLocalHost = useIsClientHostEnvironment(environmentId);
  const currentEnv = environments.find((env) => env.environmentId === environmentId) ?? null;
  const targetLabel = currentEnv?.label ?? gt`Current machine`;
  const live = useAtomValue(serverEnvironment.openbotExtensions({ environmentId, input: {} }));
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  const [connecting, setConnecting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [switchingDisplay, setSwitchingDisplay] = useState(false);
  const [viewerState, setViewerState] = useState<ViewerState>("idle");
  const [errorText, setErrorText] = useState<string | null>(null);

  const snapshot = AsyncResult.isSuccess(live) ? live.value.remoteDesktop : null;
  const runtimeReady = Boolean(snapshot?.remoteDesktopCapabilities?.runtimeResolved);
  const displays = snapshot?.displays ?? [];
  const selectedDisplayId = snapshot?.selectedDisplayId ?? displays[0]?.id ?? null;
  const activeSession: OpenBotRemoteDesktopSession | null = snapshot?.sessions?.[0] ?? null;

  const connectSession = async (restartRuntime = false) => {
    setConnecting(true);
    setErrorText(null);
    setViewerState("connecting");
    if (restartRuntime) {
      if (activeSession) {
        await runAction({
          environmentId,
          input: { _tag: "closeRemoteSession", sessionId: activeSession.id },
        });
      }
      if (snapshot?.running) {
        await runAction({
          environmentId,
          input: { _tag: "stopRemoteDesktop" },
        });
      }
    }
    if (restartRuntime || !snapshot?.running) {
      const startRes = await runAction({
        environmentId,
        input: { _tag: "startRemoteDesktop" },
      });
      if (startRes._tag !== "Success") {
        setConnecting(false);
        setViewerState("error");
        return;
      }
    }
    if (restartRuntime || !activeSession) {
      const sessionRes = await runAction({
        environmentId,
        input: { _tag: "createRemoteSession" },
      });
      if (sessionRes._tag !== "Success") {
        setConnecting(false);
        setViewerState("error");
        return;
      }
    }
    setConnecting(false);
  };

  const handleViewerMessage = useEffectEvent((event: MessageEvent) => {
    if (!activeSession || event.source !== frameRef.current?.contentWindow) return;
    if (!isViewerStateMessage(event.data) || event.data.sessionId !== activeSession.id) return;
    setViewerState(event.data.state);
    if (event.data.state === "error") {
      setErrorText(event.data.message ?? gt`Remote desktop connection failed.`);
    } else {
      setErrorText(null);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen for Moonlight WebRTC iframe state updates and Escape key to return.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hideRemoteDesktopWorkspace();
    };
    window.addEventListener("message", handleViewerMessage);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("message", handleViewerMessage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleInstallRuntime = async () => {
    setInstalling(true);
    setErrorText(null);
    const res = await runAction({ environmentId, input: { _tag: "installSunshine" } });
    setInstalling(false);
    if (res._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Remote desktop runtime installed`,
      });
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setErrorText(null);
    setViewerState("idle");
    if (activeSession) {
      await runAction({
        environmentId,
        input: { _tag: "closeRemoteSession", sessionId: activeSession.id },
      });
    }
    if (snapshot?.running) {
      await runAction({ environmentId, input: { _tag: "stopRemoteDesktop" } });
    }
    setDisconnecting(false);
    clearRemoteDesktopWorkspace();
  };

  const handleRetry = async () => {
    await connectSession(true);
  };

  const handleSelectDisplay = async (displayId: string) => {
    setSwitchingDisplay(true);
    await runAction({
      environmentId,
      input: { _tag: "selectRemoteDisplay", displayId },
    });
    setSwitchingDisplay(false);
  };

  const queryError = AsyncResult.isFailure(live)
    ? formatEnvironmentQueryError(live.cause, messages)
    : null;
  const effectiveError = errorText ?? queryError ?? snapshot?.lastError ?? null;
  const isScreenRecordingPermissionError = Boolean(
    effectiveError &&
    /Screen Recording|video capture\/encoding|screen capture permission/iu.test(effectiveError),
  );
  const hasActiveStream = Boolean(activeSession && snapshot?.running && runtimeReady);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt`Remote Desktop`}
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground"
    >
      <header
        className={cn(
          "flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border px-3 [-webkit-app-region:drag]",
          isElectron && isMacPlatform(navigator.platform) && "pl-20",
          isElectron && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <Button type="button" size="sm" variant="ghost" onClick={hideRemoteDesktopWorkspace}>
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>Back</T>
          </Button>
          {environments.length > 1 ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                if (value) openRemoteDesktopWorkspace(value as EnvironmentId);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Target machine`}>
                <SelectValue>
                  {(value: string) =>
                    environments.find((item) => item.environmentId === value)?.label ?? targetLabel
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {environments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <LaptopIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate font-medium text-foreground">{targetLabel}</span>
              {isLocalHost ? (
                <Badge variant="outline" size="sm">
                  <T>This device</T>
                </Badge>
              ) : null}
            </div>
          )}
          {hasActiveStream && displays.length > 1 ? (
            <Select
              value={selectedDisplayId ?? ""}
              disabled={switchingDisplay}
              onValueChange={(value) => {
                if (value) void handleSelectDisplay(value);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Display`}>
                <SelectValue>
                  {(value: string) =>
                    displays.find((item) => item.id === value)?.label ?? gt`Select display`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {displays.map((display) => (
                  <SelectItem key={display.id} value={display.id}>
                    {display.label} ({display.width}x{display.height})
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>
        {snapshot?.running || activeSession ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="[-webkit-app-region:no-drag]"
            disabled={disconnecting}
            onClick={() => void handleDisconnect()}
          >
            {disconnecting ? <T>Disconnecting…</T> : <T>Disconnect</T>}
          </Button>
        ) : null}
      </header>

      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-muted/30 p-4">
        {hasActiveStream && !effectiveError && activeSession ? (
          <iframe
            ref={frameRef}
            title={gt`Remote desktop stream`}
            src={activeSession.viewerUrl}
            // oxlint-disable-next-line react/iframe-missing-sandbox -- Moonlight WebRTC viewer runs on its own localhost port and needs scripts + same-origin for WebRTC and pointer lock.
            sandbox="allow-scripts allow-forms allow-same-origin allow-pointer-lock"
            allow="fullscreen; keyboard-map"
            className={cn(
              "absolute inset-0 size-full border-0 bg-black",
              (connecting || viewerState === "connecting") && "opacity-0",
            )}
            onLoad={() => setViewerState("connected")}
            onError={() => {
              setViewerState("error");
              setErrorText(gt`Could not load the remote desktop stream.`);
            }}
          />
        ) : null}

        {!snapshot && !queryError ? (
          <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <MonitorIcon className="size-8" aria-hidden />
            <p>
              <T>Loading remote desktop…</T>
            </p>
          </div>
        ) : !runtimeReady ? (
          <div className="max-w-md space-y-3 rounded-xl border border-border bg-background p-6 text-center shadow-lg">
            <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-muted">
              <MonitorIcon className="size-5 text-foreground" aria-hidden />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">
                <T>Remote desktop runtime required</T>
              </h2>
              <p className="text-xs text-muted-foreground">
                <T>
                  Download Sunshine + Moonlight WebRTC (~65 MB) on demand to stream and control{" "}
                  <Var>{targetLabel}</Var> at 60 FPS directly inside the app.
                </T>
              </p>
            </div>
            {effectiveError ? (
              <p role="alert" className="text-xs text-destructive">
                {effectiveError}
              </p>
            ) : null}
            <div className="flex justify-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={installing}
                onClick={() => void handleInstallRuntime()}
              >
                <DownloadIcon className="size-3.5" aria-hidden />
                {installing ? (
                  <T>Downloading &amp; installing…</T>
                ) : (
                  <T>Download &amp; install runtime</T>
                )}
              </Button>
            </div>
          </div>
        ) : effectiveError ? (
          <div
            role="alert"
            className="max-w-md space-y-4 rounded-xl border border-border bg-background p-6 shadow-lg"
          >
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <ShieldAlertIcon className="size-5" aria-hidden />
              </div>
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-semibold">
                  {isScreenRecordingPermissionError ? (
                    <T>Screen Recording permission required</T>
                  ) : (
                    <T>Could not open remote desktop</T>
                  )}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {isScreenRecordingPermissionError ? (
                    <T>
                      macOS blocked screen capture on <Var>{targetLabel}</Var>. Grant permission to
                      continue streaming:
                    </T>
                  ) : (
                    effectiveError
                  )}
                </p>
              </div>
            </div>
            {isScreenRecordingPermissionError ? (
              <ol className="list-decimal space-y-1.5 rounded-lg bg-muted/50 py-3 pr-3 pl-7 text-xs text-muted-foreground">
                <li>
                  <T>
                    Open System Settings, go to Privacy &amp; Security, then Screen &amp; System
                    Audio Recording.
                  </T>
                </li>
                <li>
                  <T>Enable T3 Code (restart the app if macOS asks you to).</T>
                </li>
                <li>
                  <T>Click Retry below to restart the desktop stream.</T>
                </li>
              </ol>
            ) : null}
            <div className="flex items-center justify-end gap-2">
              {snapshot?.running || activeSession ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disconnecting}
                  onClick={() => void handleDisconnect()}
                >
                  <T>Disconnect</T>
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={connecting}
                onClick={() => void handleRetry()}
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
                {connecting ? <T>Retrying…</T> : <T>Retry</T>}
              </Button>
            </div>
          </div>
        ) : !hasActiveStream && !connecting ? (
          <div className="max-w-md space-y-4 rounded-xl border border-border bg-background p-6 shadow-lg">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
                <MonitorIcon className="size-5" aria-hidden />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-sm font-semibold">{targetLabel}</h2>
                  <Badge variant="outline" size="sm">
                    {isLocalHost ? <T>This device</T> : <T>Remote machine</T>}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {isLocalHost ? (
                    <T>
                      This streams this local computer&apos;s screen. Use it to preview locally, or
                      open T3 Code from your phone or another device (or link another machine in
                      Settings) to control a desktop remotely.
                    </T>
                  ) : (
                    <T>
                      Connect to view and control <Var>{targetLabel}</Var> at 60 FPS inside this
                      window.
                    </T>
                  )}
                </p>
              </div>
            </div>
            {environments.length > 1 ? (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-muted-foreground">
                  <T>Target machine</T>
                </div>
                <Select
                  value={environmentId}
                  onValueChange={(value) => {
                    if (value) openRemoteDesktopWorkspace(value as EnvironmentId);
                  }}
                >
                  <SelectTrigger size="sm" className="w-full" aria-label={gt`Target machine`}>
                    <SelectValue>
                      {(value: string) =>
                        environments.find((item) => item.environmentId === value)?.label ??
                        targetLabel
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {environments.map((env) => (
                      <SelectItem key={env.environmentId} value={env.environmentId}>
                        {env.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            <div className="flex items-center justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={hideRemoteDesktopWorkspace}>
                <T>Cancel</T>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={connecting}
                onClick={() => void connectSession(false)}
              >
                <PlayIcon className="size-3.5" aria-hidden />
                {isLocalHost ? <T>Start local preview</T> : <T>Connect to desktop</T>}
              </Button>
            </div>
          </div>
        ) : connecting || viewerState === "connecting" ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/80 text-sm">
            <MonitorIcon className="size-7 text-muted-foreground" aria-hidden />
            <p className="font-medium">
              <T>
                Connecting to <Var>{targetLabel}</Var>…
              </T>
            </p>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
