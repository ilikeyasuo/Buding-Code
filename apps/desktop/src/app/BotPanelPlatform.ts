import type { DesktopBotScreens } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import type { BrowserWindow } from "electron";

export const BOT_PANEL_XWAYLAND_FILE = "bot-panels-xwayland";

export function isWaylandSession(env: NodeJS.ProcessEnv) {
  return !!env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE == "wayland";
}

export function botPanelSupport(
  env: NodeJS.ProcessEnv,
  ozonePlatform: string,
  packaged: boolean,
): DesktopBotScreens["support"] {
  if (env.XDG_CURRENT_DESKTOP?.split(":").some((name) => name.toLowerCase() == "niri"))
    return "unsupported";
  if (ozonePlatform == "wayland" || (!ozonePlatform && isWaylandSession(env))) {
    return packaged && env.DISPLAY ? "restart" : "unsupported";
  }
  return isWaylandSession(env) ? "xwayland" : "native";
}

type X11 = {
  ffi: typeof import("ffi-rs");
  display: bigint;
  atom: (name: string) => bigint;
};
const library = "t3-bot-panel-x11";
let loaded = false;

async function withX11<T>(action: (x: X11) => T) {
  const ffi = await import("ffi-rs");
  const { open, load, DataType } = ffi;
  if (!loaded) {
    open({ library, path: "libX11.so.6" });
    loaded = true;
  }
  const display = load({
    library,
    funcName: "XOpenDisplay",
    retType: DataType.BigInt,
    paramsType: [DataType.BigInt],
    paramsValue: [0n],
  }) as bigint;
  if (!display) throw new Error("No X11 display");
  const atom = (name: string) =>
    load({
      library,
      funcName: "XInternAtom",
      retType: DataType.BigInt,
      paramsType: [DataType.BigInt, DataType.String, DataType.I32],
      paramsValue: [display, name, 0],
    }) as bigint;
  try {
    return action({ ffi, display, atom });
  } finally {
    load({
      library,
      funcName: "XCloseDisplay",
      retType: DataType.I32,
      paramsType: [DataType.BigInt],
      paramsValue: [display],
    });
  }
}

// Without a compositor X11 paints a solid rectangle around transparent windows.
function hasCompositor() {
  return withX11(({ ffi: { load, DataType }, display, atom }) => {
    const screen = load({
      library,
      funcName: "XDefaultScreen",
      retType: DataType.I32,
      paramsType: [DataType.BigInt],
      paramsValue: [display],
    });
    return (
      load({
        library,
        funcName: "XGetSelectionOwner",
        retType: DataType.BigInt,
        paramsType: [DataType.BigInt, DataType.BigInt],
        paramsValue: [display, atom(`_NET_WM_CM_S${screen}`)],
      }) != 0n
    );
  });
}

export function activateX11Panel(window: BrowserWindow, architecture: string) {
  return Effect.promise(() =>
    withX11(({ ffi: { load, DataType }, display, atom }) => {
      if (
        window.isDestroyed() ||
        !window.isVisible() ||
        !window.isFocusable() ||
        window.isFocused()
      )
        return;
      const root = load({
        library,
        funcName: "XDefaultRootWindow",
        retType: DataType.BigInt,
        paramsType: [DataType.BigInt],
        paramsValue: [display],
      });
      // XClientMessageEvent occupies the first words of XEvent. Each member starts at a native long boundary.
      const xid = BigInt(window.getNativeWindowHandle().readUInt32LE());
      const fields = [33n, 0n, 1n, display, xid, atom("_NET_ACTIVE_WINDOW"), 32n, 2n];
      const words =
        architecture == "arm" || architecture == "ia32"
          ? new Uint32Array(24)
          : new BigUint64Array(24);
      if (words instanceof Uint32Array) words.set(fields.map(Number));
      else words.set(fields);
      const substructureNotifyAndRedirect = (1 << 19) | (1 << 20);
      load({
        library,
        funcName: "XSendEvent",
        retType: DataType.I32,
        paramsType: [
          DataType.BigInt,
          DataType.BigInt,
          DataType.I32,
          DataType.BigInt,
          DataType.U8Array,
        ],
        paramsValue: [
          display,
          root,
          0,
          BigInt(substructureNotifyAndRedirect),
          Buffer.from(words.buffer),
        ],
      });
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not request panel focus from X11", cause),
    ),
  );
}

let compositor: Promise<boolean> | undefined;
export const x11CompositorRunning = Effect.tryPromise({
  try: () => (compositor ??= hasCompositor()),
  catch: () => "Xlib unavailable" as const,
}).pipe(
  // Some Linux bundles don't ship Xlib. A missing probe alone shouldn't disable both panels.
  Effect.orElseSucceed(() => true),
);
