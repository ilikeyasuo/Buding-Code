import { T, useGT } from "gt-react";
import { RotateCcwIcon, ScanIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isMacPlatform } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { getScreenAskShortcutPreference, setScreenAskShortcutPreference } from "./screenAskStore";

const DEFAULT_SCREEN_ASK_SHORTCUT = "CommandOrControl+Shift+A";
const SEEN_STORAGE_KEY = "t3code:openbot-screen-ask-welcome";

export function needsShortcutWelcome(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      isMacPlatform(navigator.platform) &&
      window.localStorage.getItem(SEEN_STORAGE_KEY) !== "seen"
    );
  } catch {
    return false;
  }
}

export function markShortcutWelcomeSeen(): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(SEEN_STORAGE_KEY, "seen");
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function formatAcceleratorLabel(accelerator: string | null): string | null {
  if (!accelerator || accelerator === "off") return null;
  const isMac = isMacPlatform(navigator.platform);
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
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
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "commandorcontrol" || lower === "cmdorctrl") return "Ctrl";
      return part.length === 1 ? part.toUpperCase() : part;
    })
    .join("+");
}

function keyboardEventToAccelerator(event: KeyboardEvent): string | null {
  const key = event.key;
  if (key === "Shift" || key === "Control" || key === "Alt" || key === "Meta" || key === "Escape") {
    return null;
  }
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push("CommandOrControl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;

  if (event.code === "Space" || key === " ") {
    parts.push("Space");
  } else if (/^Key([A-Z])$/u.test(event.code)) {
    parts.push(event.code.slice(3));
  } else if (/^Digit([0-9])$/u.test(event.code)) {
    parts.push(event.code.slice(5));
  } else if (key.length === 1) {
    parts.push(key.toUpperCase());
  } else {
    return null;
  }
  return parts.join("+");
}

export interface ScreenShortcutWelcomeProps {
  readonly onDismiss: () => void;
  readonly previewShortcut?: (
    accelerator: string | null,
  ) => Promise<{ readonly registered: boolean; readonly accelerator: string | null }>;
}

export function ScreenShortcutWelcome({ onDismiss, previewShortcut }: ScreenShortcutWelcomeProps) {
  const gt = useGT();
  const [shortcut, setShortcut] = useState<string | null>(
    () => getScreenAskShortcutPreference() ?? DEFAULT_SCREEN_ASK_SHORTCUT,
  );
  const [recording, setRecording] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const registerPreview = async (next: string | null, save: boolean) => {
    const id = ++requestIdRef.current;
    const candidate = save && !next ? DEFAULT_SCREEN_ASK_SHORTCUT : next;
    const desktopPreview =
      previewShortcut ?? window.desktopBridge?.screenAsk?.setShortcut ?? undefined;
    if (!desktopPreview) {
      setUnavailable(null);
      if (save) {
        setShortcut(candidate);
        setScreenAskShortcutPreference(candidate);
      }
      return;
    }
    const result = await desktopPreview(candidate).catch(() => ({
      registered: false,
      accelerator: candidate,
    }));
    if (id !== requestIdRef.current) return;
    if (result.registered || candidate === null) {
      setUnavailable(null);
      if (save) {
        setShortcut(candidate);
        setScreenAskShortcutPreference(candidate);
      }
    } else {
      setUnavailable(candidate);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Probe initial global shortcut availability on mount.
  useEffect(() => {
    const initial = getScreenAskShortcutPreference() ?? DEFAULT_SCREEN_ASK_SHORTCUT;
    const desktopPreview =
      previewShortcut ?? window.desktopBridge?.screenAsk?.setShortcut ?? undefined;
    if (!desktopPreview) return;
    const id = ++requestIdRef.current;
    void desktopPreview(initial)
      .then((result) => {
        if (id !== requestIdRef.current) return;
        setUnavailable(result.registered ? null : initial);
      })
      .catch(() => {
        if (id === requestIdRef.current) setUnavailable(initial);
      });
  }, [previewShortcut]);

  const handleRecordedKey = useEffectEvent((event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecording(false);
      void registerPreview(shortcut, false);
      return;
    }
    const next = keyboardEventToAccelerator(event);
    if (!next) return;
    setRecording(false);
    void registerPreview(next, true);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Capture next shortcut chord while the recorder is active.
  useEffect(() => {
    if (!recording) return;
    window.addEventListener("keydown", handleRecordedKey, true);
    return () => {
      window.removeEventListener("keydown", handleRecordedKey, true);
    };
  }, [recording]);

  const dismiss = () => {
    markShortcutWelcomeSeen();
    onDismiss();
  };

  const toggleRecording = () => {
    const nextRecording = !recording;
    setRecording(nextRecording);
    void registerPreview(nextRecording ? null : shortcut, false);
  };

  const resetDefault = () => {
    setRecording(false);
    void registerPreview(DEFAULT_SCREEN_ASK_SHORTCUT, true);
  };

  return (
    <section
      aria-label={gt`Ask about your screen`}
      className="relative flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-border/80 bg-popover p-6 text-center text-popover-foreground shadow-2xl"
    >
      <div className="absolute top-3 right-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Close`}
          onClick={dismiss}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>

      <div className="flex flex-col gap-1.5 pt-1">
        <h1 className="text-base font-semibold text-foreground">
          <T>Ask about your screen</T>
        </h1>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>
            Use this global shortcut anytime to capture part of your screen and ask a bot about it.
          </T>
        </p>
      </div>

      <div className="flex w-full flex-col items-center gap-2 rounded-xl border border-border/70 bg-muted/40 px-4 py-3">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant={recording ? "default" : "outline"}
            size="sm"
            onClick={toggleRecording}
          >
            {recording ? (
              <T>Press shortcut keys…</T>
            ) : (
              <kbd className="font-mono text-xs">
                {formatAcceleratorLabel(shortcut) ?? <T>Off</T>}
              </kbd>
            )}
          </Button>
          {shortcut !== DEFAULT_SCREEN_ASK_SHORTCUT ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Reset shortcut to default`}
              title={gt`Reset shortcut to default`}
              onClick={resetDefault}
            >
              <RotateCcwIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {unavailable ? (
          <p role="alert" className="text-2xs text-destructive">
            {gt`${{ shortcut: formatAcceleratorLabel(unavailable) ?? unavailable }} is already in use by another app.`}
          </p>
        ) : (
          <p className="text-2xs text-muted-foreground">
            <T>Click the shortcut to record a different key combination.</T>
          </p>
        )}
      </div>

      <div className="w-full">
        <Button type="button" size="default" onClick={dismiss}>
          <ScanIcon aria-hidden="true" />
          <T>Start selection</T>
        </Button>
      </div>
    </section>
  );
}
