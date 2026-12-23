import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useRef } from "react";

import {
  CHAT_BACKDROP_SCENES,
  type ChatBackdropChoice,
  type ChatBackdropScene,
  type CustomBackdropSummary,
  customBackdropChoice,
  customBackdropId,
  isChatBackdropChoice,
  isChatBackdropScene,
} from "../../lib/openbotCustomBackdropsPreference";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type BackdropOption = ChatBackdropChoice | "none";

export const CHAT_BACKDROP_SCENE_LABELS: Readonly<Record<ChatBackdropScene, string | Msg>> = {
  pond: msg("Koi pond"),
  jellyfish: msg("Jellyfish"),
  sunset: msg("Retro sunset"),
  snowfall: msg("Snowfall"),
  fireflies: msg("Fireflies"),
  coast: msg("Neon coast"),
};

export interface ChatBackdropSelectProps {
  readonly value: ChatBackdropChoice | null;
  readonly onChange: (value: ChatBackdropChoice | null, label: string) => void;
  readonly custom: readonly CustomBackdropSummary[];
  readonly accept: string;
  readonly onUpload: (file: File) => void;
  readonly onRemove: (id: string) => void;
  readonly busy?: boolean;
}

export function ChatBackdropSelect({
  value,
  onChange,
  custom,
  accept,
  onUpload,
  onRemove,
  busy = false,
}: ChatBackdropSelectProps) {
  const gt = useGT();
  const m = useMessages();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const options: BackdropOption[] = [
    "none",
    ...CHAT_BACKDROP_SCENES,
    ...custom.map((backdrop) => customBackdropChoice(backdrop.id)),
  ];
  const names = new Map(custom.map((backdrop) => [backdrop.id, backdrop.name]));
  const noneLabel = gt({ context: "chat backdrop choice" })`None`;

  const labelFor = (option: BackdropOption | undefined): string => {
    if (option === undefined || option === "none") return noneLabel;
    if (isChatBackdropScene(option)) return m(CHAT_BACKDROP_SCENE_LABELS[option]);
    return names.get(customBackdropId(option) ?? "") ?? noneLabel;
  };

  const selected: BackdropOption = value !== null && options.includes(value) ? value : "none";
  const selectedCustomId = selected === "none" ? null : customBackdropId(selected);

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <input
        ref={fileInputRef}
        hidden
        type="file"
        tabIndex={-1}
        aria-label={gt`Upload backdrop`}
        accept={accept}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onUpload(file);
        }}
      />
      {selectedCustomId !== null ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => onRemove(selectedCustomId)}
        >
          <T>Remove</T>
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => fileInputRef.current?.click()}
      >
        <T>Upload…</T>
      </Button>
      <div className="w-40">
        <Select
          value={selected}
          onValueChange={(next) => {
            if (!next) return;
            if (next === "none") {
              onChange(null, noneLabel);
              return;
            }
            if (isChatBackdropChoice(next)) {
              onChange(next, labelFor(next));
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Backdrop`}>
            <SelectValue>{labelFor(selected)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {options.map((option) => (
              <SelectItem key={option} hideIndicator value={option}>
                {labelFor(option)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}
