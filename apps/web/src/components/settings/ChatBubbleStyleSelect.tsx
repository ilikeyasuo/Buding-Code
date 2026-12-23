import { msg, useGT, useMessages, type Msg } from "gt-react";

import {
  OPENBOT_CHAT_BUBBLE_STYLES,
  type OpenBotChatBubbleStyle,
} from "../../lib/openbotPreferencesStore";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export const CHAT_BUBBLE_STYLE_LABELS: Readonly<Record<OpenBotChatBubbleStyle, string | Msg>> = {
  solid: msg({ context: "chat bubble style" })`Solid`,
  tint: msg({ context: "chat bubble style" })`Tint`,
  classic: msg({ context: "chat bubble style" })`Classic`,
};

function isBubbleStyle(value: string | null): value is OpenBotChatBubbleStyle {
  return OPENBOT_CHAT_BUBBLE_STYLES.some((style) => style === value);
}

export interface ChatBubbleStyleSelectProps {
  readonly value: OpenBotChatBubbleStyle;
  readonly onChange: (value: OpenBotChatBubbleStyle) => void;
}

export function ChatBubbleStyleSelect({ value, onChange }: ChatBubbleStyleSelectProps) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="w-full sm:w-40">
      <Select
        value={value}
        onValueChange={(next) => {
          if (isBubbleStyle(next)) onChange(next);
        }}
      >
        <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Your bubbles`}>
          <SelectValue>{m(CHAT_BUBBLE_STYLE_LABELS[value])}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {OPENBOT_CHAT_BUBBLE_STYLES.map((style) => (
            <SelectItem key={style} hideIndicator value={style}>
              {m(CHAT_BUBBLE_STYLE_LABELS[style])}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
