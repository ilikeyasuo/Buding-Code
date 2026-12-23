import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import {
  ComputerUsePermissionHelpWindowController,
  type ComputerUsePermissionApp,
  type MacComputerUsePermissionId,
  type PermissionAppDragSender,
  permissionPanelBounds,
  startPermissionGuide,
} from "../window/ComputerUsePermissionHelpWindow.ts";
import { MacPermissionHelper } from "./MacPermissionHelper.ts";
import type { MacPermission } from "./MacPermission.ts";

export class MacPermissions extends Context.Service<
  MacPermissions,
  {
    readonly showHelper: (
      permission: MacPermission,
      owner: Electron.BrowserWindow | null,
      isGranted?: () => boolean | Promise<boolean>,
    ) => Effect.Effect<void>;
    readonly showComputerUseHelp: (
      permission: MacComputerUsePermissionId,
      source?: "screen-ask" | { readonly sunshineAppPath: string },
    ) => Effect.Effect<void>;
    readonly getComputerUsePermissionApp: (
      senderId?: number,
    ) => Effect.Effect<ComputerUsePermissionApp | null>;
    readonly revealComputerUsePermissionApp: (senderId?: number) => Effect.Effect<void>;
    readonly startComputerUsePermissionAppDrag: (
      sender: PermissionAppDragSender,
    ) => Effect.Effect<void>;
    readonly setComputerUsePermissionGuideVisible: (visible: boolean) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/permissions/MacPermissions") {}

class MacPermissionHelperError extends Schema.TaggedError<MacPermissionHelperError>()(
  "MacPermissionHelperError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not show the permission helper.";
  }
}

function resolveMacAppBundlePath(executablePath: string): string | null {
  const normalized = executablePath.replaceAll("\\", "/");
  const marker = "/Contents/MacOS/";
  const idx = normalized.indexOf(marker);
  if (idx <= 0) return null;
  const candidate = normalized.slice(0, idx);
  return candidate.toLowerCase().endsWith(".app") ? candidate : null;
}

export const layer = Layer.effect(
  MacPermissions,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const path = yield* Path.Path;
    const helper = new MacPermissionHelper();
    const applicationUrl = getDesktopUrl(environment.isDevelopment);
    const buildSurfaceUrl = (params: Record<string, string>) => {
      const url = new URL(applicationUrl);
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
      return url.toString();
    };
    const computerUseHelp = new ComputerUsePermissionHelpWindowController({
      createWindow: () => {
        const display = Electron.screen.getPrimaryDisplay().workArea;
        const fallbackBounds = permissionPanelBounds({
          windowId: 0,
          x: Math.round(display.x + (display.width - 720) / 2),
          y: Math.round(display.y + Math.max(40, (display.height - 540) / 2)),
          width: 720,
          height: 460,
        });
        const win = new Electron.BrowserWindow({
          ...fallbackBounds,
          show: false,
          frame: false,
          transparent: true,
          hasShadow: false,
          resizable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          backgroundColor: "#00000000",
          webPreferences: {
            preload: environment.preloadPath,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
          },
        });
        win.setAlwaysOnTop(true, "floating");
        win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        return win;
      },
      startGuide: (panel, permission) =>
        startPermissionGuide({
          panel,
          permission,
          frontSystemSettingsWindow: () => null,
          createGuideWindow: (bounds) => {
            const guide = new Electron.BrowserWindow({
              ...bounds,
              show: false,
              frame: false,
              transparent: true,
              hasShadow: false,
              focusable: false,
              resizable: false,
              movable: false,
              minimizable: false,
              maximizable: false,
              fullscreenable: false,
              skipTaskbar: true,
              alwaysOnTop: true,
              backgroundColor: "#00000000",
              webPreferences: {
                preload: environment.preloadPath,
                contextIsolation: true,
                sandbox: true,
                nodeIntegration: false,
                webSecurity: true,
              },
            });
            guide.setIgnoreMouseEvents(true);
            guide.setAlwaysOnTop(true, "floating");
            return guide;
          },
          loadGuideWindow: async (guide) => {
            const browserWin = guide as Electron.BrowserWindow;
            if (!browserWin.isDestroyed()) {
              await browserWin.loadURL(
                buildSurfaceUrl({ surface: "computer-use-permission-guide" }),
              );
            }
          },
        }),
      loadWindow: async (win, permission, application) => {
        if (win.isDestroyed()) return;
        await win.loadURL(
          buildSurfaceUrl({
            surface: "computer-use-permission-help",
            permission,
            ...(application ? { application } : {}),
          }),
        );
      },
      bundlePath: () =>
        environment.platform === "darwin" ? resolveMacAppBundlePath(process.execPath) : null,
      bundleIcon: async (bundlePath) => {
        const candidates = [
          ...environment.resolveResourcePathCandidates("icon.png"),
          path.join(bundlePath, "Contents", "Resources", "icon.icns"),
        ];
        for (const candidate of candidates) {
          const image = Electron.nativeImage.createFromPath(candidate);
          if (!image.isEmpty()) return image.resize({ width: 144, height: 144 });
        }
        return Electron.nativeImage.createEmpty();
      },
      revealPath: (targetPath) => {
        Electron.shell.showItemInFolder(targetPath);
      },
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        helper.close();
        computerUseHelp.close();
      }),
    );
    return MacPermissions.of({
      showHelper: Effect.fn("MacPermissions.showHelper")(function* (permission, owner, isGranted) {
        if (environment.platform !== "darwin" || !environment.isPackaged) return;
        yield* Effect.tryPromise({
          try: () =>
            helper.show(
              permission,
              path.join(environment.dirname, "mac-permission-preload.cjs"),
              owner,
              environment.resolveResourcePathCandidates("icon.png"),
              isGranted,
            ),
          catch: (cause) => new MacPermissionHelperError({ cause }),
        }).pipe(
          Effect.catch((cause) => Effect.logWarning("Could not show permission helper", cause)),
        );
      }),
      showComputerUseHelp: Effect.fn("MacPermissions.showComputerUseHelp")(
        function* (permission, source) {
          if (environment.platform !== "darwin") return;
          yield* computerUseHelp
            .show(permission, source)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not show computer use permission help", cause),
              ),
            );
        },
      ),
      getComputerUsePermissionApp: Effect.fn("MacPermissions.getComputerUsePermissionApp")(
        function* (senderId) {
          return yield* computerUseHelp.permissionApp(senderId);
        },
      ),
      revealComputerUsePermissionApp: Effect.fn("MacPermissions.revealComputerUsePermissionApp")(
        function* (senderId) {
          yield* Effect.try({
            try: () => computerUseHelp.reveal(senderId),
            catch: (cause) => new MacPermissionHelperError({ cause }),
          }).pipe(Effect.ignore);
        },
      ),
      startComputerUsePermissionAppDrag: Effect.fn(
        "MacPermissions.startComputerUsePermissionAppDrag",
      )(function* (sender) {
        yield* computerUseHelp
          .startDrag(sender)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not start computer use permission drag", cause),
            ),
          );
      }),
      setComputerUsePermissionGuideVisible: Effect.fn(
        "MacPermissions.setComputerUsePermissionGuideVisible",
      )(function* (visible) {
        yield* Effect.sync(() => computerUseHelp.setGuideVisible(visible));
      }),
    });
  }),
);
