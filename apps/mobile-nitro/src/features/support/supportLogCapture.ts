import { Platform } from "nitro-ui-core";

import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import {
  parseSupportLogCache,
  supportLog,
  supportLogCacheText,
  supportLogValue,
} from "./supportLog.ts";

const CACHE_FILE = "openbot-support-log.jsonl";
const REDACTION_VERSION = "v1";
const FLUSH_DEBOUNCE_MS = 2_000;

let installed = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastNetworkSummary: string | null = null;

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void t3Platform()
      .writeCacheFile(CACHE_FILE, supportLogCacheText(REDACTION_VERSION, supportLog.entries()))
      .catch(() => undefined);
  }, FLUSH_DEBOUNCE_MS);
}

function logCurrentNetworkPath(): void {
  try {
    const path = t3Platform().getNetworkPath();
    const summary = `Network: ${path.status} (${path.kind})`;
    if (summary === lastNetworkSummary) return;
    lastNetworkSummary = summary;
    supportLog.add(path.status === "offline" ? "warn" : "info", "network", summary);
  } catch {
    // Platform network info unavailable.
  }
}

/**
 * Installs app-lifetime support log capture on Nitro: hydrates persisted events, mirrors console
 * warnings/errors, and records app-state and network-path transitions.
 */
export function installSupportLogCapture(): () => void {
  if (installed) return () => undefined;
  installed = true;

  void t3Platform()
    .readCacheFile(CACHE_FILE)
    .then((raw) => {
      if (!raw) return;
      const parsed = parseSupportLogCache(raw, REDACTION_VERSION);
      supportLog.hydrate(parsed.entries);
      if (parsed.rewrite) scheduleFlush();
    })
    .catch(() => undefined);

  supportLog.setPersistHook(() => scheduleFlush());
  supportLog.add("info", "app", `Session started (${Platform.OS} ${t3Platform().appVersion()})`);
  logCurrentNetworkPath();

  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    supportLog.add("warn", "console", args.map(supportLogValue).join(" "));
  };
  console.error = (...args: unknown[]) => {
    originalError(...args);
    supportLog.add("error", "console", args.map(supportLogValue).join(" "));
  };

  const stopAppState = onAppStateChange((nextState) => {
    supportLog.add("info", "app", `App state -> ${nextState}`);
    if (nextState === "active") {
      logCurrentNetworkPath();
    } else {
      scheduleFlush();
    }
  });

  return () => {
    installed = false;
    console.warn = originalWarn;
    console.error = originalError;
    stopAppState();
    supportLog.setPersistHook(null);
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };
}

export function clearSupportLogCache(): void {
  supportLog.clear();
  void t3Platform()
    .removeCacheFiles(CACHE_FILE)
    .catch(() => undefined);
}
