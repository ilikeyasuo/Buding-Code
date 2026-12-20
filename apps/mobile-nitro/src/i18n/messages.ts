import { nativeLanguageName, resolveLocaleSelection } from "@t3tools/client-runtime/locales";
import { initializeGT, m as gtM, setLocale, type M } from "gt-i18n";
import { useSyncExternalStore } from "react";

import gtConfig from "../../../mobile/gt.config.json" with { type: "json" };

export type MessageResolver = M;
export type LayoutDirection = "ltr" | "rtl";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;
export const SUPPORTED_LOCALES: ReadonlyArray<string> = [DEFAULT_LOCALE, ...gtConfig.locales];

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

export function rtlRowDirection(direction: LayoutDirection): "row" | "row-reverse" {
  return direction === "rtl" ? "row-reverse" : "row";
}

export function rtlTextAlign(direction: LayoutDirection): "start" | "end" {
  return direction === "rtl" ? "end" : "start";
}

// apps/mobile's committed catalogs: apps/mobile's gt.config.json scans this app too, so one
// `vp run i18n:generate` there keeps both apps' keys. English is the source and loads nothing.
const CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  ar: () => import("../../../mobile/src/i18n/translations/ar.json", { with: { type: "json" } }),
  de: () => import("../../../mobile/src/i18n/translations/de.json", { with: { type: "json" } }),
  es: () => import("../../../mobile/src/i18n/translations/es.json", { with: { type: "json" } }),
  fr: () => import("../../../mobile/src/i18n/translations/fr.json", { with: { type: "json" } }),
  he: () => import("../../../mobile/src/i18n/translations/he.json", { with: { type: "json" } }),
  it: () => import("../../../mobile/src/i18n/translations/it.json", { with: { type: "json" } }),
  ja: () => import("../../../mobile/src/i18n/translations/ja.json", { with: { type: "json" } }),
  ko: () => import("../../../mobile/src/i18n/translations/ko.json", { with: { type: "json" } }),
  nl: () => import("../../../mobile/src/i18n/translations/nl.json", { with: { type: "json" } }),
  pl: () => import("../../../mobile/src/i18n/translations/pl.json", { with: { type: "json" } }),
  "pt-BR": () =>
    import("../../../mobile/src/i18n/translations/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("../../../mobile/src/i18n/translations/ru.json", { with: { type: "json" } }),
  sv: () => import("../../../mobile/src/i18n/translations/sv.json", { with: { type: "json" } }),
  th: () => import("../../../mobile/src/i18n/translations/th.json", { with: { type: "json" } }),
  tr: () => import("../../../mobile/src/i18n/translations/tr.json", { with: { type: "json" } }),
  zh: () => import("../../../mobile/src/i18n/translations/zh.json", { with: { type: "json" } }),
  "zh-Hant": () =>
    import("../../../mobile/src/i18n/translations/zh-Hant.json", { with: { type: "json" } }),
};

let gtInitPromise: Promise<void> | undefined;

// Defer GT setup until Intl.Locale / Intl.PluralRules polyfills are installed before
// initializeGT() canonicalizes locales.
export function ensureGTInitialized(): Promise<void> {
  if (gtInitPromise !== undefined) return gtInitPromise;
  gtInitPromise = initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations: async (locale) => {
      const load = CATALOGS[locale];
      return load ? (await load()).default : {};
    },
  }).catch((error) => {
    gtInitPromise = undefined;
    throw error;
  });
  return gtInitPromise;
}

const listeners = new Set<() => void>();
let activeLocale = DEFAULT_LOCALE;
let formattingLocale = DEFAULT_LOCALE;
let layoutDirection: LayoutDirection = localeDirection(DEFAULT_LOCALE);
let requestedGeneration = 0;

// Hermes is slow to re-hash plain `msg("...")` strings during 120fps scrolling. In English a plain
// string is already the output; in other locales cache each plain string per active locale.
function makeResolver(locale: string): MessageResolver {
  if (locale === DEFAULT_LOCALE) {
    return ((message, values) => {
      if (message == null || typeof message === "string") return message;
      void ensureGTInitialized();
      return gtM(message, values);
    }) as MessageResolver;
  }
  const plainCache = new Map<string, string>();
  return ((message, values) => {
    if (message == null) return message;
    void ensureGTInitialized();
    if (typeof message === "string") {
      const cached = plainCache.get(message);
      if (cached !== undefined) return cached;
      const resolved = gtM(message, values);
      plainCache.set(message, resolved);
      return resolved;
    }
    return gtM(message, values);
  }) as MessageResolver;
}

let activeResolver = makeResolver(DEFAULT_LOCALE);

/**
 * Resolves a `msg()` message in the current UI language, at call time. For code outside React
 * (alerts, stores, notifications). Components use `useMessages()` so they re-render on a switch.
 */
export const m: MessageResolver = ((message, values) =>
  activeResolver(message, values)) as MessageResolver;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** `m` for render: the component re-renders, with a new resolver, when the language changes. */
export function useMessages(): MessageResolver {
  return useSyncExternalStore(subscribe, () => activeResolver);
}

/** The catalog locale in use, such as "de". */
export function useLocale(): string {
  return useSyncExternalStore(subscribe, () => activeLocale);
}

/** The active layout direction ("ltr" or "rtl") derived from the active locale. */
export function useLayoutDirection(): LayoutDirection {
  return useSyncExternalStore(subscribe, currentLayoutDirection);
}

/** Non-hook snapshot of the active layout direction ("ltr" or "rtl"). */
export function currentLayoutDirection(): LayoutDirection {
  return layoutDirection;
}

/** The device tag the chosen language matched (such as "de-AT"), for dates and numbers. */
export function useFormattingLocale(): string {
  return useSyncExternalStore(subscribe, currentFormattingLocale);
}

/** Non-hook snapshot of the active formatting locale for async helpers and stores. */
export function currentFormattingLocale(): string {
  return formattingLocale;
}

function resolveNitroLocaleSelection(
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

/** Activates the saved `language` setting; "system" follows `systemLocales`, the device's order. */
export async function applyLanguage(
  language: string,
  systemLocales: ReadonlyArray<string>,
): Promise<void> {
  const selection = resolveNitroLocaleSelection(language, systemLocales);
  const generation = ++requestedGeneration;
  await ensureGTInitialized();
  await setLocale(selection.catalogLocale);
  // A later call may have asked for another language while this catalog loaded.
  if (generation !== requestedGeneration) return;
  const nextDirection = localeDirection(selection.catalogLocale);
  if (
    selection.catalogLocale === activeLocale &&
    selection.formattingLocale === formattingLocale &&
    nextDirection === layoutDirection
  ) {
    return;
  }
  if (selection.catalogLocale !== activeLocale) {
    activeLocale = selection.catalogLocale;
    activeResolver = makeResolver(activeLocale);
  }
  formattingLocale = selection.formattingLocale;
  layoutDirection = nextDirection;
  for (const listener of listeners) listener();
}
