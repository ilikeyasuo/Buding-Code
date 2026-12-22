import * as DateTime from "effect/DateTime";
import * as Electron from "electron";

const DEFAULT_WEBRTC_MAX_FPS = 60;
const DEFAULT_FRAME_MAX_WIDTH = 1280;
const MIN_FRAME_MAX_WIDTH = 320;
const MAX_FRAME_MAX_WIDTH = 3840;
const DEFAULT_JPEG_QUALITY = 75;

export type RemoteDesktopCapturerStatus = "ready" | "no_display";

export interface RemoteDesktopDisplayInfo {
  readonly displayId: string;
  readonly sourceId: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
  readonly isPrimary: boolean;
}

export interface RemoteDesktopDisplayInventory {
  readonly status: RemoteDesktopCapturerStatus;
  readonly displays: readonly RemoteDesktopDisplayInfo[];
}

export interface RemoteDesktopWebRtcVideoConstraints {
  readonly mandatory: {
    readonly chromeMediaSource: "desktop";
    readonly chromeMediaSourceId: string;
    readonly maxFrameRate: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
  };
}

export interface RemoteDesktopStreamSource {
  readonly display: RemoteDesktopDisplayInfo;
  readonly videoConstraints: RemoteDesktopWebRtcVideoConstraints;
}

export interface RemoteDesktopCapturedJpegFrame {
  readonly mimeType: "image/jpeg";
  readonly dataBase64: string;
  readonly width: number;
  readonly height: number;
  readonly displayId: string;
  readonly sourceId: string;
  readonly capturedAt: string;
}

export interface RemoteDesktopCapturerSourceLike {
  readonly id: string;
  readonly name: string;
  readonly display_id: string;
  readonly thumbnail: {
    readonly isEmpty: () => boolean;
    readonly getSize: () => { readonly width: number; readonly height: number };
    readonly toJPEG: (quality: number) => Buffer;
  };
}

export interface RemoteDesktopDisplayLike {
  readonly id: number;
  readonly label?: string;
  readonly bounds: { readonly width: number; readonly height: number };
  readonly scaleFactor: number;
}

export interface RemoteDesktopCapturerDeps {
  readonly getSources: (
    options: Electron.SourcesOptions,
  ) => Promise<readonly RemoteDesktopCapturerSourceLike[]>;
  readonly getAllDisplays: () => readonly RemoteDesktopDisplayLike[];
  readonly getPrimaryDisplayId: () => number | null;
  readonly now?: () => number;
}

export interface RemoteDesktopCapturer {
  readonly listDisplays: () => Promise<RemoteDesktopDisplayInventory>;
  readonly getDisplayStatus: () => Promise<RemoteDesktopCapturerStatus>;
  readonly getStreamSource: (options?: {
    readonly displayId?: string;
    readonly maxFrameRate?: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
  }) => Promise<RemoteDesktopStreamSource | null>;
  readonly captureDisplayJpeg: (
    displayId?: string,
    maxWidth?: number,
    quality?: number,
  ) => Promise<RemoteDesktopCapturedJpegFrame | null>;
}

const clampInt = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
};

function getWebRtcDesktopConstraints(
  sourceId: string,
  options?: {
    readonly maxFrameRate?: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
  },
): RemoteDesktopWebRtcVideoConstraints {
  const maxFrameRate = clampInt(options?.maxFrameRate, DEFAULT_WEBRTC_MAX_FPS, 1, 120);
  const maxWidth =
    options?.maxWidth !== undefined
      ? clampInt(
          options.maxWidth,
          DEFAULT_FRAME_MAX_WIDTH,
          MIN_FRAME_MAX_WIDTH,
          MAX_FRAME_MAX_WIDTH,
        )
      : undefined;
  const maxHeight =
    options?.maxHeight !== undefined ? clampInt(options.maxHeight, 720, 180, 2160) : undefined;

  return {
    mandatory: {
      chromeMediaSource: "desktop",
      chromeMediaSourceId: sourceId,
      maxFrameRate,
      ...(maxWidth !== undefined ? { maxWidth } : {}),
      ...(maxHeight !== undefined ? { maxHeight } : {}),
    },
  };
}

let activePlatform: NodeJS.Platform | null = null;

export function configurePlatform(platform: NodeJS.Platform): void {
  activePlatform = platform;
}

function hasMacScreenRecordingPermission(): boolean {
  if (activePlatform !== "darwin") return true;
  try {
    return typeof Electron.systemPreferences?.getMediaAccessStatus === "function"
      ? Electron.systemPreferences.getMediaAccessStatus("screen") === "granted"
      : true;
  } catch {
    return true;
  }
}

function defaultElectronDeps(): RemoteDesktopCapturerDeps {
  return {
    getSources: (options) => {
      if (!hasMacScreenRecordingPermission()) {
        return Promise.resolve([]);
      }
      if (!Electron.desktopCapturer || typeof Electron.desktopCapturer.getSources !== "function") {
        return Promise.resolve([]);
      }
      return Electron.desktopCapturer.getSources(options);
    },
    getAllDisplays: () => {
      try {
        return Electron.screen && typeof Electron.screen.getAllDisplays === "function"
          ? Electron.screen.getAllDisplays()
          : [];
      } catch {
        return [];
      }
    },
    getPrimaryDisplayId: () => {
      try {
        return Electron.screen && typeof Electron.screen.getPrimaryDisplay === "function"
          ? Electron.screen.getPrimaryDisplay().id
          : null;
      } catch {
        return null;
      }
    },
    now: () => DateTime.toEpochMillis(DateTime.nowUnsafe()),
  };
}

function matchDisplay(
  source: RemoteDesktopCapturerSourceLike,
  displays: readonly RemoteDesktopDisplayLike[],
  index: number,
): RemoteDesktopDisplayLike | null {
  if (source.display_id.length > 0) {
    const byId = displays.find((display) => String(display.id) === source.display_id);
    if (byId) return byId;
  }
  return displays[index] ?? null;
}

function createRemoteDesktopCapturer(
  deps: RemoteDesktopCapturerDeps = defaultElectronDeps(),
): RemoteDesktopCapturer {
  const now = deps.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe()));

  const listDisplays = async (): Promise<RemoteDesktopDisplayInventory> => {
    try {
      const electronDisplays = deps.getAllDisplays();
      const primaryDisplayId = deps.getPrimaryDisplayId();
      const sources = await deps.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
        fetchWindowIcons: false,
      });

      if (sources.length === 0) {
        return { status: "no_display", displays: [] };
      }

      const displays: RemoteDesktopDisplayInfo[] = sources.map((source, index) => {
        const matched = matchDisplay(source, electronDisplays, index);
        const resolvedDisplayId =
          source.display_id.length > 0
            ? source.display_id
            : matched !== null
              ? String(matched.id)
              : source.id;
        const isPrimary =
          matched !== null && primaryDisplayId !== null && matched.id === primaryDisplayId;
        const name =
          source.name.trim().length > 0
            ? source.name.trim()
            : matched?.label && matched.label.trim().length > 0
              ? matched.label.trim()
              : "";
        return {
          displayId: resolvedDisplayId,
          sourceId: source.id,
          name,
          width: matched !== null ? Math.round(matched.bounds.width) : 0,
          height: matched !== null ? Math.round(matched.bounds.height) : 0,
          scaleFactor: matched !== null ? matched.scaleFactor : 0,
          isPrimary,
        };
      });

      return { status: "ready", displays };
    } catch {
      return { status: "no_display", displays: [] };
    }
  };

  const getDisplayStatus = async (): Promise<RemoteDesktopCapturerStatus> => {
    const inventory = await listDisplays();
    return inventory.status;
  };

  const getStreamSource = async (options?: {
    readonly displayId?: string;
    readonly maxFrameRate?: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
  }): Promise<RemoteDesktopStreamSource | null> => {
    const inventory = await listDisplays();
    if (inventory.displays.length === 0) return null;

    const requestedId = options?.displayId?.trim();
    const display =
      (requestedId
        ? inventory.displays.find(
            (entry) => entry.displayId === requestedId || entry.sourceId === requestedId,
          )
        : undefined) ??
      inventory.displays.find((entry) => entry.isPrimary) ??
      inventory.displays[0];
    if (!display) return null;

    return {
      display,
      videoConstraints: getWebRtcDesktopConstraints(display.sourceId, {
        ...(options?.maxFrameRate !== undefined ? { maxFrameRate: options.maxFrameRate } : {}),
        ...(options?.maxWidth !== undefined ? { maxWidth: options.maxWidth } : {}),
        ...(options?.maxHeight !== undefined ? { maxHeight: options.maxHeight } : {}),
      }),
    };
  };

  const captureDisplayJpeg = async (
    displayId?: string,
    maxWidth = DEFAULT_FRAME_MAX_WIDTH,
    quality = DEFAULT_JPEG_QUALITY,
  ): Promise<RemoteDesktopCapturedJpegFrame | null> => {
    try {
      const electronDisplays = deps.getAllDisplays();
      const primaryDisplayId = deps.getPrimaryDisplayId();
      const targetWidth = clampInt(
        maxWidth,
        DEFAULT_FRAME_MAX_WIDTH,
        MIN_FRAME_MAX_WIDTH,
        MAX_FRAME_MAX_WIDTH,
      );
      const jpegQuality = clampInt(quality, DEFAULT_JPEG_QUALITY, 20, 95);
      const requestedId = displayId?.trim();
      const matchedDisplay =
        (requestedId
          ? electronDisplays.find((entry) => String(entry.id) === requestedId)
          : undefined) ??
        electronDisplays.find((entry) => entry.id === primaryDisplayId) ??
        electronDisplays[0];

      const aspectRatio =
        matchedDisplay && matchedDisplay.bounds.width > 0 && matchedDisplay.bounds.height > 0
          ? matchedDisplay.bounds.height / matchedDisplay.bounds.width
          : 9 / 16;
      const targetHeight = Math.max(180, Math.round(targetWidth * aspectRatio));

      const sources = await deps.getSources({
        types: ["screen"],
        thumbnailSize: { width: targetWidth, height: targetHeight },
        fetchWindowIcons: false,
      });
      if (sources.length === 0) return null;

      const selectedSource =
        (requestedId
          ? sources.find((source) => source.display_id === requestedId || source.id === requestedId)
          : undefined) ??
        (primaryDisplayId !== null
          ? sources.find((source) => source.display_id === String(primaryDisplayId))
          : undefined) ??
        sources[0];
      if (!selectedSource || selectedSource.thumbnail.isEmpty()) return null;

      const jpegBuffer = selectedSource.thumbnail.toJPEG(jpegQuality);
      if (jpegBuffer.byteLength === 0) return null;

      const size = selectedSource.thumbnail.getSize();
      return {
        mimeType: "image/jpeg",
        dataBase64: jpegBuffer.toString("base64"),
        width: Math.max(1, size.width),
        height: Math.max(1, size.height),
        displayId: selectedSource.display_id || selectedSource.id,
        sourceId: selectedSource.id,
        capturedAt: DateTime.formatIso(DateTime.makeUnsafe(now())),
      };
    } catch {
      return null;
    }
  };

  return {
    listDisplays,
    getDisplayStatus,
    getStreamSource,
    captureDisplayJpeg,
  };
}

const defaultCapturer = createRemoteDesktopCapturer();

export const listDisplays = () => defaultCapturer.listDisplays();
export const getDisplayStatus = () => defaultCapturer.getDisplayStatus();
export const getStreamSource = (options?: {
  readonly displayId?: string;
  readonly maxFrameRate?: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
}) => defaultCapturer.getStreamSource(options);
export const captureDisplayJpeg = (displayId?: string, maxWidth?: number, quality?: number) =>
  defaultCapturer.captureDisplayJpeg(displayId, maxWidth, quality);
