import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBotDisplay } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../../hooks/useLocalStorage";

const IslandPreference = Schema.Struct({
  enabled: Schema.Boolean,
  haptics: Schema.Boolean,
  idle: Schema.Boolean,
  additionalDisplays: Schema.Boolean,
  inlineReply: Schema.optionalKey(Schema.Boolean),
  width: Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 130 })),
  height: Schema.Int.check(Schema.isBetween({ minimum: 75, maximum: 125 })),
  environments: Schema.Record(Schema.String, Schema.Boolean),
  newEnvironments: Schema.Boolean,
});
export type IslandPreference = typeof IslandPreference.Type;

const DockPreference = Schema.Struct({
  enabled: Schema.Boolean,
  placement: Schema.Literals(["window", "screen"]),
  display: Schema.Union([Schema.Literals(["main", "primary", "all"]), Schema.Int]),
  edge: Schema.Literals(["left", "right"]),
  autoHide: Schema.Boolean,
  edgeStrip: Schema.Boolean,
  size: Schema.Int.check(Schema.isBetween({ minimum: 70, maximum: 140 })),
  results: Schema.Boolean,
  activeSeats: Schema.Boolean,
  offsets: Schema.Array(
    Schema.Struct({
      displayId: Schema.Int,
      bounds: Schema.Struct({
        x: Schema.Int,
        y: Schema.Int,
        width: Schema.Int,
        height: Schema.Int,
      }),
      offset: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
    }),
  ),
});
export type DockPreference = typeof DockPreference.Type;

export const BrowserDockPosition = Schema.Literals(["bottom", "right", "left"]);
export type BrowserDockPosition = typeof BrowserDockPosition.Type;

const BrowserDockPreference = Schema.Struct({
  browserDockEnabled: Schema.Boolean,
  browserDockPosition: BrowserDockPosition,
  browserDockAutoShow: Schema.Boolean,
});
export type BrowserDockPreference = typeof BrowserDockPreference.Type;

const DEFAULT_ISLAND: IslandPreference = {
  enabled: false,
  idle: true,
  additionalDisplays: true,
  haptics: true,
  inlineReply: true,
  width: 100,
  height: 100,
  environments: {},
  newEnvironments: true,
};
const DEFAULT_DOCK: DockPreference = {
  enabled: false,
  placement: "screen",
  display: "main",
  edge: "right",
  autoHide: false,
  edgeStrip: false,
  size: 100,
  results: true,
  activeSeats: false,
  offsets: [],
};
const DEFAULT_BROWSER_DOCK: BrowserDockPreference = {
  browserDockEnabled: false,
  browserDockPosition: "bottom",
  browserDockAutoShow: true,
};

export function useIslandPreference() {
  const [preference, set] = useLocalStorage<IslandPreference, IslandPreference>(
    "t3code:openbot-island:v1",
    DEFAULT_ISLAND,
    IslandPreference,
  );
  return [
    preference,
    (patch: Partial<IslandPreference>) => set((current) => ({ ...current, ...patch })),
  ] as const;
}

export function useDockPreference() {
  const [preference, set] = useLocalStorage<DockPreference, DockPreference>(
    "t3code:openbot-dock:v1",
    DEFAULT_DOCK,
    DockPreference,
  );
  return [
    preference,
    (patch: Partial<DockPreference>) => set((current) => ({ ...current, ...patch })),
  ] as const;
}

export function useBrowserDockPreference() {
  const [preference, set] = useLocalStorage<BrowserDockPreference, BrowserDockPreference>(
    "t3code:openbot-browser-dock:v1",
    DEFAULT_BROWSER_DOCK,
    BrowserDockPreference,
  );
  return [
    preference,
    (patch: Partial<BrowserDockPreference>) => set((current) => ({ ...current, ...patch })),
  ] as const;
}

const dockSeats = Schema.Array(Schema.String);

export function useDockSeats(environmentId: EnvironmentId, defaults: readonly string[]) {
  const [saved, set] = useLocalStorage<readonly string[], readonly string[]>(
    `t3code:openbot-dock-seats:${environmentId}`,
    defaults.slice(0, 3),
    dockSeats,
  );
  const save = (keys: readonly string[]) => set([...new Set(keys)].slice(0, 24));
  return { saved, save };
}

export function islandInlineReply(preference: IslandPreference) {
  return preference.inlineReply ?? true;
}

export function islandVisible(preference: IslandPreference, id: EnvironmentId) {
  return Object.hasOwn(preference.environments, id)
    ? preference.environments[id]!
    : preference.newEnvironments;
}

export function dockDisplays(
  displays: readonly DesktopBotDisplay[],
  choice: DockPreference["display"],
) {
  if (choice == "all") return displays;
  if (choice == "primary") return displays.filter((display) => display.primary);
  const chosen = displays.find((display) => display.id == choice);
  return chosen ? [chosen] : displays.filter((display) => display.main);
}

export function dockOffset(
  displays: readonly DesktopBotDisplay[],
  display: DesktopBotDisplay,
  offsets: DockPreference["offsets"],
) {
  const saved = offsets.find((item) => item.displayId == display.id);
  if (saved) return saved.offset;
  // A reconnected display can receive a new id. Never reuse an offset from another live screen.
  const renamed = offsets.findLast(
    ({ displayId, bounds }) =>
      !displays.some((item) => item.id == displayId) &&
      bounds.x == display.bounds.x &&
      bounds.y == display.bounds.y &&
      bounds.width == display.bounds.width &&
      bounds.height == display.bounds.height,
  );
  return renamed ? renamed.offset : 0.5;
}

export function islandSize(
  preference: IslandPreference,
  notch: DesktopBotDisplay["notch"],
  idle: boolean,
) {
  const height = Math.round(((notch ? notch.height : 32) * preference.height) / 100);
  const side = idle ? 212 : 280;
  const minimum = idle ? 74 : 212;
  const scaled =
    idle && preference.width < 100
      ? Math.round(minimum + ((side - minimum) * (preference.width - 20)) / 80)
      : Math.round((side * preference.width) / 100);
  return {
    height: notch ? Math.max(notch.height, height) : height,
    width: Math.max(minimum, scaled) + (notch ? notch.width : 0),
  };
}
