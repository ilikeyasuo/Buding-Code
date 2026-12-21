import { useSyncExternalStore } from "react";

export const TEXT_STYLE_OPTIONS = {
  textWeight: ["light", "regular", "medium"],
  letterSpacing: ["tight", "regular", "wide"],
  chatTextSize: ["small", "regular", "large", "larger"],
  chatLineSpacing: ["compact", "regular", "relaxed"],
} as const;

export type TextStyleSetting = keyof typeof TEXT_STYLE_OPTIONS;
export type TextStyleOption<Setting extends TextStyleSetting> =
  (typeof TEXT_STYLE_OPTIONS)[Setting][number];

export interface TextStylePreference {
  readonly textWeight: TextStyleOption<"textWeight">;
  readonly letterSpacing: TextStyleOption<"letterSpacing">;
  readonly chatTextSize: TextStyleOption<"chatTextSize">;
  readonly chatLineSpacing: TextStyleOption<"chatLineSpacing">;
}

export const DEFAULT_TEXT_STYLE: TextStylePreference = {
  textWeight: "regular",
  letterSpacing: "regular",
  chatTextSize: "regular",
  chatLineSpacing: "regular",
};

const TEXT_STYLE_STORAGE_KEY = "openbot:text-style";

const ROOT_ATTRIBUTE: Record<TextStyleSetting, string> = {
  textWeight: "data-openbot-text-weight",
  letterSpacing: "data-openbot-letter-spacing",
  chatTextSize: "data-openbot-chat-text-size",
  chatLineSpacing: "data-openbot-chat-line-spacing",
};

const TEXT_STYLE_SETTINGS: readonly TextStyleSetting[] = [
  "textWeight",
  "letterSpacing",
  "chatTextSize",
  "chatLineSpacing",
];

function isTextStyleOption<Setting extends TextStyleSetting>(
  setting: Setting,
  value: unknown,
): value is TextStyleOption<Setting> {
  return (TEXT_STYLE_OPTIONS[setting] as readonly unknown[]).includes(value);
}

function readStoredTextStyle(): TextStylePreference {
  if (typeof window === "undefined") return DEFAULT_TEXT_STYLE;
  try {
    const raw = window.localStorage.getItem(TEXT_STYLE_STORAGE_KEY);
    if (!raw) return DEFAULT_TEXT_STYLE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_TEXT_STYLE;
    const record = parsed as Record<string, unknown>;
    return {
      textWeight: isTextStyleOption("textWeight", record.textWeight)
        ? record.textWeight
        : DEFAULT_TEXT_STYLE.textWeight,
      letterSpacing: isTextStyleOption("letterSpacing", record.letterSpacing)
        ? record.letterSpacing
        : DEFAULT_TEXT_STYLE.letterSpacing,
      chatTextSize: isTextStyleOption("chatTextSize", record.chatTextSize)
        ? record.chatTextSize
        : DEFAULT_TEXT_STYLE.chatTextSize,
      chatLineSpacing: isTextStyleOption("chatLineSpacing", record.chatLineSpacing)
        ? record.chatLineSpacing
        : DEFAULT_TEXT_STYLE.chatLineSpacing,
    };
  } catch {
    return DEFAULT_TEXT_STYLE;
  }
}

let currentStyle: TextStylePreference = readStoredTextStyle();
const listeners = new Set<() => void>();

function applyTextStyleToDocument(style: TextStylePreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  for (const setting of TEXT_STYLE_SETTINGS) {
    const value = style[setting];
    if (value === DEFAULT_TEXT_STYLE[setting]) {
      root.removeAttribute(ROOT_ATTRIBUTE[setting]);
    } else {
      root.setAttribute(ROOT_ATTRIBUTE[setting], value);
    }
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== TEXT_STYLE_STORAGE_KEY) return;
    currentStyle = readStoredTextStyle();
    applyTextStyleToDocument(currentStyle);
    emit();
  };
  window.addEventListener("storage", onStorage);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", onStorage);
  });
}

export function syncTextStyle(): void {
  currentStyle = readStoredTextStyle();
  applyTextStyleToDocument(currentStyle);
}

export function setTextStyle(patch: Partial<TextStylePreference>): void {
  const next: TextStylePreference = { ...currentStyle, ...patch };
  currentStyle = next;
  applyTextStyleToDocument(next);
  try {
    window.localStorage.setItem(TEXT_STYLE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or sandbox errors.
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): TextStylePreference {
  return currentStyle;
}

export function useTextStyle(): TextStylePreference {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_TEXT_STYLE);
}
