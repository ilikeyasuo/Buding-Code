import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { hexToHsv, hsvToHex, type HsvColor } from "../../lib/color";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const CHAT_COLOR_PRESETS = [
  { id: "red", value: "#f75d59" },
  { id: "orange", value: "#eb7007" },
  { id: "yellow", value: "#e5a50a" },
  { id: "green", value: "#07b655" },
  { id: "cyan", value: "#0eafa2" },
  { id: "sky", value: "#06a8d3" },
  { id: "blue", value: "#4699fe" },
  { id: "indigo", value: "#8688ff" },
  { id: "violet", value: "#b474f4" },
  { id: "magenta", value: "#dc63c6" },
  { id: "pink", value: "#f05b93" },
] as const;

export type ChatColorPresetId = (typeof CHAT_COLOR_PRESETS)[number]["id"];

export const CHAT_COLOR_PRESET_LABELS: Readonly<Record<ChatColorPresetId, string | Msg>> = {
  red: msg({ context: "color name" })`Red`,
  orange: msg({ context: "color name" })`Orange`,
  yellow: msg({ context: "color name" })`Yellow`,
  green: msg({ context: "color name" })`Green`,
  cyan: msg({ context: "color name" })`Cyan`,
  sky: msg({ context: "color name" })`Sky blue`,
  blue: msg({ context: "color name" })`Blue`,
  indigo: msg({ context: "color name" })`Indigo`,
  violet: msg({ context: "color name" })`Violet`,
  magenta: msg({ context: "color name" })`Magenta`,
  pink: msg({ context: "color name" })`Pink`,
};

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const FALLBACK_HSV: HsvColor = { h: 215, s: 0.72, v: 0.96 };

function normalizeHex(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  const prefixed = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  return HEX_COLOR.test(prefixed) ? prefixed : null;
}

export function ChatColorDot({ color }: { readonly color: string | null }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-3.5 shrink-0 rounded-full border border-border/80",
        color === null && "bg-muted",
      )}
      style={color !== null ? { backgroundColor: color } : undefined}
    />
  );
}

export interface ChatColorPresetOption {
  readonly value: string;
  readonly label: string;
}

export interface ChatColorPopoverControlProps {
  readonly label: string;
  readonly clearLabel: string;
  readonly value: string | null;
  readonly presets: readonly ChatColorPresetOption[];
  readonly onChange: (value: string | null) => void;
  readonly transformCustomColor?: (hex: string) => string;
}

export function ChatColorPopoverControl({
  label,
  clearLabel,
  value,
  presets,
  onChange,
  transformCustomColor,
}: ChatColorPopoverControlProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(value ?? "");
  const [syncedValue, setSyncedValue] = useState(value);
  if (syncedValue !== value) {
    setSyncedValue(value);
    setHexDraft(value ?? "");
  }

  const hsv: HsvColor = value !== null && HEX_COLOR.test(value) ? hexToHsv(value) : FALLBACK_HSV;
  const presetMatch = value === null ? null : presets.find((preset) => preset.value === value);
  const displayName = value === null ? clearLabel : (presetMatch?.label ?? value.toUpperCase());

  const applyCustomHex = (hex: string) => {
    const next = transformCustomColor ? transformCustomColor(hex) : hex;
    setHexDraft(next);
    onChange(next);
  };

  const commitHexDraft = () => {
    if (hexDraft.trim() === "") {
      onChange(null);
      return;
    }
    const normalized = normalizeHex(hexDraft);
    if (normalized !== null) {
      applyCustomHex(normalized);
    } else {
      setHexDraft(value ?? "");
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button type="button" size="sm" variant="outline" aria-label={label}>
            <ChatColorDot color={value} />
            <span className="max-w-28 truncate">{displayName}</span>
          </Button>
        }
      />
      <PopoverPopup align="end" width="sm">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">{label}</span>
            {value !== null ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  onChange(null);
                  setHexDraft("");
                }}
              >
                <RotateCcwIcon className="size-3" />
                {clearLabel}
              </Button>
            ) : null}
          </div>

          <ColorSaturationValuePlane
            label={label}
            value={hsv}
            onChange={(next) => applyCustomHex(hsvToHex(next.h, next.s, next.v))}
          />

          <ColorHueSlider
            label={gt`${{ label }} hue`}
            value={hsv.h}
            onChange={(h) => applyCustomHex(hsvToHex(h, hsv.s, hsv.v))}
          />

          <div className="flex items-center gap-2">
            <ChatColorDot color={value} />
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                aria-label={gt`Hex color`}
                placeholder="#4699fe"
                spellCheck={false}
                value={hexDraft}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  setHexDraft(next);
                  const normalized = normalizeHex(next);
                  if (normalized !== null) applyCustomHex(normalized);
                }}
                onBlur={commitHexDraft}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitHexDraft();
                  }
                }}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">
              <T>Presets</T>
            </div>
            <div className="grid grid-cols-6 gap-1.5">
              {presets.map((preset) => {
                const selected = value?.toLowerCase() === preset.value.toLowerCase();
                return (
                  <SharedTooltipTrigger
                    key={preset.value}
                    label={preset.label}
                    render={
                      <button
                        type="button"
                        aria-label={preset.label}
                        aria-pressed={selected}
                        onClick={() => onChange(preset.value)}
                        className={cn(
                          "flex size-7 items-center justify-center rounded-full border border-border/70 transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          selected && "ring-2 ring-inset ring-foreground",
                        )}
                        style={{ backgroundColor: preset.value }}
                      >
                        {selected ? (
                          <CheckIcon
                            aria-hidden="true"
                            className="size-3.5 text-foreground drop-shadow-xs"
                          />
                        ) : null}
                      </button>
                    }
                  />
                );
              })}
            </div>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export interface OwnChatColorTriggerProps {
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
}

export function OwnChatColorTrigger({ value, onChange }: OwnChatColorTriggerProps) {
  const gt = useGT();
  const m = useMessages();
  const presets: ChatColorPresetOption[] = CHAT_COLOR_PRESETS.map((preset) => ({
    value: preset.value,
    label: m(CHAT_COLOR_PRESET_LABELS[preset.id]),
  }));
  return (
    <ChatColorPopoverControl
      label={gt`Your chat color`}
      clearLabel={gt({ context: "chat color choice" })`None`}
      value={value}
      presets={presets}
      onChange={onChange}
    />
  );
}
