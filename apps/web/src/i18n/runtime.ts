import { onLocaleChange, setLocale } from "gt-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { DEFAULT_LOCALE, localeDirection, resolveWebLocaleSelection } from "./locales";

const listeners = new Set<() => void>();
let formattingLocale: string | undefined;
let requested: ReturnType<typeof resolveWebLocaleSelection> | undefined;
let pending = Promise.resolve();
let started = false;

function applyDocumentDirection(locale: string): void {
  if (typeof document === "undefined") return;
  const dir = localeDirection(locale);
  if (document.documentElement.dir !== dir) {
    document.documentElement.dir = dir;
  }
  if (document.documentElement.lang !== locale) {
    document.documentElement.lang = locale;
  }
}

async function activate(selection: ReturnType<typeof resolveWebLocaleSelection>): Promise<void> {
  let next = selection.formattingLocale;
  let activeLocale = selection.catalogLocale;
  try {
    await setLocale(selection.catalogLocale);
  } catch (error) {
    if (requested !== selection) return;
    console.warn("Could not load language", selection.catalogLocale, error);
    // A failed switch keeps the working catalog. On startup a stale cookie isn't a loaded catalog.
    if (started) return;
    await setLocale(DEFAULT_LOCALE);
    activeLocale = DEFAULT_LOCALE;
    next = undefined;
  }
  if (requested !== selection) return;
  started = true;
  applyDocumentDirection(activeLocale);
  applyFormatting(next);
}

function applyFormatting(next: string | undefined) {
  if (formattingLocale === next) return;
  formattingLocale = next;
  for (const listener of listeners) listener();
}

function applyLanguageSetting(): void {
  // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
  const selection = resolveWebLocaleSelection(
    getClientSettings().language,
    navigator.languages,
    window.desktopBridge?.getPreferredSystemLanguages(),
  );
  if (
    requested?.catalogLocale === selection.catalogLocale &&
    requested.formattingLocale === selection.formattingLocale
  )
    return;
  requested = selection;
  pending = activate(selection);
}

export function startI18n(): void {
  // GT notifies the provider before setLocale resolves; the same catalog can also change region without notifying.
  onLocaleChange((locale) => {
    applyDocumentDirection(locale);
    if (requested?.catalogLocale === locale) applyFormatting(requested.formattingLocale);
  });
  subscribeClientSettings(applyLanguageSetting);
  window.addEventListener("languagechange", applyLanguageSetting);
  applyLanguageSetting();
}

export async function whenLocaleReady(): Promise<void> {
  // Settings hydration can supersede the initial selection while its catalog loads.
  let current;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFormattingLocale(): string | undefined {
  return formattingLocale;
}
