import { useEffect, useLayoutEffect, useRef } from "react";

import { t3Platform } from "../../platform/native.ts";
import type { HardwareKey } from "./browserKeys.ts";

/**
 * Registers the native hardware-keyboard responder on T3Platform while `enabled` is true.
 */
export function useBrowserHardwareKeys({
  enabled,
  onKey,
}: {
  readonly enabled: boolean;
  readonly onKey: (key: HardwareKey) => void;
}): void {
  const onKeyRef = useRef(onKey);
  useLayoutEffect(() => {
    onKeyRef.current = onKey;
  });

  useEffect(() => {
    if (!enabled) return;
    try {
      t3Platform().setBrowserHardwareKeyListener((key, text, modifiers) => {
        onKeyRef.current({ key, text, modifiers });
      });
    } catch {
      return;
    }
    return () => {
      try {
        t3Platform().setBrowserHardwareKeyListener(undefined);
      } catch {}
    };
  }, [enabled]);
}
