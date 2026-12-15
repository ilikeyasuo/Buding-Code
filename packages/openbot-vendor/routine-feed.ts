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
export type AppTranslate = Translate<typeof messages.en>;
export function routineFeedTranslation(): AppTranslate {
  const locale = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).maximize();
  const language =
    locale.language === "zh" && locale.script === "Hant" ? "zh-Hant" : locale.language;
  const translation = Object.hasOwn(messages, language)
    ? messages[language as keyof typeof messages]
    : undefined;
  return createTranslate({
    source: messages.en,
    translation,
    locale: language,
    sourceLocale: "en",
  });
}
