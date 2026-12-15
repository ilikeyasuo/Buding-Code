import { Context } from "effect";

export interface InboundFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  path?: string;
}

export const WhatsAppPostNeedsConfirmation = Context.Reference<boolean>("openbot/WhatsAppPostNeedsConfirmation", {
  defaultValue: () => false,
});
