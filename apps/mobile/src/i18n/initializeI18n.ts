import { initializeGT } from "gt-react-native";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// Committed catalogs, so forks and offline installs never reach GT's CDN. English is the source.
// Required on demand: Metro runs every statically imported module at startup, and only one
// locale's catalog is ever used.
const CATALOGS: Readonly<Record<string, () => unknown>> = {
  ar: () => require("./translations/ar.json"),
  de: () => require("./translations/de.json"),
  es: () => require("./translations/es.json"),
  fr: () => require("./translations/fr.json"),
  he: () => require("./translations/he.json"),
  it: () => require("./translations/it.json"),
  ja: () => require("./translations/ja.json"),
  ko: () => require("./translations/ko.json"),
  nl: () => require("./translations/nl.json"),
  pl: () => require("./translations/pl.json"),
  "pt-BR": () => require("./translations/pt-BR.json"),
  ru: () => require("./translations/ru.json"),
  sv: () => require("./translations/sv.json"),
  th: () => require("./translations/th.json"),
  tr: () => require("./translations/tr.json"),
  zh: () => require("./translations/zh.json"),
  "zh-Hant": () => require("./translations/zh-Hant.json"),
};

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations: async (locale: string) => CATALOGS[locale]?.() ?? {},
});
