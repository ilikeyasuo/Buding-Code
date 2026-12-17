import { createTranslate, type Translate } from "./packages/i18n/src/message";

// Only the four feed strings are needed on the host.
const messages = {
  en: {
    "routine.feed.calendarName": "OpenBot routines",
    "routine.feed.eventAgent": "Agent: {name}",
    "routine.feed.eventChannel": "Channel: {name}",
    "routine.feed.eventTimezone": "Time zone: {timezone}",
  },
  de: {
    "routine.feed.calendarName": "OpenBot-Routinen",
    "routine.feed.eventAgent": "Agent: {name}",
    "routine.feed.eventChannel": "Kanal: {name}",
    "routine.feed.eventTimezone": "Zeitzone: {timezone}",
  },
  es: {
    "routine.feed.calendarName": "Rutinas de OpenBot",
    "routine.feed.eventAgent": "Agente: {name}",
    "routine.feed.eventChannel": "Canal: {name}",
    "routine.feed.eventTimezone": "Zona horaria: {timezone}",
  },
  fr: {
    "routine.feed.calendarName": "Routines OpenBot",
    "routine.feed.eventAgent": "Agent : {name}",
    "routine.feed.eventChannel": "Canal : {name}",
    "routine.feed.eventTimezone": "Fuseau horaire : {timezone}",
  },
  ja: {
    "routine.feed.calendarName": "OpenBot のルーティン",
    "routine.feed.eventAgent": "エージェント: {name}",
    "routine.feed.eventChannel": "チャンネル: {name}",
    "routine.feed.eventTimezone": "タイムゾーン: {timezone}",
  },
  ko: {
    "routine.feed.calendarName": "OpenBot 루틴",
    "routine.feed.eventAgent": "에이전트: {name}",
    "routine.feed.eventChannel": "채널: {name}",
    "routine.feed.eventTimezone": "시간대: {timezone}",
  },
  pl: {
    "routine.feed.calendarName": "Rutyny OpenBot",
    "routine.feed.eventAgent": "Agent: {name}",
    "routine.feed.eventChannel": "Kanał: {name}",
    "routine.feed.eventTimezone": "Strefa czasowa: {timezone}",
  },
  pt: {
    "routine.feed.calendarName": "Rotinas do OpenBot",
    "routine.feed.eventAgent": "Agente: {name}",
    "routine.feed.eventChannel": "Canal: {name}",
    "routine.feed.eventTimezone": "Fuso horário: {timezone}",
  },
  ru: {
    "routine.feed.calendarName": "Регулярные задачи OpenBot",
    "routine.feed.eventAgent": "Агент: {name}",
    "routine.feed.eventChannel": "Канал: {name}",
    "routine.feed.eventTimezone": "Часовой пояс: {timezone}",
  },
  zh: {
    "routine.feed.calendarName": "OpenBot 自动化任务",
    "routine.feed.eventAgent": "助手：{name}",
    "routine.feed.eventChannel": "频道：{name}",
    "routine.feed.eventTimezone": "时区：{timezone}",
  },
  "zh-Hant": {
    "routine.feed.calendarName": "OpenBot 自動化任務",
    "routine.feed.eventAgent": "助手：{name}",
    "routine.feed.eventChannel": "頻道：{name}",
    "routine.feed.eventTimezone": "時區：{timezone}",
  },
  sv: {
    "routine.feed.calendarName": "OpenBot-rutiner",
    "routine.feed.eventAgent": "Agent: {name}",
    "routine.feed.eventChannel": "Kanal: {name}",
    "routine.feed.eventTimezone": "Tidszon: {timezone}",
  },
} as const;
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

export function localeDirection(locale: string): "ltr" | "rtl" {
  return locale === "ar" || locale === "he" ? "rtl" : "ltr";
}

export type AppTranslate = (key: string, params?: Record<string, string | number>) => string;

export function resolveLocale(locale?: string, _fallback?: string): TranslatedLocale {
  if (!locale) return "en";
  const normalized = locale.toLowerCase();
  if (
    normalized.startsWith("zh-hant") ||
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk")
  ) {
    return "zh-Hant";
  }
  const base = normalized.split("-")[0] ?? "en";
  return (TRANSLATED_LOCALES as readonly string[]).includes(base)
    ? (base as TranslatedLocale)
    : "en";
}

export function translateFor(locale?: string): AppTranslate {
  const language = resolveLocale(locale);
  const translation = Object.hasOwn(messages, language)
    ? messages[language as keyof typeof messages]
    : undefined;
  const base: Translate<typeof messages.en> = createTranslate({
    source: messages.en,
    translation,
    locale: language,
    sourceLocale: "en",
  });
  return (key, params) => {
    if (Object.hasOwn(messages.en, key)) {
      return base(key as keyof typeof messages.en, params as never);
    }
    if (!params) return key;
    return Object.entries(params).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      key,
    );
  };
}

export function routineFeedTranslation(): AppTranslate {
  const locale = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).maximize();
  return translateFor(
    locale.language === "zh" && locale.script === "Hant" ? "zh-Hant" : locale.language,
  );
}
