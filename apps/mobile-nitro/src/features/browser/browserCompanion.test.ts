import { describe, expect, it } from "vite-plus/test";

import {
  openBotAndroidChannelId,
  OPENBOT_ANDROID_SOUND_FILES,
  OPENBOT_NOTIFICATION_SOUND_FILES,
  OPENBOT_NOTIFICATION_SOUNDS,
  registeredOpenBotNotificationSound,
} from "../openbot/openbotNotificationSounds.logic.ts";
import { hardwareClipboardAction, hardwareKeyInputs, namedKeyInputs } from "./browserKeys.ts";
import { browserPermissionSite, parseAuthDialogMessage } from "./browserOverlayLogic.ts";

describe("browser companion overlays & notification sounds (nitro)", () => {
  it("maps OpenBot notification sounds and Android channel IDs 1:1", () => {
    expect(OPENBOT_NOTIFICATION_SOUNDS).toEqual([
      "openbot",
      "warm",
      "mech",
      "bubble",
      "press",
      "default",
    ]);
    expect(OPENBOT_NOTIFICATION_SOUND_FILES.openbot).toBe("openbot-task.wav");
    expect(OPENBOT_ANDROID_SOUND_FILES.openbot).toBe("openbot_task.wav");
    expect(openBotAndroidChannelId("openbot")).toBe("openbot.sound.openbot.v2");
    expect(openBotAndroidChannelId("default")).toBe("openbot.sound.default");
    expect(openBotAndroidChannelId(null)).toBe("openbot.sound.none");
    expect(registeredOpenBotNotificationSound({ playSound: true, sound: "warm" })).toBe("warm");
    expect(registeredOpenBotNotificationSound({ playSound: false, sound: "warm" })).toBe("none");
  });

  it("forwards hardware keys and clipboard shortcuts", () => {
    expect(namedKeyInputs("Backspace")).toEqual([
      {
        type: "key",
        action: "down",
        key: "Backspace",
        code: "Backspace",
        keyCode: 8,
        modifiers: 0,
      },
      { type: "key", action: "up", key: "Backspace", code: "Backspace", keyCode: 8, modifiers: 0 },
    ]);
    expect(hardwareKeyInputs({ key: "", text: "k", modifiers: 2 })).toEqual([
      { type: "key", action: "down", key: "k", code: "KeyK", keyCode: 75, modifiers: 2 },
      { type: "key", action: "up", key: "k", code: "KeyK", keyCode: 75, modifiers: 2 },
    ]);
    expect(hardwareClipboardAction({ key: "", text: "v", modifiers: 2 })).toBe("paste");
  });

  it("parses auth challenge messages and geolocation origins", () => {
    expect(parseAuthDialogMessage("https://secure.example.com asks you to sign in.")).toEqual({
      site: "secure.example.com",
      realm: null,
    });
    expect(browserPermissionSite("https://maps.example.com:8443/search")).toBe(
      "maps.example.com:8443",
    );
  });
});
