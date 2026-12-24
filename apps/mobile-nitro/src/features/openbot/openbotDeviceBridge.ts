import type {
  OpenBotHealthReadSpec,
  OpenBotHealthWriteSpec,
  OpenBotMobileLocationPayload,
} from "@t3tools/contracts/openbotMobileBridge";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";

const ALWAYS_ALLOW_PREFIX = "t3code.openbot.device-bridge.always.";

type DeviceBridgeCapability = "location" | "health_read" | "health_write";

function alwaysAllowKey(
  environmentId: string,
  agentId: string,
  capability: DeviceBridgeCapability,
): string {
  const safe = `${environmentId}.${agentId}.${capability}`.replace(/[^a-z0-9._-]/giu, "_");
  return `${ALWAYS_ALLOW_PREFIX}${safe}`.slice(0, 120);
}

export function isDeviceBridgeAlwaysAllowed(
  environmentId: string,
  agentId: string,
  capability: DeviceBridgeCapability,
): boolean {
  try {
    return t3Platform().getSecureItem(alwaysAllowKey(environmentId, agentId, capability)) === "1";
  } catch {
    return false;
  }
}

export function setDeviceBridgeAlwaysAllowed(
  environmentId: string,
  agentId: string,
  capability: DeviceBridgeCapability,
  allowed: boolean,
): void {
  try {
    const key = alwaysAllowKey(environmentId, agentId, capability);
    if (allowed) {
      t3Platform().setSecureItem(key, "1");
    } else {
      t3Platform().removeSecureItem(key);
    }
  } catch {}
}

export function isNativeLocationAvailable(): boolean {
  try {
    return t3Platform().isLocationAvailable();
  } catch {
    return false;
  }
}

export function isNativeHealthAvailable(): boolean {
  try {
    return t3Platform().isHealthAvailable();
  } catch {
    return false;
  }
}

export interface NativeLocationResult {
  readonly ok: boolean;
  readonly location?: OpenBotMobileLocationPayload;
  readonly permissionDenied?: boolean;
  readonly error?: string;
}

export interface NativeHealthReadResult {
  readonly ok: boolean;
  readonly healthData?: unknown;
  readonly noData?: ReadonlyArray<string>;
  readonly permissionDenied?: boolean;
  readonly error?: string;
}

export interface NativeHealthWriteResult {
  readonly ok: boolean;
  readonly savedCount?: number;
  readonly results?: ReadonlyArray<string>;
  readonly permissionDenied?: boolean;
  readonly error?: string;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function captureNativeLocation(
  mayAskPermission = true,
): Promise<NativeLocationResult> {
  try {
    const raw = await t3Platform().getCurrentLocation(mayAskPermission);
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      return { ok: false, error: m(msg("Invalid response from native location bridge.")) };
    }
    if (parsed.ok !== true) {
      return {
        ok: false,
        ...(parsed.permissionDenied === true ? { permissionDenied: true } : {}),
        error:
          typeof parsed.error === "string" && parsed.error.trim().length > 0
            ? parsed.error
            : m(msg("Location capture failed.")),
      };
    }
    const location: OpenBotMobileLocationPayload = {
      ...(typeof parsed.latitude === "number" && Number.isFinite(parsed.latitude)
        ? { latitude: parsed.latitude }
        : {}),
      ...(typeof parsed.longitude === "number" && Number.isFinite(parsed.longitude)
        ? { longitude: parsed.longitude }
        : {}),
      ...(typeof parsed.accuracyMeters === "number" && Number.isFinite(parsed.accuracyMeters)
        ? { accuracyMeters: parsed.accuracyMeters }
        : {}),
      ...(typeof parsed.capturedAt === "string" && parsed.capturedAt.length > 0
        ? { capturedAt: parsed.capturedAt }
        : {}),
      ...(typeof parsed.place === "string" && parsed.place.trim().length > 0
        ? { place: parsed.place.trim() }
        : {}),
    };
    if (location.latitude === undefined || location.longitude === undefined) {
      return { ok: false, error: m(msg("Location bridge returned incomplete coordinates.")) };
    }
    return { ok: true, location };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function readNativeHealthData(
  spec: OpenBotHealthReadSpec,
  mayAskPermission = true,
): Promise<NativeHealthReadResult> {
  try {
    const raw = await t3Platform().readHealthData(JSON.stringify(spec), mayAskPermission);
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      return { ok: false, error: m(msg("Invalid response from native health bridge.")) };
    }
    if (parsed.ok !== true) {
      return {
        ok: false,
        ...(parsed.permissionDenied === true ? { permissionDenied: true } : {}),
        error:
          typeof parsed.error === "string" && parsed.error.trim().length > 0
            ? parsed.error
            : m(msg("Health data read failed.")),
      };
    }
    const noData = Array.isArray(parsed.noData)
      ? parsed.noData.filter((item): item is string => typeof item === "string")
      : undefined;
    return {
      ok: true,
      healthData: parsed.healthData,
      ...(noData && noData.length > 0 ? { noData } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function writeNativeHealthData(
  spec: OpenBotHealthWriteSpec,
  mayAskPermission = true,
): Promise<NativeHealthWriteResult> {
  try {
    const raw = await t3Platform().writeHealthData(JSON.stringify(spec), mayAskPermission);
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      return { ok: false, error: m(msg("Invalid response from native health bridge.")) };
    }
    const savedCount =
      typeof parsed.savedCount === "number" && Number.isInteger(parsed.savedCount)
        ? parsed.savedCount
        : 0;
    const results = Array.isArray(parsed.results)
      ? parsed.results.filter((item): item is string => typeof item === "string")
      : undefined;
    if (parsed.ok !== true || savedCount <= 0) {
      return {
        ok: false,
        savedCount,
        ...(results ? { results } : {}),
        ...(parsed.permissionDenied === true ? { permissionDenied: true } : {}),
        error:
          typeof parsed.error === "string" && parsed.error.trim().length > 0
            ? parsed.error
            : m(msg("Health samples could not be saved.")),
      };
    }
    return {
      ok: true,
      savedCount,
      ...(results ? { results } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
