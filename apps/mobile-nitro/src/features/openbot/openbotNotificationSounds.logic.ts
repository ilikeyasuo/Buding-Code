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

export const DEFAULT_OPENBOT_NOTIFICATION_SOUND_PREFERENCE: OpenBotNotificationSoundPreference = {
  playSound: true,
  sound: "openbot",
};

export function isOpenBotNotificationSound(value: unknown): value is OpenBotNotificationSound {
  return (
    typeof value === "string" && (OPENBOT_NOTIFICATION_SOUNDS as readonly string[]).includes(value)
  );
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
