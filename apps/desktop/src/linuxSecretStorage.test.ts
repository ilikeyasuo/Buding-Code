import { describe, expect, it } from "vite-plus/test";

import { resolveLinuxPasswordStoreSwitch } from "./linuxSecretStorage.ts";

const autoSwitch = (env: NodeJS.ProcessEnv) =>
  resolveLinuxPasswordStoreSwitch({ preference: "auto", env });

describe("linuxSecretStorage", () => {
  it("leaves canonical KDE sessions to Electron's own wallet selection", () => {
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "KDE" })).toBeNull();
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "KDE", KDE_SESSION_VERSION: "6" })).toBeNull();
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "KDE", KDE_SESSION_VERSION: "5" })).toBeNull();
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "KDE:plasma" })).toBeNull();
  });

  it("recognizes COSMIC and legacy session env fallbacks when XDG_CURRENT_DESKTOP is unset", () => {
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "COSMIC" })).toBeNull();
    expect(autoSwitch({ DESKTOP_SESSION: "gnome" })).toBeNull();
    expect(autoSwitch({ DESKTOP_SESSION: "kde", KDE_SESSION_VERSION: "6" })).toBeNull();
    expect(autoSwitch({ DESKTOP_SESSION: "kde" })).toBe("gnome-libsecret");
    expect(autoSwitch({ KDE_FULL_SESSION: "true", KDE_SESSION_VERSION: "5" })).toBeNull();
    expect(autoSwitch({ GNOME_DESKTOP_SESSION_ID: "this-is-deprecated" })).toBeNull();
  });

  it("forces gnome-libsecret for unrecognized Linux desktop sessions", () => {
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "niri" })).toBe("gnome-libsecret");
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "Hyprland" })).toBe("gnome-libsecret");
    expect(autoSwitch({ XDG_CURRENT_DESKTOP: "LXQt" })).toBe("gnome-libsecret");
    expect(autoSwitch({})).toBe("gnome-libsecret");
  });
});
