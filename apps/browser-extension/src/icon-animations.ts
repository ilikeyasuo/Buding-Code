export const ICON_ANIMATIONS_KEY = "openbot.icon-animations.v1";
export const STILL_ICONS_ATTRIBUTE = "data-openbot-still-icons";

let enabled = true;
const listeners = new Set<(on: boolean) => void>();

function apply(on: boolean): void {
  enabled = on;
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.toggleAttribute(STILL_ICONS_ATTRIBUTE, !on);
  }
  for (const listener of listeners) {
    listener(on);
  }
}

export function getIconAnimations(): boolean {
  return enabled;
}

export function onIconAnimationsChange(listener: (on: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function syncIconAnimations(): () => void {
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && ICON_ANIMATIONS_KEY in changes) {
      apply(changes[ICON_ANIMATIONS_KEY]?.newValue !== false);
    }
  };
  chrome.storage.onChanged.addListener(changed);
  void chrome.storage.local.get(ICON_ANIMATIONS_KEY).then(
    (values) => apply(values[ICON_ANIMATIONS_KEY] !== false),
    () => undefined,
  );
  return () => {
    chrome.storage.onChanged.removeListener(changed);
  };
}

export function setIconAnimations(on: boolean): void {
  apply(on);
  void chrome.storage.local.set({ [ICON_ANIMATIONS_KEY]: on }).catch(() => undefined);
}
