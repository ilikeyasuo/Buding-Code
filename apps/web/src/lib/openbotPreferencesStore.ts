import { useSyncExternalStore } from "react";

export const OPENBOT_INTERFACE_SIZES = [67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const;
export type OpenBotInterfaceSize = (typeof OPENBOT_INTERFACE_SIZES)[number];

export const OPENBOT_CHAT_BUBBLE_STYLES = ["solid", "tint", "classic"] as const;
export type OpenBotChatBubbleStyle = (typeof OPENBOT_CHAT_BUBBLE_STYLES)[number];

export const OPENBOT_LOGO_COLORS = [
  "rose",
  "terracotta",
  "gold",
  "green",
  "blue",
  "lavender",
  "pink",
  "beige",
  "gray",
  "white",
] as const;
export type OpenBotLogoColor = (typeof OPENBOT_LOGO_COLORS)[number];

export const OPENBOT_LOGO_COLOR_HEX: Readonly<Record<OpenBotLogoColor, `#${string}`>> = {
  lavender: "#d6adf2",
  green: "#7cc68a",
  gold: "#dcba70",
  terracotta: "#cb9071",
  blue: "#84adde",
  rose: "#d99293",
  pink: "#dba3bd",
  beige: "#edcec3",
  gray: "#b4b4b4",
  white: "#fefdff",
};

export const OPENBOT_LOGO_EYE_HEX: Readonly<Record<OpenBotLogoColor, `#${string}`>> = {
  lavender: "#040007",
  green: "#040007",
  gold: "#040007",
  terracotta: "#040007",
  blue: "#040007",
  rose: "#040007",
  pink: "#040007",
  beige: "#040007",
  gray: "#040007",
  white: "#040007",
};

export interface OpenBotPreferences {
  readonly showAgentSteps: boolean;
  readonly compactMessageActions: boolean;
  readonly restoreLastWorkspace: boolean;
  readonly keepRemoteSessions: boolean;
  readonly useGpu: boolean;
  readonly interfaceSize: OpenBotInterfaceSize;
  readonly chatBubbleStyle: OpenBotChatBubbleStyle;
  /** `#rrggbb`, or null for the theme default. */
  readonly ownChatColor: string | null;
  readonly chatBackgroundLight: string | null;
  readonly chatBackgroundDark: string | null;
  readonly logoColor: OpenBotLogoColor;
  /** Id of a built-in or custom backdrop; null shows no backdrop. */
  readonly chatBackdrop: string | null;
  readonly backgroundBlur: boolean;
  readonly movingFaces: boolean;
  readonly iconAnimations: boolean;
  readonly startupAnimation: boolean;
}

export type OpenBotPreferenceKey = keyof OpenBotPreferences;

export const DEFAULT_OPENBOT_PREFERENCES: OpenBotPreferences = {
  showAgentSteps: false,
  compactMessageActions: true,
  restoreLastWorkspace: true,
  keepRemoteSessions: true,
  useGpu: true,
  interfaceSize: 100,
  chatBubbleStyle: "solid",
  ownChatColor: null,
  chatBackgroundLight: null,
  chatBackgroundDark: null,
  logoColor: "lavender",
  chatBackdrop: null,
  backgroundBlur: true,
  movingFaces: true,
  iconAnimations: true,
  startupAnimation: true,
};

const STORAGE_KEY = "t3code:openbot-preferences:v1";
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isColor = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && HEX_COLOR.test(value));
const isOneOf =
  <T>(options: readonly T[]) =>
  (value: unknown): value is T =>
    options.includes(value as T);

const VALIDATORS: { readonly [Key in OpenBotPreferenceKey]: (value: unknown) => boolean } = {
  showAgentSteps: isBoolean,
  compactMessageActions: isBoolean,
  restoreLastWorkspace: isBoolean,
  keepRemoteSessions: isBoolean,
  useGpu: isBoolean,
  interfaceSize: isOneOf(OPENBOT_INTERFACE_SIZES),
  chatBubbleStyle: isOneOf(OPENBOT_CHAT_BUBBLE_STYLES),
  ownChatColor: isColor,
  chatBackgroundLight: isColor,
  chatBackgroundDark: isColor,
  logoColor: isOneOf(OPENBOT_LOGO_COLORS),
  chatBackdrop: (value) => value === null || (typeof value === "string" && value.length > 0),
  backgroundBlur: isBoolean,
  movingFaces: isBoolean,
  iconAnimations: isBoolean,
  startupAnimation: isBoolean,
};

function readStored(): OpenBotPreferences {
  if (typeof window === "undefined") return DEFAULT_OPENBOT_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OPENBOT_PREFERENCES;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_OPENBOT_PREFERENCES;
    const record = parsed as Record<string, unknown>;
    const next: Record<string, unknown> = { ...DEFAULT_OPENBOT_PREFERENCES };
    for (const key of Object.keys(VALIDATORS) as OpenBotPreferenceKey[]) {
      if (key in record && VALIDATORS[key](record[key])) next[key] = record[key];
    }
    return next as unknown as OpenBotPreferences;
  } catch {
    return DEFAULT_OPENBOT_PREFERENCES;
  }
}

let current = readStored();
const USE_GPU_AT_START = current.useGpu;
const listeners = new Set<() => void>();

const MOTION_OFF_ATTRIBUTES = {
  backgroundBlur: "data-openbot-no-blur",
  movingFaces: "data-openbot-still-faces",
  iconAnimations: "data-openbot-still-icons",
} as const;

function applyToDocument(preferences: OpenBotPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  for (const [key, attribute] of Object.entries(MOTION_OFF_ATTRIBUTES)) {
    root.toggleAttribute(attribute, !preferences[key as keyof typeof MOTION_OFF_ATTRIBUTES]);
  }
  root.setAttribute("data-openbot-bubble-style", preferences.chatBubbleStyle);
  const setVar = (name: string, value: string | null) =>
    value === null ? root.style.removeProperty(name) : root.style.setProperty(name, value);
  setVar("--openbot-own-chat-color", preferences.ownChatColor);
  setVar("--openbot-chat-background-light", preferences.chatBackgroundLight);
  setVar("--openbot-chat-background-dark", preferences.chatBackgroundDark);
  setVar("--openbot-logo-production", OPENBOT_LOGO_COLOR_HEX[preferences.logoColor]);
  setVar("--openbot-logo-production-eye", OPENBOT_LOGO_EYE_HEX[preferences.logoColor]);
  setVar(
    "--openbot-interface-scale",
    preferences.interfaceSize === 100 ? null : String(preferences.interfaceSize / 100),
  );
  setVar(
    "--window-buttons-scale",
    preferences.interfaceSize === 100 ? null : String(Math.max(1, 100 / preferences.interfaceSize)),
  );
  root.style.zoom = preferences.interfaceSize === 100 ? "" : `${preferences.interfaceSize}%`;
}

export const OPENBOT_PREFERENCES_CHANGED_EVENT = "t3code:openbot-preferences-changed";

function emit(): void {
  for (const listener of listeners) listener();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OPENBOT_PREFERENCES_CHANGED_EVENT));
  }
}

if (typeof window !== "undefined") {
  applyToDocument(current);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    current = readStored();
    applyToDocument(current);
    emit();
  };
  window.addEventListener("storage", onStorage);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", onStorage);
  });
}

export function getOpenBotUseGpuAtStart(): boolean {
  return USE_GPU_AT_START;
}

export function getOpenBotPreferences(): OpenBotPreferences {
  return current;
}

export function getOpenBotPreference<Key extends OpenBotPreferenceKey>(
  key: Key,
): OpenBotPreferences[Key] {
  return current[key];
}

export function setOpenBotPreference<Key extends OpenBotPreferenceKey>(
  key: Key,
  value: OpenBotPreferences[Key],
): void {
  if (!VALIDATORS[key](value) || current[key] === value) return;
  current = { ...current, [key]: value };
  applyToDocument(current);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Storage can be full or sandboxed; the in-memory value still applies for this session.
  }
  emit();
}

export function subscribeOpenBotPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenBotPreferences(): OpenBotPreferences {
  return useSyncExternalStore(
    subscribeOpenBotPreferences,
    getOpenBotPreferences,
    () => DEFAULT_OPENBOT_PREFERENCES,
  );
}

export function useOpenBotPreference<Key extends OpenBotPreferenceKey>(
  key: Key,
): OpenBotPreferences[Key] {
  return useOpenBotPreferences()[key];
}
