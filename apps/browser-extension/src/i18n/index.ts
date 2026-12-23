import { enMessages } from "./locales/en.ts";
import {
  type ExtensionLocale,
  type LocaleOption,
  type LocalePreference,
  type MessageCatalog,
  type MessageKey,
  SUPPORTED_LOCALES,
  type TranslationVars,
} from "./types.ts";

export { SUPPORTED_LOCALES };
export type {
  ExtensionLocale,
  LocaleOption,
  LocalePreference,
  MessageCatalog,
  MessageKey,
  TranslationVars,
};

export const LOCALE_STORAGE_KEY = "openbot.locale.v1";

const RTL_LOCALES = new Set<string>(["ar", "he"]);
const TRADITIONAL_CHINESE_TAG = /^zh-(?:hant|tw|hk|mo)\b/i;

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { id: "system", label: "System default" },
  { id: "en", label: "English", lang: "en" },
  { id: "ar", label: "العربية", lang: "ar" },
  { id: "de", label: "Deutsch", lang: "de" },
  { id: "es", label: "Español", lang: "es" },
  { id: "fr", label: "Français", lang: "fr" },
  { id: "he", label: "עברית", lang: "he" },
  { id: "it", label: "Italiano", lang: "it" },
  { id: "ja", label: "日本語", lang: "ja" },
  { id: "ko", label: "한국어", lang: "ko" },
  { id: "nl", label: "Nederlands", lang: "nl" },
  { id: "pl", label: "Polski", lang: "pl" },
  { id: "pt-BR", label: "Português (Brasil)", lang: "pt-BR" },
  { id: "ru", label: "Русский", lang: "ru" },
  { id: "sv", label: "Svenska", lang: "sv" },
  { id: "th", label: "ไทย", lang: "th" },
  { id: "tr", label: "Türkçe", lang: "tr" },
  { id: "zh", label: "简体中文", lang: "zh-CN" },
  { id: "zh-Hant", label: "繁體中文", lang: "zh-TW" },
];

type CatalogLoader = () => Promise<{ readonly messages: MessageCatalog }>;

const LOADERS: Readonly<Record<Exclude<ExtensionLocale, "en">, CatalogLoader>> = {
  ar: () => import("./locales/ar.ts"),
  de: () => import("./locales/de.ts"),
  es: () => import("./locales/es.ts"),
  fr: () => import("./locales/fr.ts"),
  he: () => import("./locales/he.ts"),
  it: () => import("./locales/it.ts"),
  ja: () => import("./locales/ja.ts"),
  ko: () => import("./locales/ko.ts"),
  nl: () => import("./locales/nl.ts"),
  pl: () => import("./locales/pl.ts"),
  "pt-BR": () => import("./locales/pt-BR.ts"),
  ru: () => import("./locales/ru.ts"),
  sv: () => import("./locales/sv.ts"),
  th: () => import("./locales/th.ts"),
  tr: () => import("./locales/tr.ts"),
  zh: () => import("./locales/zh.ts"),
  "zh-Hant": () => import("./locales/zh-Hant.ts"),
};

const loadedCatalogs = new Map<ExtensionLocale, MessageCatalog>([["en", enMessages]]);
let preference: LocalePreference = "system";
let activeLocale: ExtensionLocale = "en";
const listeners = new Set<(locale: ExtensionLocale) => void>();

export function isSupportedLocale(value: string): value is ExtensionLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || (typeof value === "string" && isSupportedLocale(value));
}

export function localeDirection(locale: string): "rtl" | "ltr" {
  const base = locale.trim().toLowerCase().replaceAll("_", "-").split("-")[0] ?? "";
  return RTL_LOCALES.has(base) ? "rtl" : "ltr";
}

function matchTag(tag: string): ExtensionLocale | null {
  const normalized = tag.trim().replaceAll("_", "-");
  if (!normalized) return null;
  if (TRADITIONAL_CHINESE_TAG.test(normalized)) return "zh-Hant";
  const lower = normalized.toLowerCase();
  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === lower) return locale;
  }
  const base = lower.split("-")[0] ?? "";
  if (base === "pt") return "pt-BR";
  if (base === "zh") return "zh";
  for (const locale of SUPPORTED_LOCALES) {
    if (locale.toLowerCase() === base) return locale;
  }
  return null;
}

export function resolveExtensionLocale(
  pref: LocalePreference,
  browserLocales: readonly string[],
): ExtensionLocale {
  if (pref !== "system") return pref;
  for (const candidate of browserLocales) {
    const matched = matchTag(candidate);
    if (matched) return matched;
  }
  return "en";
}

export async function loadLocaleCatalog(locale: ExtensionLocale): Promise<MessageCatalog> {
  const cached = loadedCatalogs.get(locale);
  if (cached) return cached;
  if (locale === "en") return enMessages;
  const mod = await LOADERS[locale]();
  loadedCatalogs.set(locale, mod.messages);
  return mod.messages;
}

export function getActiveLocale(): ExtensionLocale {
  return activeLocale;
}

export function getLocalePreference(): LocalePreference {
  return preference;
}

export function onLocaleChange(listener: (locale: ExtensionLocale) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function t(key: MessageKey, vars?: TranslationVars): string {
  const catalog = loadedCatalogs.get(activeLocale) ?? enMessages;
  const template = catalog[key] ?? enMessages[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/gu, (_, name: string) =>
    name in vars ? String(vars[name]) : `{${name}}`,
  );
}

export function applyDocumentI18n(root: ParentNode = document): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = activeLocale;
    document.documentElement.dir = localeDirection(activeLocale);
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = el.dataset.i18n as MessageKey | undefined;
    if (key && key in enMessages) el.textContent = t(key);
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-placeholder]")) {
    const key = el.dataset.i18nPlaceholder as MessageKey | undefined;
    if (key && key in enMessages && "placeholder" in el) {
      (el as HTMLInputElement | HTMLTextAreaElement).placeholder = t(key);
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-aria-label]")) {
    const key = el.dataset.i18nAriaLabel as MessageKey | undefined;
    if (key && key in enMessages) el.setAttribute("aria-label", t(key));
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-title]")) {
    const key = el.dataset.i18nTitle as MessageKey | undefined;
    if (key && key in enMessages) el.title = t(key);
  }
}

function browserLocaleList(): readonly string[] {
  if (typeof navigator === "undefined") return ["en"];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : ["en"];
}

export async function applyLocalePreference(nextPref: LocalePreference): Promise<ExtensionLocale> {
  preference = nextPref;
  const resolved = resolveExtensionLocale(nextPref, browserLocaleList());
  await loadLocaleCatalog(resolved).catch(() => enMessages);
  activeLocale = resolved;
  if (typeof document !== "undefined") {
    applyDocumentI18n(document);
  }
  for (const listener of listeners) {
    listener(resolved);
  }
  return resolved;
}

export async function setLocalePreference(nextPref: LocalePreference): Promise<ExtensionLocale> {
  const resolved = await applyLocalePreference(nextPref);
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [LOCALE_STORAGE_KEY]: nextPref }).catch(() => undefined);
  }
  return resolved;
}

export async function initI18n(): Promise<ExtensionLocale> {
  let storedPref: LocalePreference = "system";
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const raw = await chrome.storage.local.get(LOCALE_STORAGE_KEY).catch(() => ({}));
    const candidate = (raw as Record<string, unknown>)[LOCALE_STORAGE_KEY];
    if (isLocalePreference(candidate)) {
      storedPref = candidate;
    }
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !(LOCALE_STORAGE_KEY in changes)) return;
      const next = changes[LOCALE_STORAGE_KEY]?.newValue;
      if (isLocalePreference(next) && next !== preference) {
        void applyLocalePreference(next);
      }
    });
  }
  return applyLocalePreference(storedPref);
}
