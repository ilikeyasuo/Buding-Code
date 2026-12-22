import { useEffect } from "react";

import { useBotNotificationMatrixStore } from "../botNotificationMatrixStore";
import { type ActionSoundName, playActionSound } from "../lib/actionSounds";

const INTERACTIVE_SELECTOR =
  'button:not(:disabled),[role="button"]:not([aria-disabled="true"]),[role="switch"]:not([aria-disabled="true"]),[role="checkbox"]:not([aria-disabled="true"]),[role="tab"]:not([aria-disabled="true"]),[role="menuitem"]:not([aria-disabled="true"]),a[href],[data-cuelume-tap]';

function resolveSoundForElement(element: Element): ActionSoundName {
  const hint = element.getAttribute("data-cuelume-tap");
  if (
    hint === "tap" ||
    hint === "toggle" ||
    hint === "navigate" ||
    hint === "success" ||
    hint === "close"
  ) {
    return hint;
  }
  const role = element.getAttribute("role");
  if (role === "switch" || role === "checkbox") return "toggle";
  if (role === "tab" || element.tagName === "A") return "navigate";
  return "tap";
}

export function OpenBotActionSoundsCoordinator() {
  const soundFeedback = useBotNotificationMatrixStore((state) => state.soundFeedback ?? false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attach a passive document pointer listener only while Action Sounds feedback is enabled.
  useEffect(() => {
    if (!soundFeedback || typeof document === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const interactive = target.closest(INTERACTIVE_SELECTOR);
      if (!interactive) return;
      playActionSound(resolveSoundForElement(interactive));
    };
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
    };
  }, [soundFeedback]);

  return null;
}
