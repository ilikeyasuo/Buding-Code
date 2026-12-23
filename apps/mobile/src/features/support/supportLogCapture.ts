import { File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { AppState, Platform } from "react-native";

import {
  parseSupportLogCache,
  supportLog,
  supportLogCacheText,
  supportLogValue,
} from "./supportLog";

const CACHE_FILE_NAME = "openbot-support-log.jsonl";
const REDACTION_VERSION = "v1";
const FLUSH_DEBOUNCE_MS = 2_000;
const MEMORY_WARNING_GAP_MS = 30_000;

let installed = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastNetworkSummary: string | null = null;
let lastMemoryWarning = 0;

function cacheFile(): File {
  return new File(Paths.cache, CACHE_FILE_NAME);
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      cacheFile().write(supportLogCacheText(REDACTION_VERSION, supportLog.entries()));
    } catch {
      // Ignore cache write errors.
    }
  }, FLUSH_DEBOUNCE_MS);
}

async function logNetworkSnapshot(): Promise<void> {
  try {
    const state = await Network.getNetworkStateAsync();
    const kind = state.type ?? "unknown";
    const summary = `Network: ${state.isConnected ? "online" : "offline"} (${kind}, reachable=${String(state.isInternetReachable ?? "unknown")})`;
    if (summary === lastNetworkSummary) return;
    lastNetworkSummary = summary;
    supportLog.add(state.isConnected ? "info" : "warn", "network", summary);
  } catch {
    // Network status unavailable.
  }
}

/**
 * Installs app-lifetime support log capture: hydrates cached events, mirrors console warnings
 * and errors, and logs app lifecycle, memory warnings, and network transitions.
 */
export function installSupportLogCapture(): () => void {
  if (installed) return () => undefined;
  installed = true;

  try {
    const file = cacheFile();
    if (file.exists) {
      const text = file.textSync();
      const parsed = parseSupportLogCache(text, REDACTION_VERSION);
      supportLog.hydrate(parsed.entries);
      if (parsed.rewrite) {
        file.write(supportLogCacheText(REDACTION_VERSION, supportLog.entries()));
      }
    }
  } catch {
    // Ignore unreadable cache.
  }

  supportLog.setPersistHook(() => scheduleFlush());
  supportLog.add("info", "app", `Session started (${Platform.OS} ${String(Platform.Version)})`);
  void logNetworkSnapshot();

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

  const stateSub = AppState.addEventListener("change", (nextState) => {
    supportLog.add("info", "app", `App state -> ${nextState}`);
    if (nextState === "active") {
      void logNetworkSnapshot();
    } else {
      scheduleFlush();
    }
  });
  const memorySub = AppState.addEventListener("memoryWarning", () => {
    const now = Date.now();
    if (now - lastMemoryWarning < MEMORY_WARNING_GAP_MS) return;
    lastMemoryWarning = now;
    supportLog.add("warn", "app", "Low memory warning from the system");
  });

  return () => {
    installed = false;
    console.warn = originalWarn;
    console.error = originalError;
    stateSub.remove();
    memorySub.remove();
    supportLog.setPersistHook(null);
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };
}

export function clearSupportLogCache(): void {
  supportLog.clear();
  try {
    const file = cacheFile();
    if (file.exists) file.delete();
  } catch {
    // Ignore delete failures.
  }
}
