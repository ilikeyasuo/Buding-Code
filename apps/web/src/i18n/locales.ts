import { nativeLanguageName, resolveLocale } from "@t3tools/client-runtime/locales";

import gtConfig from "../../gt.config.json";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;
export const SUPPORTED_LOCALES: ReadonlyArray<string> = [DEFAULT_LOCALE, ...gtConfig.locales];

const EXTRA_NATIVE_LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  ar: "العربية",
  he: "עברית",
  it: "Italiano",
  nl: "Nederlands",
  th: "ไทย",
  tr: "Türkçe",
  "zh-Hant": "中文（繁體）",
};

const RTL_LANGUAGES = new Set(["ar", "he"]);
const TRADITIONAL_CHINESE_TAG = /^zh-(?:hant|tw|hk|mo)\b/i;

export function webNativeLanguageName(locale: string): string {
  return EXTRA_NATIVE_LANGUAGE_NAMES[locale] ?? nativeLanguageName(locale);
}

export function isRtlLocale(locale: string): boolean {
  const base = locale.trim().toLowerCase().replaceAll("_", "-").split("-")[0] ?? "";
  return RTL_LANGUAGES.has(base);
}

export function localeDirection(locale: string): "rtl" | "ltr" {
  return isRtlLocale(locale) ? "rtl" : "ltr";
}

function normalizeLocaleTag(tag: string): string {
  const normalized = tag.trim().replaceAll("_", "-");
  return TRADITIONAL_CHINESE_TAG.test(normalized) ? "zh-Hant" : normalized;
}

export function resolveWebLocaleSelection(
  language: string,
  browserLocales: ReadonlyArray<string>,
  // Packaged desktop pins `navigator.languages` to en-US; the OS list matches the native menus.
  systemLocales: ReadonlyArray<string> = [],
) {
  const sourceLocales = (systemLocales.length > 0 ? systemLocales : browserLocales).map(
    normalizeLocaleTag,
  );
  const catalogLocale = resolveLocale(
    normalizeLocaleTag(language),
    sourceLocales,
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
  // Undefined formats with the host locale: "system", and English over a regional English browser.
  const keepEnglishRegion =
    language === DEFAULT_LOCALE && /^en(?:-|$)/i.test(browserLocales[0] ?? "");
  const formattingLocale = language === catalogLocale && !keepEnglishRegion ? language : undefined;
  return { catalogLocale, formattingLocale };
}
