import { nativeLanguageName, resolveLocaleSelection } from "@t3tools/client-runtime/locales";
import gtConfig from "../../gt.config.json";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;
export const SUPPORTED_LOCALES: ReadonlyArray<string> = [DEFAULT_LOCALE, ...gtConfig.locales];

export type LayoutDirection = "ltr" | "rtl";

const RTL_LOCALES: ReadonlySet<string> = new Set(["ar", "he"]);

const EXTRA_NATIVE_LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  ar: "العربية",
  he: "עברית",
  it: "Italiano",
  nl: "Nederlands",
  th: "ไทย",
  tr: "Türkçe",
  "zh-Hant": "中文（繁體）",
};

const TRADITIONAL_CHINESE_TAG = /^(zh-(hant|tw|hk|mo)|yue)(?:-|_|$)/i;

export function mobileNativeLanguageName(locale: string): string {
  return EXTRA_NATIVE_LANGUAGE_NAMES[locale] ?? nativeLanguageName(locale);
}

export function isRtlLocale(locale: string): boolean {
  const base = locale.trim().toLowerCase().replaceAll("_", "-").split("-")[0] ?? "";
  return RTL_LOCALES.has(base);
}

export function localeDirection(locale: string): LayoutDirection {
  return isRtlLocale(locale) ? "rtl" : "ltr";
}

/** Resolves a saved language or device locale list, including Traditional Chinese regional tags. */
export function resolveMobileLocaleSelection(
  language: string,
  systemLocales: ReadonlyArray<string>,
): { readonly catalogLocale: string; readonly formattingLocale: string } {
  const normalizedSystem = systemLocales.map((tag) =>
    TRADITIONAL_CHINESE_TAG.test(tag.trim()) && !/hans/i.test(tag) ? "zh-Hant" : tag,
  );
  const selection = resolveLocaleSelection(
    language,
    normalizedSystem,
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
  // Preserve the original device tag for date/number formatting when a regional zh-TW/HK/MO tag matched.
  if (selection.catalogLocale === "zh-Hant" && !SUPPORTED_LOCALES.includes(language)) {
    const rawMatch = systemLocales.find(
      (tag) => TRADITIONAL_CHINESE_TAG.test(tag.trim()) && !/hans/i.test(tag),
    );
    if (rawMatch) {
      return {
        catalogLocale: selection.catalogLocale,
        formattingLocale: rawMatch.trim().replaceAll("_", "-"),
      };
    }
  }
  return selection;
}
