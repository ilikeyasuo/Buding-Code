import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { t3Platform } from "../../platform/native.ts";
import {
  DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE,
  isOpenBotNotificationSound,
  registeredOpenBotNotificationSound,
  type OpenBotNotificationSound,
  type OpenBotNotificationSoundPreference,
} from "./openbotNotificationSounds.logic.ts";

export {
  DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE,
  isOpenBotNotificationSound,
  OPENBOT_ANDROID_SOUND_FILES,
  OPENBOT_NOTIFICATION_SOUND_FILES,
  OPENBOT_NOTIFICATION_SOUNDS,
  openBotAndroidChannelId,
  registeredOpenBotNotificationSound,
  type OpenBotNotificationSound,
  type OpenBotNotificationSoundPreference,
  type OpenBotPushNotificationSound,
} from "./openbotNotificationSounds.logic.ts";

const STORAGE_KEY = "t3code.openbot.notification-sound.v1";

export function openBotNotificationSoundLabel(
  sound: OpenBotNotificationSound,
  platform: string = Platform.OS,
): string {
  switch (sound) {
    case "openbot":
      return "OpenBot";
    case "warm":
      return msg("Warm");
    case "mech":
      return msg("Mechanical");
    case "bubble":
      return msg("Bubbly");
    case "press":
      return msg("Clicky");
    case "default":
      return platform === "android" ? msg("Android default") : msg("iOS default");
  }
}

function loadState(): OpenBotNotificationSoundPreference {
  try {
    const raw = t3Platform().getSecureItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE;
    const parsed = JSON.parse(raw) as Partial<OpenBotNotificationSoundPreference>;
    return {
      playSound: parsed.playSound !== false,
      sound: isOpenBotNotificationSound(parsed.sound)
        ? parsed.sound
        : DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE.sound,
    };
  } catch {
    return DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE;
  }
}

export const openbotNotificationSoundAtom = Atom.make<OpenBotNotificationSoundPreference>(
  loadState(),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:openbot-notification-sound"));

type RegistryLike = {
  get: <A>(atom: Atom.Atom<A>) => A;
  set: <A>(atom: Atom.Writable<A, A>, value: A) => void;
};

export function syncNativeOpenBotNotificationSound(
  preference: OpenBotNotificationSoundPreference,
): void {
  try {
    t3Platform().setOpenBotNotificationSound(registeredOpenBotNotificationSound(preference));
  } catch {}
}

function persistState(registry: RegistryLike, next: OpenBotNotificationSoundPreference): void {
  try {
    t3Platform().setSecureItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  syncNativeOpenBotNotificationSound(next);
  registry.set(openbotNotificationSoundAtom, next);
}

export function setOpenBotPlaySound(registry: RegistryLike, playSound: boolean): void {
  const current = registry.get(openbotNotificationSoundAtom);
  if (current.playSound === playSound) return;
  persistState(registry, { ...current, playSound });
}

export function setOpenBotNotificationSound(
  registry: RegistryLike,
  sound: OpenBotNotificationSound,
): void {
  const current = registry.get(openbotNotificationSoundAtom);
  if (current.sound === sound) return;
  persistState(registry, { ...current, sound });
}

export async function previewOpenBotNotificationSound(
  sound: OpenBotNotificationSound,
): Promise<void> {
  await t3Platform().previewNotificationSound(sound);
}
