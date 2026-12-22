import { useSyncExternalStore } from "react";

export const CHAT_VISUAL_BACKDROP_STORAGE_KEY = "t3code:openbot-chat-backdrop:v1";
const CHAT_VISUAL_BACKDROP_EVENT = "t3code:openbot-chat-backdrop-change";

export interface ChatVisualBackdrop {
  readonly title: string;
  readonly html?: string | undefined;
  readonly src?: string | undefined;
  readonly updatedAt: string;
}

let cachedRaw: string | null | undefined;
let cachedParsed: ChatVisualBackdrop | null = null;

function parseBackdrop(raw: string | null): ChatVisualBackdrop | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const html =
      typeof record.html === "string" && record.html.length > 0 ? record.html : undefined;
    const src = typeof record.src === "string" && record.src.length > 0 ? record.src : undefined;
    if (!html && !src) return null;
    return {
      title: typeof record.title === "string" ? record.title : "",
      ...(html ? { html } : {}),
      ...(src ? { src } : {}),
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
    };
  } catch {
    return null;
  }
}

function readRaw(): string | null {
  try {
    return globalThis.localStorage?.getItem(CHAT_VISUAL_BACKDROP_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function readChatVisualBackdrop(): ChatVisualBackdrop | null {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedParsed = parseBackdrop(raw);
  }
  return cachedParsed;
}

function notifyBackdropChange(): void {
  cachedRaw = undefined;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHAT_VISUAL_BACKDROP_EVENT));
  }
}

export function setChatVisualBackdrop(backdrop: ChatVisualBackdrop): boolean {
  try {
    globalThis.localStorage?.setItem(CHAT_VISUAL_BACKDROP_STORAGE_KEY, JSON.stringify(backdrop));
    notifyBackdropChange();
    return true;
  } catch {
    return false;
  }
}

export function clearChatVisualBackdrop(): boolean {
  try {
    globalThis.localStorage?.removeItem(CHAT_VISUAL_BACKDROP_STORAGE_KEY);
    notifyBackdropChange();
    return true;
  } catch {
    return false;
  }
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CHAT_VISUAL_BACKDROP_STORAGE_KEY) {
      cachedRaw = undefined;
      listener();
    }
  };
  const onLocalChange = () => {
    cachedRaw = undefined;
    listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHAT_VISUAL_BACKDROP_EVENT, onLocalChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHAT_VISUAL_BACKDROP_EVENT, onLocalChange);
  };
}

export function useChatVisualBackdrop(): ChatVisualBackdrop | null {
  return useSyncExternalStore(subscribe, readChatVisualBackdrop, () => null);
}
