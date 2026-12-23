import { getLanguage } from "obsidian";
import rawCatalogs from "./catalogs.json" with { type: "json" };

export const TRANSLATED_LOCALES = [
  "en",
  "ar",
  "de",
  "es",
  "fr",
  "he",
  "it",
  "ja",
  "ko",
  "nl",
  "pl",
  "pt",
  "ru",
  "th",
  "tr",
  "zh",
  "zh-Hant",
] as const;

export type TranslatedLocale = (typeof TRANSLATED_LOCALES)[number];
export type LayoutDirection = "ltr" | "rtl";

const TRADITIONAL_CHINESE_REGIONS: ReadonlySet<string> = new Set(["tw", "hk", "mo"]);
const RIGHT_TO_LEFT_LOCALES: ReadonlySet<TranslatedLocale> = new Set(["ar", "he"]);

function isTranslatedLocale(value: string): value is TranslatedLocale {
  return TRANSLATED_LOCALES.some((locale) => locale === value);
}

function chineseScript(subtags: readonly string[]): TranslatedLocale {
  if (subtags.includes("hans")) return "zh";
  if (
    subtags.includes("hant") ||
    subtags.some((subtag) => TRADITIONAL_CHINESE_REGIONS.has(subtag))
  ) {
    return "zh-Hant";
  }
  return "zh";
}

export function resolveLocale(systemLocale: string): TranslatedLocale {
  const subtags = systemLocale.toLowerCase().split(/[-_]/u);
  const language = subtags[0] ?? "";
  if (language === "zh") return chineseScript(subtags);
  if (language === "yue") return subtags.includes("hans") ? "zh" : "zh-Hant";
  return isTranslatedLocale(language) ? language : "en";
}

export function localeDirection(locale: TranslatedLocale): LayoutDirection {
  return RIGHT_TO_LEFT_LOCALES.has(locale) ? "rtl" : "ltr";
}

const EXTRA_MESSAGES = {
  "extension.obsidian.serverUrl": "Server URL",
  "extension.obsidian.serverUrlPlaceholder": "http://localhost:3773 or pairing URL",
  "extension.obsidian.token": "Access token or pairing code",
  "extension.obsidian.tokenPlaceholder": "Session Bearer token or pairing code",
  "extension.obsidian.tokenRequired": "Enter an access token or paste a pairing URL.",
  "extension.obsidian.invalidServerUrl": "Enter a valid http:// or https:// server URL.",
  "extension.obsidian.serverName": "Server name (optional)",
  "extension.obsidian.serverNameHint":
    "Connect to a Buding-Code server with a session Bearer token, pairing code, or pairing URL.",
  "extension.obsidian.connect": "Connect",
  "extension.obsidian.connecting": "Connecting…",
  "extension.obsidian.authFailed": "Could not authenticate with this server. Check your token.",
  "extension.obsidian.addServer": "Add server…",
  "extension.obsidian.unsupportedSocket": "This device does not support WebSocket connections.",
} as const;

type BaseCatalog = typeof rawCatalogs.en;
export type MessageKey = keyof BaseCatalog | keyof typeof EXTRA_MESSAGES;

const catalogs: Readonly<Record<TranslatedLocale, Readonly<Record<string, string>>>> = rawCatalogs;
const sourceCatalog: Readonly<Record<string, string>> = {
  ...rawCatalogs.en,
  ...EXTRA_MESSAGES,
};

function interpolate(text: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/gu, (placeholder, name: string) => {
    const value = params[name];
    return value === undefined ? placeholder : String(value);
  });
}

const locale = resolveLocale(getLanguage());
export const direction: LayoutDirection = localeDirection(locale);

export function t(key: MessageKey, params?: Readonly<Record<string, string | number>>): string {
  const translated = catalogs[locale]?.[key];
  const template = translated ?? sourceCatalog[key] ?? key;
  return interpolate(template, params);
}
