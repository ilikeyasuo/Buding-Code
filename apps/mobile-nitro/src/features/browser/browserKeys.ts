import type { PreviewStreamInput } from "@t3tools/client-runtime/preview/server-browser-stream";

const HARDWARE_NAMED_KEYS = [
  "Backspace",
  "Delete",
  "Enter",
  "Tab",
  "Escape",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
] as const;

export type BrowserNamedKey = (typeof HARDWARE_NAMED_KEYS)[number];

const NAMED_KEY_CODES: Readonly<Record<BrowserNamedKey, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

export interface HardwareKey {
  readonly key: string;
  readonly text: string;
  readonly modifiers: number;
}

export const BROWSER_VIEW_MAX_CLIPBOARD_TEXT = 65_536;
const CONTROL_MODIFIER = 2;
const META_MODIFIER = 4;
const SHORTCUT_MODIFIERS = CONTROL_MODIFIER | META_MODIFIER;

function domCode(character: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- DOM KeyboardEvent.code value.
  if (/^[a-z]$/iu.test(character)) return `Key${character.toUpperCase()}`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- DOM KeyboardEvent.code value.
  if (/^[0-9]$/u.test(character)) return `Digit${character}`;
  if (character === " ") return "Space";
  return "";
}

function domKeyCode(character: string): number | undefined {
  if (/^[a-z0-9 ]$/iu.test(character)) return character.toUpperCase().charCodeAt(0);
  return undefined;
}

export function isBrowserNamedKey(key: string): key is BrowserNamedKey {
  return (HARDWARE_NAMED_KEYS as readonly string[]).includes(key);
}

function isShortcut(modifiers: number): boolean {
  return (modifiers & SHORTCUT_MODIFIERS) !== 0;
}

export function namedKeyInputs(key: BrowserNamedKey, modifiers = 0): PreviewStreamInput[] {
  const keyCode = NAMED_KEY_CODES[key];
  const text = key === "Enter" && !isShortcut(modifiers) ? "\r" : undefined;
  return [
    {
      type: "key",
      action: "down",
      key,
      code: key,
      keyCode,
      ...(text !== undefined ? { text } : {}),
      modifiers,
    },
    { type: "key", action: "up", key, code: key, keyCode, modifiers },
  ];
}

export function hardwareClipboardAction({
  key,
  text,
  modifiers,
}: HardwareKey): "copy" | "paste" | null {
  if (key || !isShortcut(modifiers) || (modifiers & ~SHORTCUT_MODIFIERS) !== 0) return null;
  const letter = text.toLowerCase();
  if (letter === "v") return "paste";
  if (letter === "c") return "copy";
  return null;
}

export function typedTextInputs(text: string): PreviewStreamInput[] {
  return Array.from(text).flatMap((character): PreviewStreamInput[] => {
    if (character === "\n" || character === "\r") return namedKeyInputs("Enter");
    if (character === "\t") return namedKeyInputs("Tab");
    const code = domCode(character);
    const keyCode = domKeyCode(character);
    return [
      {
        type: "key",
        action: "down",
        key: character,
        code,
        ...(keyCode !== undefined ? { keyCode } : {}),
        text: character,
        modifiers: 0,
      },
      {
        type: "key",
        action: "up",
        key: character,
        code,
        ...(keyCode !== undefined ? { keyCode } : {}),
        modifiers: 0,
      },
    ];
  });
}

export function hardwareKeyInputs({ key, text, modifiers }: HardwareKey): PreviewStreamInput[] {
  if (key) return isBrowserNamedKey(key) ? namedKeyInputs(key, modifiers) : [];
  if (!isShortcut(modifiers)) return typedTextInputs(text);
  const letter = text.toLowerCase();
  const code = domCode(letter);
  const keyCode = domKeyCode(letter);
  return [
    {
      type: "key",
      action: "down",
      key: letter,
      code,
      ...(keyCode !== undefined ? { keyCode } : {}),
      modifiers,
    },
    {
      type: "key",
      action: "up",
      key: letter,
      code,
      ...(keyCode !== undefined ? { keyCode } : {}),
      modifiers,
    },
  ];
}

export function boundedPasteText(text: string): string {
  let pasted = "";
  for (const character of Array.from(text.slice(0, BROWSER_VIEW_MAX_CLIPBOARD_TEXT + 1))) {
    if (pasted.length + character.length > BROWSER_VIEW_MAX_CLIPBOARD_TEXT) break;
    pasted += character;
  }
  return pasted;
}
