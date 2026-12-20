import { useEffect, useState } from "react";

export interface OpenBotBrowserBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type OpenBotBrowserControllerRole = "agent" | "human" | "none";

export interface OpenBotBrowserSessionDescriptor {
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

export interface OpenBotDesktopBridge {
  readonly getKeepRunningInBackground: () => Promise<boolean>;
  readonly setKeepRunningInBackground: (enabled: boolean) => Promise<boolean>;
  readonly onKeepRunningInBackgroundChange: (listener: (enabled: boolean) => void) => () => void;
  readonly getShowInDock?: () => Promise<boolean>;
  readonly setShowInDock?: (enabled: boolean) => Promise<boolean>;
  readonly onShowInDockChange?: (listener: (enabled: boolean) => void) => () => void;
  readonly selectionSpeech?: {
    readonly getConfig: () => Promise<OpenBotSelectionSpeechState>;
    readonly setConfig: (
      config: OpenBotSelectionSpeechConfig,
    ) => Promise<OpenBotSelectionSpeechState>;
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

export function useOpenBotBrowserWindowState(onEvent?: (event: OpenBotBrowserWindowEvent) => void) {
  const bridge = readOpenBotDesktopBridge();
  const browserWindow = bridge?.browserWindow;
  const [state, setState] = useState<OpenBotBrowserWindowState | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize Electron Picture-in-Picture and independent browser window state with the main renderer.
  useEffect(() => {
    if (!browserWindow) return;
    let active = true;
    void browserWindow
      .getState()
      .then((initial) => {
        if (active) setState(initial);
      })
      .catch(() => undefined);
    const unsubscribe = browserWindow.onEvent((event) => {
      if (!active) return;
      if (event.type === "state") {
        setState(event.state);
      }
      onEvent?.(event);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [browserWindow, onEvent]);

  return {
    supported: Boolean(bridge?.browserPip && bridge?.browserWindow),
    state,
    openPip: async (descriptor: OpenBotBrowserSessionDescriptor) => {
      if (!bridge?.browserPip) return null;
      const next = await bridge.browserPip.open(descriptor).catch(() => null);
      if (next) setState(next);
      return next;
    },
    dockPip: async () => {
      if (!bridge?.browserPip) return null;
      const next = await bridge.browserPip.dock().catch(() => null);
      if (next) setState(next);
      return next;
    },
    closePip: async () => {
      if (!bridge?.browserPip) return null;
      const next = await bridge.browserPip.close().catch(() => null);
      if (next) setState(next);
      return next;
    },
    openWindow: async (descriptor: OpenBotBrowserSessionDescriptor) => {
      if (!bridge?.browserWindow) return null;
      const next = await bridge.browserWindow.open(descriptor).catch(() => null);
      if (next) setState(next);
      return next;
    },
    closeWindow: async () => {
      if (!bridge?.browserWindow) return null;
      const next = await bridge.browserWindow.close().catch(() => null);
      if (next) setState(next);
      return next;
    },
    updateSession: async (descriptor: OpenBotBrowserSessionDescriptor) => {
      if (!bridge?.browserWindow) return null;
      return await bridge.browserWindow.update(descriptor).catch(() => null);
    },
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
