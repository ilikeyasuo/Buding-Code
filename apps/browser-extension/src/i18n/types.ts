import type { enMessages } from "./locales/en.ts";

export type MessageKey = keyof typeof enMessages;
export type MessageCatalog = Readonly<Record<MessageKey, string>>;
export type TranslationVars = Readonly<Record<string, string | number>>;

export const SUPPORTED_LOCALES = [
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
  "pt-BR",
  "ru",
  "sv",
  "th",
  "tr",
  "zh",
  "zh-Hant",
] as const;

export type ExtensionLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = "system" | ExtensionLocale;

export interface LocaleOption {
  readonly id: LocalePreference;
  readonly label: string;
  readonly lang?: string;
}
