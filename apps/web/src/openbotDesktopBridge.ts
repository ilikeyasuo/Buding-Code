import type {
  DesktopExternalLinkBrowser,
  DesktopExternalLinkBrowsers,
  DesktopExternalLinkPreference,
  DesktopKeepAwakeChange,
  DesktopKeepAwakeState,
  DesktopLoginItemState,
  DesktopNotificationClickEvent,
  DesktopNotificationSendInput,
  DesktopWindowAppearanceState,
  MacAutomationResult,
  MacAutomationTarget,
} from "@t3tools/contracts/ipc";
import type { OpenBotClientComputerCommand } from "@t3tools/contracts/openbotClientComputer";
import { useEffect, useState } from "react";

import { useStableCallback } from "./hooks/useStableCallback";

export interface OpenBotBrowserBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type OpenBotBrowserControllerRole = "agent" | "human" | "none";

export interface OpenBotBrowserSessionDescriptor {
  readonly environmentId?: string | null;
  readonly tabId?: string | null;
  readonly botId?: string | null;
  readonly botName?: string | null;
  readonly profileId?: string | null;
  readonly profileName?: string | null;
  readonly url?: string | null;
  readonly title?: string | null;
  readonly controller?: OpenBotBrowserControllerRole;
  readonly takeoverActive?: boolean;
  readonly bounds?: OpenBotBrowserBounds;
}

export interface OpenBotBrowserWindowState {
  readonly pipOpen: boolean;
  readonly windowOpen: boolean;
  readonly environmentId?: string | null;
  readonly tabId: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly profileId: string | null;
  readonly profileName: string | null;
  readonly url: string | null;
  readonly title: string | null;
  readonly controller: OpenBotBrowserControllerRole;
  readonly takeoverActive: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly loading: boolean;
  readonly pipBounds: OpenBotBrowserBounds | null;
  readonly windowBounds: OpenBotBrowserBounds | null;
}

export type OpenBotBrowserWindowEvent =
  | { readonly type: "state"; readonly state: OpenBotBrowserWindowState }
  | { readonly type: "dock"; readonly source: "pip" | "window"; readonly tabId: string | null }
  | {
      readonly type: "takeover";
      readonly source: "pip" | "window";
      readonly tabId: string | null;
    }
  | {
      readonly type: "handback";
      readonly source: "pip" | "window";
      readonly tabId: string | null;
    }
  | {
      readonly type: "navigate";
      readonly source: "pip" | "window";
      readonly url: string;
      readonly tabId: string | null;
    }
  | {
      readonly type: "closed";
      readonly source: "pip" | "window";
      readonly tabId: string | null;
    };

export interface OpenBotSelectionSpeechConfig {
  readonly enabled: boolean;
  readonly accelerator: string | null;
}

export interface OpenBotSelectionSpeechState extends OpenBotSelectionSpeechConfig {
  readonly registered: boolean;
}

export interface OpenBotSelectionSpeechTriggerPayload {
  readonly text: string;
  readonly fromFocusedApp: boolean;
}

export interface OpenBotDesktopNotificationsBridge {
  readonly send: (input: DesktopNotificationSendInput) => Promise<boolean>;
  readonly sendTest: () => Promise<boolean>;
  readonly clearHistory?: () => Promise<boolean>;
  readonly openSettings?: () => Promise<boolean>;
  readonly onClick?: (listener: (event: DesktopNotificationClickEvent) => void) => () => void;
}

export interface OpenBotDesktopBridge {
  readonly relaunch?: () => Promise<void>;
  readonly getKeepRunningInBackground: () => Promise<boolean>;
  readonly setKeepRunningInBackground: (enabled: boolean) => Promise<boolean>;
  readonly onKeepRunningInBackgroundChange: (listener: (enabled: boolean) => void) => () => void;
  readonly getShowInDock?: () => Promise<boolean>;
  readonly setShowInDock?: (enabled: boolean) => Promise<boolean>;
  readonly onShowInDockChange?: (listener: (enabled: boolean) => void) => () => void;
  readonly requestMacAutomation?: (
    targets: readonly MacAutomationTarget[],
  ) => Promise<readonly MacAutomationResult[]>;
  readonly loginItem?: {
    readonly get: () => Promise<DesktopLoginItemState>;
    readonly set: (enabled: boolean) => Promise<DesktopLoginItemState>;
  };
  readonly keepAwake?: {
    readonly get: () => Promise<DesktopKeepAwakeState>;
    readonly set: (change: DesktopKeepAwakeChange) => Promise<DesktopKeepAwakeState>;
  };
  readonly externalLinks?: {
    readonly getPreference: () => Promise<DesktopExternalLinkPreference>;
    readonly setPreference: (
      preference: DesktopExternalLinkPreference,
    ) => Promise<DesktopExternalLinkPreference>;
    readonly listBrowsers: () => Promise<DesktopExternalLinkBrowsers>;
    readonly chooseApp?: () => Promise<DesktopExternalLinkBrowser | null>;
    readonly open: (url: string, options?: { readonly preferChrome?: boolean }) => Promise<boolean>;
    readonly onFallback?: (listener: (fallback: { readonly name: string }) => void) => () => void;
  };
  readonly windowAppearance?: {
    readonly get: () => Promise<DesktopWindowAppearanceState>;
    readonly setTransparentWindow: (
      transparentWindow: boolean,
    ) => Promise<DesktopWindowAppearanceState>;
  };
  readonly notifications?: OpenBotDesktopNotificationsBridge;
  readonly clientComputer?: {
    readonly approve: (input: {
      readonly requestId?: string;
      readonly agentName: string;
      readonly serverName: string;
      readonly serverDisplayName?: string;
      readonly timeoutMs?: number;
      readonly command: OpenBotClientComputerCommand;
    }) => Promise<"deny" | "allow" | "always">;
    readonly cancelApproval?: (requestId?: string | null) => Promise<boolean>;
  };
  readonly deepLinks?: {
    readonly setCallbacksReady: (ready: boolean) => Promise<void>;
  };
  readonly screenAsk?: {
    readonly onRouteToDock: (
      listener: (payload: {
        readonly serverId: string;
        readonly agentId: string;
        readonly messageId: string;
        readonly title?: string;
      }) => void,
    ) => () => void;
  };
  readonly selectionSpeech?: {
    readonly getConfig: () => Promise<OpenBotSelectionSpeechState>;
    readonly setConfig: (
      config: OpenBotSelectionSpeechConfig,
    ) => Promise<OpenBotSelectionSpeechState>;
    readonly notifyFinished?: () => Promise<void>;
    readonly onPopupAction?: (
      listener: (payload: { readonly action: string }) => void,
    ) => () => void;
    readonly onTrigger: (
      listener: (payload: OpenBotSelectionSpeechTriggerPayload) => void,
    ) => () => void;
  };
  readonly browserPip?: {
    readonly open: (
      descriptor: OpenBotBrowserSessionDescriptor,
    ) => Promise<OpenBotBrowserWindowState>;
    readonly dock: () => Promise<OpenBotBrowserWindowState>;
    readonly close: () => Promise<OpenBotBrowserWindowState>;
  };
  readonly browserWindow?: {
    readonly open: (
      descriptor: OpenBotBrowserSessionDescriptor,
    ) => Promise<OpenBotBrowserWindowState>;
    readonly focus: () => Promise<boolean>;
    readonly close: () => Promise<OpenBotBrowserWindowState>;
    readonly navigate: (url: string) => Promise<OpenBotBrowserWindowState>;
    readonly update: (
      descriptor: OpenBotBrowserSessionDescriptor,
    ) => Promise<OpenBotBrowserWindowState>;
    readonly getState: () => Promise<OpenBotBrowserWindowState>;
    readonly onEvent: (listener: (event: OpenBotBrowserWindowEvent) => void) => () => void;
  };
  readonly computerUsePermissionHelp?: {
    readonly show: (
      permission: "screen-recording" | "accessibility",
      source?: "screen-ask" | { readonly sunshineAppPath: string },
    ) => Promise<void>;
    readonly getApp: () => Promise<{
      readonly name: string;
      readonly iconDataUrl: string | null;
    } | null>;
    readonly revealApp: () => Promise<void>;
    readonly startDrag: () => Promise<void>;
    readonly setGuideVisible: (visible: boolean) => Promise<void>;
  };
}

declare global {
  interface Window {
    readonly openbotDesktopBridge?: OpenBotDesktopBridge;
  }
}

export function readOpenBotDesktopBridge(): OpenBotDesktopBridge | null {
  if (typeof window === "undefined") return null;
  return window.openbotDesktopBridge ?? null;
}

function areBrowserBoundsEqual(
  left: OpenBotBrowserBounds | null,
  right: OpenBotBrowserBounds | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function areBrowserWindowStatesEqual(
  left: OpenBotBrowserWindowState | null,
  right: OpenBotBrowserWindowState | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.pipOpen === right.pipOpen &&
    left.windowOpen === right.windowOpen &&
    left.environmentId === right.environmentId &&
    left.tabId === right.tabId &&
    left.botId === right.botId &&
    left.botName === right.botName &&
    left.profileId === right.profileId &&
    left.profileName === right.profileName &&
    left.url === right.url &&
    left.title === right.title &&
    left.controller === right.controller &&
    left.takeoverActive === right.takeoverActive &&
    left.canGoBack === right.canGoBack &&
    left.canGoForward === right.canGoForward &&
    left.loading === right.loading &&
    areBrowserBoundsEqual(left.pipBounds, right.pipBounds) &&
    areBrowserBoundsEqual(left.windowBounds, right.windowBounds)
  );
}

export function useOpenBotBrowserWindowState(onEvent?: (event: OpenBotBrowserWindowEvent) => void) {
  const bridge = readOpenBotDesktopBridge();
  const browserPip = bridge?.browserPip;
  const browserWindow = bridge?.browserWindow;
  const [state, setState] = useState<OpenBotBrowserWindowState | null>(null);

  const commitState = useStableCallback((next: OpenBotBrowserWindowState) => {
    setState((prev) => (areBrowserWindowStatesEqual(prev, next) ? prev : next));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize Electron Picture-in-Picture and independent browser window state with the main renderer.
  useEffect(() => {
    if (!browserWindow) return;
    let active = true;
    void browserWindow
      .getState()
      .then((initial) => {
        if (active) commitState(initial);
      })
      .catch(() => undefined);
    const unsubscribe = browserWindow.onEvent((event) => {
      if (!active) return;
      if (event.type === "state") {
        commitState(event.state);
      }
      onEvent?.(event);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [browserWindow, commitState, onEvent]);

  const openPip = useStableCallback(async (descriptor: OpenBotBrowserSessionDescriptor) => {
    if (!browserPip) return null;
    const next = await browserPip.open(descriptor).catch(() => null);
    if (next) commitState(next);
    return next;
  });

  const dockPip = useStableCallback(async () => {
    if (!browserPip) return null;
    const next = await browserPip.dock().catch(() => null);
    if (next) commitState(next);
    return next;
  });

  const closePip = useStableCallback(async () => {
    if (!browserPip) return null;
    const next = await browserPip.close().catch(() => null);
    if (next) commitState(next);
    return next;
  });

  const openWindow = useStableCallback(async (descriptor: OpenBotBrowserSessionDescriptor) => {
    if (!browserWindow) return null;
    const next = await browserWindow.open(descriptor).catch(() => null);
    if (next) commitState(next);
    return next;
  });

  const closeWindow = useStableCallback(async () => {
    if (!browserWindow) return null;
    const next = await browserWindow.close().catch(() => null);
    if (next) commitState(next);
    return next;
  });

  const updateSession = useStableCallback(async (descriptor: OpenBotBrowserSessionDescriptor) => {
    if (!browserWindow) return null;
    return await browserWindow.update(descriptor).catch(() => null);
  });

  return {
    supported: Boolean(browserPip && browserWindow),
    state,
    openPip,
    dockPip,
    closePip,
    openWindow,
    closeWindow,
    updateSession,
  } as const;
}

export function useKeepRunningInBackground() {
  const bridge = readOpenBotDesktopBridge();
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(bridge === null);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize keepRunningInBackground state bidirectionally with Electron main process background-tray.json and tray menu.
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge
      .getKeepRunningInBackground()
      .then((value) => {
        if (!active) return;
        setEnabled(Boolean(value));
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    const unsubscribe = bridge.onKeepRunningInBackgroundChange((next) => {
      if (active) {
        setEnabled(Boolean(next));
        setLoaded(true);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);

  const setKeepRunningInBackground = async (next: boolean) => {
    if (!bridge) return;
    setEnabled(next);
    setSaving(true);
    const settled = await bridge.setKeepRunningInBackground(next).catch(() => null);
    setSaving(false);
    if (typeof settled === "boolean") {
      setEnabled(settled);
    }
  };

  return {
    supported: bridge !== null,
    loaded,
    saving,
    enabled,
    setKeepRunningInBackground,
  } as const;
}

export function useShowInDock() {
  const bridge = readOpenBotDesktopBridge();
  const supported = Boolean(
    bridge?.getShowInDock && bridge?.setShowInDock && bridge?.onShowInDockChange,
  );
  const [enabled, setEnabled] = useState(true);
  const [loaded, setLoaded] = useState(!supported);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize macOS Dock visibility preference with Electron main process background-tray.json and tray menu.
  useEffect(() => {
    if (!bridge?.getShowInDock || !bridge?.onShowInDockChange) return;
    let active = true;
    void bridge
      .getShowInDock()
      .then((value) => {
        if (!active) return;
        setEnabled(value !== false);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    const unsubscribe = bridge.onShowInDockChange((next) => {
      if (active) {
        setEnabled(Boolean(next));
        setLoaded(true);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);

  const setShowInDock = async (next: boolean) => {
    if (!bridge?.setShowInDock) return;
    setEnabled(next);
    setSaving(true);
    const settled = await bridge.setShowInDock(next).catch(() => null);
    setSaving(false);
    if (typeof settled === "boolean") {
      setEnabled(settled);
    }
  };

  return {
    supported,
    loaded,
    saving,
    enabled,
    setShowInDock,
  } as const;
}

export const DEFAULT_SELECTION_SPEECH_ACCELERATOR = "CommandOrControl+Shift+R";

export function readOpenBotDesktopNotificationsBridge(): OpenBotDesktopNotificationsBridge | null {
  const bridge = readOpenBotDesktopBridge();
  return bridge?.notifications ?? null;
}

export function useDesktopLoginItem() {
  const bridge = readOpenBotDesktopBridge();
  const api = bridge?.loginItem;
  const [state, setState] = useState<DesktopLoginItemState>({
    supported: false,
    enabled: false,
  });
  const [loaded, setLoaded] = useState(!api);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize launch-at-login state with Electron main process.
  useEffect(() => {
    if (!api) return;
    let active = true;
    void api
      .get()
      .then((initial) => {
        if (!active) return;
        setState(initial);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const setEnabled = async (enabled: boolean) => {
    if (!api) return;
    setState((current) => ({ ...current, enabled }));
    setSaving(true);
    const settled = await api.set(enabled).catch(() => null);
    setSaving(false);
    if (settled) setState(settled);
  };

  return {
    supported: Boolean(api) && state.supported,
    loaded,
    saving,
    enabled: state.enabled,
    setEnabled,
  } as const;
}

export function useDesktopKeepAwake() {
  const bridge = readOpenBotDesktopBridge();
  const api = bridge?.keepAwake;
  const [state, setState] = useState<DesktopKeepAwakeState>({
    enabled: false,
    onBatteryToo: false,
    active: false,
    onBattery: false,
  });
  const [loaded, setLoaded] = useState(!api);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize system keep-awake state with Electron main process.
  useEffect(() => {
    if (!api) return;
    let active = true;
    void api
      .get()
      .then((initial) => {
        if (!active) return;
        setState(initial);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const update = async (change: DesktopKeepAwakeChange) => {
    if (!api) return;
    setState((current) => ({
      ...current,
      ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
      ...(change.onBatteryToo !== undefined ? { onBatteryToo: change.onBatteryToo } : {}),
    }));
    setSaving(true);
    const settled = await api.set(change).catch(() => null);
    setSaving(false);
    if (settled) setState(settled);
  };

  return {
    supported: Boolean(api),
    loaded,
    saving,
    state,
    update,
  } as const;
}

export function useDesktopExternalLinks() {
  const bridge = readOpenBotDesktopBridge();
  const api = bridge?.externalLinks;
  const [preference, setPreferenceState] = useState<DesktopExternalLinkPreference>({
    target: { kind: "default" },
  });
  const [browsers, setBrowsers] = useState<DesktopExternalLinkBrowsers>({
    defaultBrowser: null,
    browsers: [],
  });
  const [loaded, setLoaded] = useState(!api);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize preferred external browser list and selection with Electron main process.
  useEffect(() => {
    if (!api) return;
    let active = true;
    void Promise.all([api.getPreference(), api.listBrowsers()])
      .then(([pref, list]) => {
        if (!active) return;
        setPreferenceState(pref);
        setBrowsers(list);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const setPreference = async (next: DesktopExternalLinkPreference) => {
    if (!api) return;
    setPreferenceState(next);
    setSaving(true);
    const settled = await api.setPreference(next).catch(() => null);
    setSaving(false);
    if (settled) setPreferenceState(settled);
  };

  const chooseApp = async (): Promise<DesktopExternalLinkBrowser | null> => {
    if (!api?.chooseApp) return null;
    return await api.chooseApp().catch(() => null);
  };

  return {
    supported: Boolean(api),
    loaded,
    saving,
    preference,
    browsers,
    setPreference,
    chooseApp,
    onFallback: api?.onFallback,
  } as const;
}

export function useDesktopWindowAppearance() {
  const bridge = readOpenBotDesktopBridge();
  const api = bridge?.windowAppearance;
  const [state, setState] = useState<DesktopWindowAppearanceState>({
    transparentWindow: false,
    supported: false,
  });
  const [loaded, setLoaded] = useState(!api);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize macOS vibrancy glass window appearance with Electron main process.
  useEffect(() => {
    if (!api) return;
    let active = true;
    void api
      .get()
      .then((initial) => {
        if (!active) return;
        setState(initial);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const setTransparentWindow = async (transparentWindow: boolean) => {
    if (!api) return;
    setState((current) => ({ ...current, transparentWindow }));
    setSaving(true);
    const settled = await api.setTransparentWindow(transparentWindow).catch(() => null);
    setSaving(false);
    if (settled) setState(settled);
  };

  return {
    supported: Boolean(api) && state.supported,
    loaded,
    saving,
    transparentWindow: state.transparentWindow,
    setTransparentWindow,
  } as const;
}

export function useSelectionSpeechConfig() {
  const bridge = readOpenBotDesktopBridge();
  const api = bridge?.selectionSpeech;
  const [state, setState] = useState<OpenBotSelectionSpeechState>({
    enabled: false,
    accelerator: DEFAULT_SELECTION_SPEECH_ACCELERATOR,
    registered: false,
  });
  const [loaded, setLoaded] = useState(!api);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize global selection read-aloud shortcut state with Electron main process.
  useEffect(() => {
    if (!api) return;
    let active = true;
    void api
      .getConfig()
      .then((initial) => {
        if (!active) return;
        setState(initial);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const updateConfig = async (patch: Partial<OpenBotSelectionSpeechConfig>) => {
    if (!api) return null;
    const next: OpenBotSelectionSpeechConfig = {
      enabled: patch.enabled ?? state.enabled,
      accelerator: patch.accelerator !== undefined ? patch.accelerator : state.accelerator,
    };
    setState((current) => ({ ...current, ...next }));
    setSaving(true);
    const settled = await api.setConfig(next).catch(() => null);
    setSaving(false);
    if (settled) {
      setState(settled);
    }
    return settled;
  };

  return {
    supported: Boolean(api),
    loaded,
    saving,
    state,
    updateConfig,
  } as const;
}
