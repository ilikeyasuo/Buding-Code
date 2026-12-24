import type {
  OpenBotHealthMetricType,
  OpenBotHealthReadSpec,
  OpenBotHealthWriteSample,
  OpenBotHealthWriteSpec,
  OpenBotMobileLocationPayload,
} from "@t3tools/contracts/openbotMobileBridge";
import { requireOptionalNativeModule, type NativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const LAST_KNOWN_MAX_AGE_MS = 2 * 60_000;
const LOCATION_TIMEOUT_MS = 10_000;
const ACCURACY_LIMIT_METERS = 50_000;
const ALWAYS_ALLOW_PREFIX = "t3code.openbot.device-bridge.always.";
const STORE_OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

interface NativeLocationFix {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMeters?: number | null;
  readonly timestampMs: number;
  readonly place?: string | null;
}

declare class OpenBotLocationNativeModule extends NativeModule {
  isAvailable(): boolean;
  getForegroundPermissionStatus(): Promise<"granted" | "undetermined" | "blocked">;
  requestForegroundPermission(): Promise<"granted" | "undetermined" | "blocked">;
  getCurrentLocation(maxAgeMs: number, timeoutMs: number): Promise<NativeLocationFix | null>;
}

interface NativeHealthReadOptions {
  readonly types: readonly OpenBotHealthMetricType[];
  readonly start: number;
  readonly end: number;
  readonly interval: string;
}

interface NativeHealthWriteEntry {
  readonly type: OpenBotHealthMetricType;
  readonly value?: number;
  readonly start: number;
  readonly end?: number;
  readonly activity?: string;
}

declare class OpenBotHealthNativeModule extends NativeModule {
  isAvailable(): boolean;
  needsAuthorization(
    read: readonly OpenBotHealthMetricType[],
    write: readonly OpenBotHealthMetricType[],
  ): Promise<boolean>;
  requestAuthorization(
    read: readonly OpenBotHealthMetricType[],
    write: readonly OpenBotHealthMetricType[],
  ): Promise<void>;
  read(options: NativeHealthReadOptions): Promise<string>;
  write(entries: readonly NativeHealthWriteEntry[]): Promise<readonly string[]>;
}

const nativeLocation = requireOptionalNativeModule<OpenBotLocationNativeModule>("OpenBotLocation");
const nativeHealth = requireOptionalNativeModule<OpenBotHealthNativeModule>("OpenBotHealth");

export type DeviceBridgeCapability = "location" | "health_read" | "health_write";

function alwaysAllowKey(
  environmentId: string,
  agentId: string,
  capability: DeviceBridgeCapability,
): string {
  const safe = `${environmentId}.${agentId}.${capability}`.replace(/[^a-z0-9._-]/giu, "_");
  return `${ALWAYS_ALLOW_PREFIX}${safe}`.slice(0, 120);
}

const alwaysAllowCache = new Map<string, boolean>();

export function isDeviceBridgeAlwaysAllowed(
  environmentId: string,
  agentId: string,
  capability: DeviceBridgeCapability,
): boolean {
  const key = alwaysAllowKey(environmentId, agentId, capability);
  const cached = alwaysAllowCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const allowed = SecureStore.getItem(key, STORE_OPTIONS) === "1";
    alwaysAllowCache.set(key, allowed);
    return allowed;
  } catch {
    return false;
  }
}

export async function setDeviceBridgeAlwaysAllowed(
  environmentId: string,
  agentId: string,
  capability: DeviceBridgeCapability,
  allowed: boolean,
): Promise<void> {
  const key = alwaysAllowKey(environmentId, agentId, capability);
  alwaysAllowCache.set(key, allowed);
  try {
    if (allowed) {
      SecureStore.setItem(key, "1", STORE_OPTIONS);
    } else {
      await SecureStore.deleteItemAsync(key, STORE_OPTIONS);
      if (alwaysAllowCache.get(key) === true) {
        SecureStore.setItem(key, "1", STORE_OPTIONS);
      }
    }
  } catch {}
}

export function isNativeLocationAvailable(): boolean {
  try {
    return nativeLocation?.isAvailable() === true;
  } catch {
    return false;
  }
}

export function isNativeHealthAvailable(): boolean {
  if (Platform.OS !== "ios") return false;
  try {
    return nativeHealth?.isAvailable() === true;
  } catch {
    return false;
  }
}

export type NativeLocationReadOutcome =
  | { readonly status: "found"; readonly location: OpenBotMobileLocationPayload }
  | { readonly status: "denied" | "blocked" | "unavailable" | "failed" };

export async function readNativeLocation(
  mayAskPermission: boolean,
): Promise<NativeLocationReadOutcome> {
  if (!nativeLocation || !isNativeLocationAvailable()) {
    return { status: "unavailable" };
  }
  try {
    let permission = await nativeLocation.getForegroundPermissionStatus();
    if (permission === "blocked") return { status: "blocked" };
    if (permission !== "granted") {
      if (!mayAskPermission) return { status: "denied" };
      permission = await nativeLocation.requestForegroundPermission();
      if (permission === "blocked") return { status: "blocked" };
      if (permission !== "granted") return { status: "denied" };
    }
    const fix = await nativeLocation.getCurrentLocation(LAST_KNOWN_MAX_AGE_MS, LOCATION_TIMEOUT_MS);
    if (!fix || !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) {
      return { status: "failed" };
    }
    const accuracyMeters =
      typeof fix.accuracyMeters === "number" &&
      Number.isFinite(fix.accuracyMeters) &&
      fix.accuracyMeters >= 0
        ? Math.min(fix.accuracyMeters, ACCURACY_LIMIT_METERS)
        : undefined;
    const capturedAt = Number.isFinite(fix.timestampMs)
      ? new Date(fix.timestampMs).toISOString()
      : new Date().toISOString();
    const place =
      typeof fix.place === "string" && fix.place.trim().length > 0 ? fix.place.trim() : undefined;
    return {
      status: "found",
      location: {
        latitude: fix.latitude,
        longitude: fix.longitude,
        ...(accuracyMeters !== undefined ? { accuracyMeters } : {}),
        ...(place !== undefined ? { place } : {}),
        capturedAt,
      },
    };
  } catch {
    return { status: "failed" };
  }
}

export type NativeHealthReadOutcome =
  | {
      readonly status: "shared";
      readonly healthData: unknown;
      readonly noData: readonly string[];
    }
  | { readonly status: "unavailable" | "needsPermission" | "failed" };

function parseDateMs(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function collectEmptyMetrics(
  payload: unknown,
  requestedTypes: readonly OpenBotHealthMetricType[],
): string[] {
  if (typeof payload !== "object" || payload === null) return [...requestedTypes];
  const record = payload as Record<string, unknown>;
  const totals = (
    typeof record.totals === "object" && record.totals !== null ? record.totals : {}
  ) as Record<string, unknown>;
  const ranges = (
    typeof record.ranges === "object" && record.ranges !== null ? record.ranges : {}
  ) as Record<string, unknown>;
  const noData: string[] = [];

  for (const metric of requestedTypes) {
    if (metric === "sleep") {
      const series = Array.isArray(record.sleep) ? record.sleep : [];
      if (!series.some((entry) => entry !== null)) noData.push(metric);
      continue;
    }
    if (metric === "workouts") {
      const workouts = Array.isArray(record.workouts) ? record.workouts : [];
      if (workouts.length === 0) noData.push(metric);
      continue;
    }
    const candidate = totals[metric] ?? ranges[metric];
    if (!Array.isArray(candidate) || !candidate.some((entry) => entry !== null)) {
      noData.push(metric);
    }
  }
  return noData;
}

export async function readNativeHealth(
  spec: OpenBotHealthReadSpec,
  mayAskPermission: boolean,
): Promise<NativeHealthReadOutcome> {
  if (!nativeHealth || !isNativeHealthAvailable()) {
    return { status: "unavailable" };
  }
  const start = parseDateMs(spec.startDate);
  const end = parseDateMs(spec.endDate);
  if (start === null || end === null || end < start || spec.types.length === 0) {
    return { status: "failed" };
  }
  try {
    if (await nativeHealth.needsAuthorization(spec.types, [])) {
      if (!mayAskPermission) return { status: "needsPermission" };
      await nativeHealth.requestAuthorization(spec.types, []);
    }
    const raw = await nativeHealth.read({
      types: spec.types,
      start,
      end,
      interval: spec.groupBy ?? "day",
    });
    const healthData = JSON.parse(raw) as unknown;
    const noData = collectEmptyMetrics(healthData, spec.types);
    return { status: "shared", healthData, noData };
  } catch {
    return { status: "failed" };
  }
}

export type NativeHealthWriteOutcome =
  | { readonly status: "saved"; readonly savedCount: number; readonly deniedCount: number }
  | { readonly status: "denied" | "unavailable" | "needsPermission" | "failed" };

function mapWriteSample(sample: OpenBotHealthWriteSample): NativeHealthWriteEntry | null {
  const start = parseDateMs(sample.startDate);
  if (start === null) return null;
  const end = sample.endDate ? parseDateMs(sample.endDate) : null;
  if (sample.endDate && end === null) return null;
  return {
    type: sample.type,
    value: sample.value,
    start,
    ...(end !== null ? { end } : {}),
    ...(sample.type === "workouts" && sample.note ? { activity: sample.note } : {}),
  };
}

export async function writeNativeHealth(
  spec: OpenBotHealthWriteSpec,
  mayAskPermission: boolean,
): Promise<NativeHealthWriteOutcome> {
  if (!nativeHealth || !isNativeHealthAvailable()) {
    return { status: "unavailable" };
  }
  if (spec.samples.length === 0) {
    return { status: "failed" };
  }
  const mapped: NativeHealthWriteEntry[] = [];
  for (const sample of spec.samples) {
    const entry = mapWriteSample(sample);
    if (!entry) return { status: "failed" };
    mapped.push(entry);
  }
  const writeTypes = [...new Set(spec.samples.map((sample) => sample.type))];
  try {
    if (await nativeHealth.needsAuthorization([], writeTypes)) {
      if (!mayAskPermission) return { status: "needsPermission" };
      await nativeHealth.requestAuthorization([], writeTypes);
    }
    const results = await nativeHealth.write(mapped);
    const savedCount = results.filter((item) => item === "saved").length;
    const deniedCount = results.filter((item) => item === "denied").length;
    if (savedCount > 0) {
      return { status: "saved", savedCount, deniedCount };
    }
    if (deniedCount > 0) {
      return { status: "denied" };
    }
    return { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}
