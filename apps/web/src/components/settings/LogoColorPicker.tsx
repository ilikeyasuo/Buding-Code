import { msg, useGT, useMessages, type Msg } from "gt-react";
import { CheckIcon } from "lucide-react";

import {
  OPENBOT_LOGO_COLOR_HEX,
  OPENBOT_LOGO_COLORS,
  OPENBOT_LOGO_EYE_HEX,
  type OpenBotLogoColor,
} from "../../lib/openbotPreferencesStore";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const LOGO_COLOR_LABELS: Readonly<Record<OpenBotLogoColor, string | Msg>> = {
  lavender: msg({ context: "logo color" })`Lavender`,
  green: msg({ context: "logo color" })`Green`,
  gold: msg({ context: "logo color" })`Gold`,
  terracotta: msg({ context: "logo color" })`Terracotta`,
  blue: msg({ context: "logo color" })`Blue`,
  rose: msg({ context: "logo color" })`Rose`,
  pink: msg({ context: "logo color" })`Pink`,
  beige: msg({ context: "logo color" })`Beige`,
  gray: msg({ context: "logo color" })`Gray`,
  white: msg({ context: "logo color" })`White`,
};

export interface LogoColorPickerProps {
  readonly value: OpenBotLogoColor;
  readonly onChange: (value: OpenBotLogoColor) => void;
}

export function LogoColorPicker({ value, onChange }: LogoColorPickerProps) {
  const gt = useGT();
  const m = useMessages();
  return (
    <fieldset aria-label={gt`Logo color`} className="grid grid-cols-5 gap-1.5 border-0 p-0">
      {OPENBOT_LOGO_COLORS.map((color) => {
        const selected = value === color;
        const label = m(LOGO_COLOR_LABELS[color]);
        return (
          <SharedTooltipTrigger
            key={color}
            label={label}
            render={
              <button
                type="button"
                aria-label={label}
                aria-pressed={selected}
                onClick={() => onChange(color)}
                className={cn(
                  "flex size-7 items-center justify-center rounded-full border border-border/70 transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected && "ring-2 ring-inset ring-foreground",
                )}
                style={{
                  backgroundColor: OPENBOT_LOGO_COLOR_HEX[color],
                  color: OPENBOT_LOGO_EYE_HEX[color],
                }}
              >
                {selected ? <CheckIcon aria-hidden="true" className="size-3.5" /> : null}
              </button>
            }
          />
        );
      })}
    </fieldset>
  );
}
