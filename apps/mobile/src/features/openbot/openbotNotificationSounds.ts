import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as Notifications from "expo-notifications";
import { getMessages, msg, type M } from "gt-react-native";
import { Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { setAndroidAlertNotificationSound } from "../agent-awareness/androidNotifications";

export const OPENBOT_NOTIFICATION_SOUNDS = [
  "openbot",
  "warm",
  "mech",
  "bubble",
  "press",
  "default",
] as const;

export type OpenBotNotificationSound = (typeof OPENBOT_NOTIFICATION_SOUNDS)[number];
export type OpenBotPushNotificationSound = OpenBotNotificationSound | "none";

export const OPENBOT_SOUND_PREVIEW_DATA_KEY = "openbotSoundPreview";

export const OPENBOT_NOTIFICATION_SOUND_FILES: Readonly<
  Record<Exclude<OpenBotNotificationSound, "default">, string>
> = {
  openbot: "openbot-task.wav",
  warm: "openbot-warm.wav",
  mech: "openbot-mech.wav",
  bubble: "openbot-bubble.wav",
  press: "openbot-press.wav",
};

export const OPENBOT_ANDROID_SOUND_FILES: Readonly<
  Record<Exclude<OpenBotNotificationSound, "default">, string>
> = {
  openbot: "openbot_task.wav",
  warm: "openbot_warm.wav",
  mech: "openbot_mech.wav",
  bubble: "openbot_bubble.wav",
  press: "openbot_press.wav",
};

export interface OpenBotNotificationSoundPreference {
  readonly playSound: boolean;
  readonly sound: OpenBotNotificationSound;
}

const STORAGE_KEY = "t3code.openbot.notification-sound.v1";

export const DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE: OpenBotNotificationSoundPreference = {
  playSound: true,
  sound: "openbot",
};

interface SecureStoreLike {
  readonly WHEN_UNLOCKED_THIS_DEVICE_ONLY?: unknown;
  readonly getItem?: (key: string, options?: Record<string, unknown>) => string | null;
  readonly setItem?: (key: string, value: string, options?: Record<string, unknown>) => void;
}

function loadSecureStore(): SecureStoreLike | null {
  try {
    const moduleName = "expo-secure-store";
    const req = (globalThis as { require?: (name: string) => unknown }).require;
    if (typeof req !== "function") return null;
    const loaded = req(moduleName) as SecureStoreLike | undefined;
    return loaded && typeof loaded.getItem === "function" && typeof loaded.setItem === "function"
      ? loaded
      : null;
  } catch {
    return null;
  }
}

export function isOpenBotNotificationSound(value: unknown): value is OpenBotNotificationSound {
  return (
    typeof value === "string" && (OPENBOT_NOTIFICATION_SOUNDS as readonly string[]).includes(value)
  );
}

function loadPersistedPreference(): OpenBotNotificationSoundPreference {
  try {
    const store = loadSecureStore();
    if (!store?.getItem) return DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE;
    const options =
      store.WHEN_UNLOCKED_THIS_DEVICE_ONLY !== undefined
        ? { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
        : undefined;
    const raw = store.getItem(STORAGE_KEY, options);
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

function persistPreference(next: OpenBotNotificationSoundPreference): void {
  try {
    const store = loadSecureStore();
    if (store?.setItem) {
      const options =
        store.WHEN_UNLOCKED_THIS_DEVICE_ONLY !== undefined
          ? { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
          : undefined;
      store.setItem(STORAGE_KEY, JSON.stringify(next), options);
    }
  } catch {}
  appAtomRegistry.set(openbotNotificationSoundAtom, next);
  setAndroidAlertNotificationSound(registeredOpenBotNotificationSound(next));
}

export const openbotNotificationSoundAtom = Atom.make<OpenBotNotificationSoundPreference>(
  loadPersistedPreference(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:openbot-notification-sound"));

export function useOpenBotNotificationSound(): OpenBotNotificationSoundPreference {
  return useAtomValue(openbotNotificationSoundAtom);
}

export function getOpenBotNotificationSound(): OpenBotNotificationSoundPreference {
  return appAtomRegistry.get(openbotNotificationSoundAtom);
}

export function setOpenBotPlaySound(playSound: boolean): void {
  const current = getOpenBotNotificationSound();
  if (current.playSound === playSound) return;
  persistPreference({ ...current, playSound });
}

export function setOpenBotNotificationSound(sound: OpenBotNotificationSound): void {
  const current = getOpenBotNotificationSound();
  if (current.sound === sound) return;
  persistPreference({ ...current, sound });
}

export function registeredOpenBotNotificationSound(
  preference: OpenBotNotificationSoundPreference,
): OpenBotPushNotificationSound {
  return preference.playSound ? preference.sound : "none";
}

export function openBotAndroidChannelId(sound: OpenBotNotificationSound | null): string {
  if (sound === null || sound === "default") return `openbot.sound.${sound ?? "none"}`;
  return `openbot.sound.${sound}.v2`;
}

export function openBotIosNotificationSound(
  preference: OpenBotNotificationSoundPreference,
): string | false {
  if (!preference.playSound) return false;
  if (preference.sound === "default") return "default";
  return OPENBOT_NOTIFICATION_SOUND_FILES[preference.sound];
}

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

export async function ensureOpenBotAndroidNotificationChannels(resolveMessage?: M): Promise<void> {
  if (Platform.OS !== "android") return;
  const m = resolveMessage ?? (await getMessages());
  for (const sound of Object.keys(OPENBOT_ANDROID_SOUND_FILES)) {
    await Notifications.deleteNotificationChannelAsync(`openbot.sound.${sound}`).catch(
      () => undefined,
    );
  }
  for (const sound of OPENBOT_NOTIFICATION_SOUNDS) {
    const label = m(openBotNotificationSoundLabel(sound, "android"));
    await Notifications.setNotificationChannelAsync(openBotAndroidChannelId(sound), {
      name: m(msg`Agent notifications (${{ sound: label }})`),
      importance: Notifications.AndroidImportance.HIGH,
      ...(sound === "default" ? {} : { sound: OPENBOT_ANDROID_SOUND_FILES[sound] }),
    });
  }
  await Notifications.setNotificationChannelAsync(openBotAndroidChannelId(null), {
    name: m(msg("Agent notifications (no sound)")),
    importance: Notifications.AndroidImportance.HIGH,
    sound: null,
    enableVibrate: false,
  });
  setAndroidAlertNotificationSound(
    registeredOpenBotNotificationSound(getOpenBotNotificationSound()),
  );
}

export function applyOpenBotSoundToLocalNotification(
  content: Notifications.NotificationContentInput,
  preference: OpenBotNotificationSoundPreference = getOpenBotNotificationSound(),
): {
  readonly content: Notifications.NotificationContentInput;
  readonly trigger: Notifications.NotificationTriggerInput;
} {
  if (Platform.OS === "android") {
    const resolved = preference.playSound ? preference.sound : null;
    return {
      content,
      trigger: { channelId: openBotAndroidChannelId(resolved) },
    };
  }
  return {
    content: {
      ...content,
      sound: openBotIosNotificationSound(preference),
    },
    trigger: null,
  };
}

export async function previewOpenBotNotificationSound(
  sound: OpenBotNotificationSound,
): Promise<void> {
  if (Platform.OS === "android") {
    await ensureOpenBotAndroidNotificationChannels();
    await Notifications.scheduleNotificationAsync({
      content: { data: { [OPENBOT_SOUND_PREVIEW_DATA_KEY]: true } },
      trigger: { channelId: openBotAndroidChannelId(sound) },
    });
    return;
  }
  if (Platform.OS === "ios") {
    await Notifications.scheduleNotificationAsync({
      content: {
        sound: sound === "default" ? "default" : OPENBOT_NOTIFICATION_SOUND_FILES[sound],
        data: { [OPENBOT_SOUND_PREVIEW_DATA_KEY]: true },
      },
      trigger: null,
    });
  }
}
