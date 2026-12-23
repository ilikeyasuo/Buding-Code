import { useAtomValue } from "@effect/atom-react";
import { msg, type Msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import type { MotionPreferences } from "../../state/preferences.logic.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ChoiceRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";

const ANIMATION_TOGGLES: ReadonlyArray<{
  readonly key: Exclude<keyof MotionPreferences, "allAnimations" | "composerResize">;
  readonly label: string | Msg;
  readonly footer: string | Msg;
}> = [
  {
    key: "agentFaces",
    label: msg("Agent faces"),
    footer: msg("Subtle expressions and ambient movement on agent avatars."),
  },
  {
    key: "textReveal",
    label: msg("Text reveal"),
    footer: msg("Smoothly fade in streaming assistant text as tokens arrive."),
  },
  {
    key: "searchTransitions",
    label: msg("Search transitions"),
    footer: msg("Animate transitions when opening and filtering search."),
  },
];

export function AnimationsScreen() {
  const m = useMessages();
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const motion = preferences.motionPreferences;
  const reduced = !motion.allAnimations;

  const updateMotion = (patch: Partial<MotionPreferences>) => {
    void savePreferences({ motionPreferences: { ...motion, ...patch } });
  };

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Motion"))}>
        <ChoiceRow
          title={m(msg("Full motion"))}
          description={m(msg("Enable smooth transitions and interactive motion effects."))}
          selected={motion.allAnimations}
          onPress={() => {
            if (loaded) updateMotion({ allAnimations: true });
          }}
        />
        <ChoiceRow
          title={m(msg("Reduced"))}
          description={m(msg("Minimize movement and transitions throughout the app."))}
          selected={!motion.allAnimations}
          onPress={() => {
            if (loaded) updateMotion({ allAnimations: false });
          }}
        />
      </GroupedSection>
      <Note>
        {m(msg("Choose reduced motion to tone down transitions and decorative animations."))}
      </Note>
      {ANIMATION_TOGGLES.map((item) => (
        <GroupedSection key={item.key} footer={m(item.footer)}>
          <ToggleRow
            title={m(item.label)}
            value={motion[item.key] && !reduced}
            disabled={!loaded || reduced}
            onChange={(enabled) => updateMotion({ [item.key]: enabled })}
          />
        </GroupedSection>
      ))}
    </SettingsPage>
  );
}
