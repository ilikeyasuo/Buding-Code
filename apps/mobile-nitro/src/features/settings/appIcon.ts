import { msg, type Msg } from "gt-i18n";

import { t3Platform } from "../../platform/native.ts";

export const APP_LOGO_COLORS = [
  "rose",
  "terracotta",
  "gold",
  "green",
  "blue",
  "lavender",
  "pink",
  "beige",
  "gray",
  "white",
] as const;

export type AppLogoColor = (typeof APP_LOGO_COLORS)[number];

export const DEFAULT_APP_LOGO_COLOR: AppLogoColor = "lavender";

export const APP_LOGO_COLOR_HEX: Readonly<Record<AppLogoColor, string>> = {
  lavender: "#d6adf2",
  green: "#7cc68a",
  gold: "#dcba70",
  terracotta: "#cb9071",
  blue: "#84adde",
  rose: "#d99293",
  pink: "#dba3bd",
  beige: "#edcec3",
  gray: "#b4b4b4",
  white: "#fefdff",
};

export const APP_LOGO_EYE_HEX = "#040007";

export const APP_ICON_LABELS: Readonly<Record<AppLogoColor, string | Msg>> = {
  rose: msg({ context: "app icon color name" })`Rose`,
  terracotta: msg({ context: "app icon color name" })`Terracotta`,
  gold: msg({ context: "app icon color name" })`Gold`,
  green: msg({ context: "app icon color name" })`Green`,
  blue: msg({ context: "app icon color name" })`Blue`,
  lavender: msg({ context: "app icon color name" })`Lavender`,
  pink: msg({ context: "app icon color name" })`Pink`,
  beige: msg({ context: "app icon color name" })`Beige`,
  gray: msg({ context: "app icon color name" })`Gray`,
  white: msg({ context: "app icon color name" })`White`,
};

const MAIN_ICON = "default";

export function isAppLogoColor(value: unknown): value is AppLogoColor {
  return typeof value === "string" && (APP_LOGO_COLORS as readonly string[]).includes(value);
}

export async function readNativeAppIcon(): Promise<AppLogoColor | null> {
  try {
    const id = await t3Platform().getAppIcon();
    if (id === MAIN_ICON) return DEFAULT_APP_LOGO_COLOR;
    return isAppLogoColor(id) ? id : null;
  } catch {
    return null;
  }
}

export async function applyNativeAppIcon(color: AppLogoColor): Promise<void> {
  await t3Platform().setAppIcon(color === DEFAULT_APP_LOGO_COLOR ? MAIN_ICON : color);
}
