import { T, useGT } from "gt-react";
import {
  CheckIcon,
  GripVerticalIcon,
  MonitorIcon,
  MousePointer2Icon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";

import { useOwnerWindow } from "../../../lib/ownerWindow";
import { isMacPlatform } from "../../../lib/utils";
import { Button } from "../../ui/button";
import type { ComputerUsePermissionAppInfo } from "./ComputerUsePermissionGuide";
import { getScreenAskShortcutPreference } from "./screenAskStore";

export type MacComputerUsePermission = "screen-recording" | "accessibility";

const POLL_INTERVAL_MS = 1_000;
const SUNSHINE_APP_NAME = "Sunshine";
const DEFAULT_APP_NAME = "T3 Code";

export function permissionFromQuery(search: string): MacComputerUsePermission {
  const value = new URLSearchParams(search).get("permission");
  return value === "accessibility" ? "accessibility" : "screen-recording";
}

function formatScreenAskShortcutHint(accelerator: string | null): string {
  if (!accelerator || accelerator === "off") return "";
  const isMac = isMacPlatform(navigator.platform);
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  if (isMac) {
    return parts
      .map((part) => {
        const lower = part.toLowerCase();
        if (
          lower === "commandorcontrol" ||
          lower === "cmdorctrl" ||
          lower === "command" ||
          lower === "cmd"
        )
          return "⌘";
        if (lower === "control" || lower === "ctrl") return "⌃";
        if (lower === "shift") return "⇧";
        if (lower === "alt" || lower === "option") return "⌥";
        return part.toUpperCase();
      })
      .join("");
  }
  return parts.join("+");
}

function readErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim().length > 0) return cause.message;
  if (typeof cause === "string" && cause.trim().length > 0) return cause;
  return fallback;
}

export interface ComputerUsePermissionHelpBridge {
  readonly checkPermission?: (permission: MacComputerUsePermission) => Promise<boolean>;
  readonly getPermissionApp?: () => Promise<ComputerUsePermissionAppInfo | null>;
  readonly revealPermissionApp?: () => Promise<void>;
  readonly startPermissionAppDrag?: () => Promise<void>;
  readonly reopenPermissionPane?: (permission: MacComputerUsePermission) => Promise<void>;
  readonly setPermissionGuideVisible?: (visible: boolean) => Promise<void>;
}

export interface ComputerUsePermissionHelpProps {
  readonly permission: MacComputerUsePermission;
  readonly sunshine?: boolean | undefined;
  readonly screenAsk?: boolean | undefined;
  readonly granted?: boolean | undefined;
  readonly app?: ComputerUsePermissionAppInfo | null | undefined;
  readonly bridge?: ComputerUsePermissionHelpBridge | undefined;
  readonly onClose?: (() => void) | undefined;
}

export function ComputerUsePermissionHelp({
  permission,
  sunshine = false,
  screenAsk = false,
  granted: grantedProp,
  app: appProp,
  bridge,
  onClose,
}: ComputerUsePermissionHelpProps) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const [polledGranted, setPolledGranted] = useState<boolean | null>(null);
  const [loadedApp, setLoadedApp] = useState<ComputerUsePermissionAppInfo | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draggedRef = useRef(false);

  const granted = grantedProp !== undefined ? grantedProp : polledGranted;
  const app = appProp !== undefined ? appProp : loadedApp;
  const name = sunshine ? SUNSHINE_APP_NAME : (app?.name ?? DEFAULT_APP_NAME);
  const needsGuide = granted === false && app !== null;

  const permissionTitle = permission === "accessibility" ? gt`Accessibility` : gt`Screen Recording`;
  const permissionPaneTitle =
    permission === "accessibility"
      ? gt`Privacy & Security › Accessibility`
      : gt`Privacy & Security › Screen & System Audio Recording`;

  const close = () => {
    if (onClose) onClose();
    else ownerWindow.close();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize native drag-guide overlay visibility with permission state.
  useEffect(() => {
    if (!bridge?.setPermissionGuideVisible) return;
    void bridge.setPermissionGuideVisible(needsGuide).catch(() => undefined);
    return () => {
      void bridge.setPermissionGuideVisible?.(false).catch(() => undefined);
    };
  }, [bridge, needsGuide]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll macOS permission status on interval and focus, plus handle Escape dismissal.
  useEffect(() => {
    let disposed = false;

    const readStatus = async () => {
      if (grantedProp !== undefined || !bridge?.checkPermission) return;
      try {
        const result = await bridge.checkPermission(permission);
        if (!disposed) setPolledGranted(result);
      } catch {
        // Ignore transient permission query failures.
      }
    };

    const readApp = async () => {
      if (appProp !== undefined || !bridge?.getPermissionApp) return;
      try {
        const info = await bridge.getPermissionApp();
        if (!disposed) setLoadedApp(info);
      } catch {
        // Ignore missing app metadata.
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (onClose) onClose();
        else ownerWindow.close();
      }
    };
    const onFocus = () => {
      void readStatus();
    };

    void readStatus();
    void readApp();

    const timer = sunshine
      ? undefined
      : ownerWindow.setInterval(() => {
          void readStatus();
        }, POLL_INTERVAL_MS);

    ownerWindow.addEventListener("keydown", onKeyDown);
    ownerWindow.addEventListener("focus", onFocus);

    return () => {
      disposed = true;
      if (timer !== undefined) ownerWindow.clearInterval(timer);
      ownerWindow.removeEventListener("keydown", onKeyDown);
      ownerWindow.removeEventListener("focus", onFocus);
    };
  }, [appProp, bridge, grantedProp, onClose, ownerWindow, permission, sunshine]);

  const handleOpenSettings = async () => {
    setError(null);
    setOpening(true);
    try {
      await bridge?.reopenPermissionPane?.(permission);
      if (needsGuide) {
        void bridge?.setPermissionGuideVisible?.(true).catch(() => undefined);
      }
    } catch (cause) {
      setError(readErrorMessage(cause, gt`Could not open System Settings.`));
    }
    setOpening(false);
  };

  const handleReveal = async () => {
    setError(null);
    try {
      await bridge?.revealPermissionApp?.();
    } catch (cause) {
      setError(readErrorMessage(cause, gt`Could not reveal app in Finder.`));
    }
  };

  const handleDragStart = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    draggedRef.current = true;
    setError(null);
    void bridge?.startPermissionAppDrag?.().catch((cause) => {
      setError(readErrorMessage(cause, gt`Could not start dragging the app.`));
    });
  };

  const PermissionIcon = permission === "accessibility" ? MousePointer2Icon : MonitorIcon;
  const shortcutHint = formatScreenAskShortcutHint(getScreenAskShortcutPreference());

  return (
    <main
      className="flex flex-col gap-3 rounded-2xl border border-border/80 bg-popover p-4 text-popover-foreground shadow-xl select-none"
      aria-labelledby="computer-use-help-title"
    >
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Open System Settings`}
          title={permissionPaneTitle}
          disabled={opening}
          onClick={() => void handleOpenSettings()}
        >
          <SettingsIcon aria-hidden="true" />
        </Button>

        {needsGuide ? (
          <button
            type="button"
            draggable
            aria-label={gt`Drag ${{ name }} into System Settings or click to show in Finder`}
            onPointerDown={() => {
              draggedRef.current = false;
            }}
            onClick={(event) => {
              if (!draggedRef.current || event.detail === 0) {
                void handleReveal();
              }
            }}
            onDragStart={handleDragStart}
            className="flex min-w-0 flex-1 cursor-grab items-center justify-center gap-2 rounded-xl border border-border/70 bg-muted/60 px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-muted active:cursor-grabbing"
          >
            {app?.iconDataUrl ? (
              <img
                src={app.iconDataUrl}
                alt=""
                draggable={false}
                className="size-5 shrink-0 rounded object-contain"
              />
            ) : (
              <PermissionIcon
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
            <strong className="truncate font-semibold">
              <bdi>{name}</bdi>
            </strong>
            <GripVerticalIcon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          </button>
        ) : granted ? (
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            <CheckIcon aria-hidden="true" />
            <T>Done</T>
          </Button>
        ) : (
          <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <PermissionIcon className="size-4" aria-hidden="true" />
          </span>
        )}

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Close`}
          title={gt`Close`}
          onClick={close}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>

      <div className="flex flex-col gap-1.5 text-center">
        <h1
          id="computer-use-help-title"
          aria-live="polite"
          className="text-sm font-semibold text-foreground"
        >
          {granted
            ? gt`${{ permission: permissionTitle }} enabled`
            : gt`Enable ${{ permission: permissionTitle }}`}
        </h1>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}

        {!granted ? (
          <>
            <p className="text-xs text-muted-foreground">
              {gt`Turn on ${{ name }} in System Settings.`}
            </p>
            {app ? (
              <p className="text-xs text-muted-foreground">
                <T>If it is missing from the list, drag the app card above into the list.</T>
              </p>
            ) : null}
          </>
        ) : permission === "screen-recording" && !sunshine ? (
          <>
            {screenAsk && shortcutHint ? (
              <p className="text-xs text-muted-foreground">
                {gt`Press ${{ shortcut: shortcutHint }} anytime to capture and ask about your screen.`}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {gt`If ${{ name }} still cannot capture the screen, quit and reopen it.`}
            </p>
          </>
        ) : null}
      </div>
    </main>
  );
}
