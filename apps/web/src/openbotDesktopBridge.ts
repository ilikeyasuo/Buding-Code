import { useEffect, useState } from "react";

export interface OpenBotDesktopBridge {
  readonly getKeepRunningInBackground: () => Promise<boolean>;
  readonly setKeepRunningInBackground: (enabled: boolean) => Promise<boolean>;
  readonly onKeepRunningInBackgroundChange: (listener: (enabled: boolean) => void) => () => void;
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
