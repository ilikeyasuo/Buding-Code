import { useAtomValue } from "@effect/atom-react";
import { msg, type Msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import type { QuickActionKind } from "../../state/preferences.logic.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { alert } from "../../ui/uikit.ts";
import { QUICK_ACTION_KINDS, QUICK_ACTION_LIMIT } from "../shortcuts/appShortcuts.ts";
import { republishAppShortcuts } from "../shortcuts/appShortcutsRuntime.ts";
import { Note, SettingsPage, ToggleRow } from "./controls.tsx";

const QUICK_ACTION_LABELS: Readonly<Record<QuickActionKind, string | Msg>> = {
  latestChat: msg("Latest chat"),
  secondChat: msg("Second latest chat"),
  schedule: msg("Schedule"),
  search: msg("Search"),
  share: msg("Share app"),
  support: msg("Support"),
};

export function QuickActionsScreen() {
  const m = useMessages();
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const kinds = preferences.quickActionKinds;
  const full = kinds.length >= QUICK_ACTION_LIMIT;

  const toggleKind = async (kind: QuickActionKind, enabled: boolean) => {
    if (enabled && !kinds.includes(kind) && full) return;
    const next = QUICK_ACTION_KINDS.filter((item) =>
      item === kind ? enabled : kinds.includes(item),
    );
    try {
      await savePreferences({ quickActionKinds: next });
      republishAppShortcuts();
    } catch {
      alert(m(msg("Quick Actions")), m(msg("Could not save quick actions. Try again.")));
    }
  };

  return (
    <SettingsPage>
      <GroupedSection>
        {QUICK_ACTION_KINDS.map((kind) => {
          const on = kinds.includes(kind);
          return (
            <ToggleRow
              key={kind}
              title={m(QUICK_ACTION_LABELS[kind])}
              value={on}
              disabled={!loaded || (!on && full)}
              onChange={(enabled) => void toggleKind(kind, enabled)}
            />
          );
        })}
      </GroupedSection>
      <Note>
        {m(
          msg`Touch and hold the app icon on your home screen to see these actions. You can turn on up to ${{ count: QUICK_ACTION_LIMIT }}.`,
        )}
      </Note>
    </SettingsPage>
  );
}
