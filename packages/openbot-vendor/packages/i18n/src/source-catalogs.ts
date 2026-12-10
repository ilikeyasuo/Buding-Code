// T3 shim: T3 translates on the client, so the server carries OpenBot's English source text only.
import type { TranslatedLocale } from "./locale";
import type { PartialTranslation } from "./message";
import { source as en } from "./messages/en/source";

export function sourceTranslation(_locale: TranslatedLocale): PartialTranslation<typeof en> | undefined {
  return en;
}
