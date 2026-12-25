import {
  DEFAULT_USAGE_WINDOW_PRESET,
  LegacyUsageWindowDaysSchema,
  UsageWindowPresetSchema,
  decodeUsageWindowPreset,
  type UsageWindowPreset,
} from "@t3tools/client-runtime/usage/usage-window-presets";
import { UsageProviderKind } from "@t3tools/contracts/usage";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "t3code:usage-page-preferences:v1";
const UsagePageMetricSchema = Schema.Literals(["cost", "tokens", "limits"]);
const UsagePagePreferencesSchema = Schema.Struct({
  metric: UsagePageMetricSchema,
  windowPreset: UsageWindowPresetSchema,
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
  savingsCollapsed: Schema.optional(Schema.Boolean),
  savingsPlans: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const StoredUsagePagePreferencesSchema = Schema.Struct({
  metric: UsagePageMetricSchema,
  windowPreset: Schema.optional(UsageWindowPresetSchema),
  windowDays: Schema.optional(LegacyUsageWindowDaysSchema),
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
  savingsCollapsed: Schema.optional(Schema.Boolean),
  savingsPlans: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type UsagePagePreferences = typeof UsagePagePreferencesSchema.Type;

const DEFAULT_PREFERENCES: UsagePagePreferences = {
  metric: "limits",
  windowPreset: DEFAULT_USAGE_WINDOW_PRESET,
};

function normalizePreferences(
  stored: typeof StoredUsagePagePreferencesSchema.Type,
): UsagePagePreferences {
  const windowPreset: UsageWindowPreset = decodeUsageWindowPreset(stored);
  return {
    metric: stored.metric,
    windowPreset,
    ...(stored.hiddenProviders !== undefined ? { hiddenProviders: stored.hiddenProviders } : {}),
    ...(stored.savingsCollapsed !== undefined ? { savingsCollapsed: stored.savingsCollapsed } : {}),
    ...(stored.savingsPlans !== undefined ? { savingsPlans: stored.savingsPlans } : {}),
  };
}

export function readUsagePagePreferences(): UsagePagePreferences {
  try {
    const stored = getLocalStorageItem(STORAGE_KEY, StoredUsagePagePreferencesSchema);
    return stored === null ? DEFAULT_PREFERENCES : normalizePreferences(stored);
  } catch (error) {
    console.error("Could not read Usage page preferences.", error);
    return DEFAULT_PREFERENCES;
  }
}

export function saveUsagePagePreferences(preferences: UsagePagePreferences): void {
  try {
    setLocalStorageItem(STORAGE_KEY, preferences, UsagePagePreferencesSchema);
  } catch (error) {
    console.error("Could not save Usage page preferences.", error);
  }
}
