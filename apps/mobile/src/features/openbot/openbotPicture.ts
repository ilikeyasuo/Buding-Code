import type { OpenBotAvatarImage } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { beginForegroundHandoff } from "../../lib/foreground-handoff";

/** OpenBot keeps pictures small; output edges and JPEG qualities mirror OpenBot's pick-avatar-photo. */
const OUTPUT_SIZES = [512, 448, 384, 320] as const;
const OUTPUT_QUALITIES = [0.88, 0.82, 0.76, 0.7] as const;
const PICTURE_MAX_BYTES = 1_400_000;
export const PICTURE_CROP_MAX_SCALE = 5;

export type OpenBotPictureSourceKind = "camera" | "library";

export interface OpenBotPictureSource {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
  readonly temporaryUri?: string;
}

export interface OpenBotSquareCrop {
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
}

export class OpenBotCameraPermissionDeniedError extends Schema.TaggedError<OpenBotCameraPermissionDeniedError>()(
  "OpenBotCameraPermissionDeniedError",
  {},
) {
  override get message(): string {
    return "Camera permission denied.";
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Computes the base display size so the shorter edge fills `side`. */
export function openBotCropDisplaySize(
  source: Pick<OpenBotPictureSource, "width" | "height">,
  side: number,
): { readonly base: number; readonly width: number; readonly height: number } {
  const base = side / Math.max(Math.min(source.width, source.height), 1);
  return { base, width: source.width * base, height: source.height * base };
}

/** Clamps pan offset `(tx, ty)` so the image always covers the square crop viewport. */
export function clampOpenBotCropOffset(
  source: Pick<OpenBotPictureSource, "width" | "height">,
  side: number,
  scale: number,
  tx: number,
  ty: number,
): { readonly scale: number; readonly tx: number; readonly ty: number } {
  const clampedScale = clamp(scale, 1, PICTURE_CROP_MAX_SCALE);
  const shown = openBotCropDisplaySize(source, side);
  const boundX = Math.max(0, (shown.width * clampedScale - side) / 2);
  const boundY = Math.max(0, (shown.height * clampedScale - side) / 2);
  return {
    scale: clampedScale,
    tx: clamp(tx, -boundX, boundX),
    ty: clamp(ty, -boundY, boundY),
  };
}

/** Converts viewport transform `(scale, tx, ty)` into source-image square crop pixels. */
export function computeOpenBotSquareCrop(
  source: Pick<OpenBotPictureSource, "width" | "height">,
  side: number,
  scale: number,
  tx: number,
  ty: number,
): OpenBotSquareCrop {
  const safeSide = Math.max(1, side);
  const clamped = clampOpenBotCropOffset(source, safeSide, scale, tx, ty);
  const { base } = openBotCropDisplaySize(source, safeSide);
  const pixels = base * clamped.scale;
  const size = Math.max(1, Math.floor(Math.min(safeSide / pixels, source.width, source.height)));
  const x = source.width / 2 - clamped.tx / pixels - size / 2;
  const y = source.height / 2 - clamped.ty / pixels - size / 2;
  return {
    originX: Math.round(clamp(x, 0, Math.max(0, source.width - size))),
    originY: Math.round(clamp(y, 0, Math.max(0, source.height - size))),
    width: size,
    height: size,
  };
}

/** Picks an uncropped photo from camera or library, normalized upright for the interactive cropper. */
export async function pickOpenBotPictureSource(
  kind: OpenBotPictureSourceKind,
): Promise<OpenBotPictureSource | null> {
  const [imagePicker, { ImageManipulator, SaveFormat }] = await Promise.all([
    import("expo-image-picker"),
    import("expo-image-manipulator"),
  ]);
  if (kind === "camera") {
    const permission = await imagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      throw new OpenBotCameraPermissionDeniedError();
    }
  }
  // Android pickers report background state; keep deferred restarts away mid-pick.
  const endHandoff = beginForegroundHandoff();
  const result = await (
    kind === "camera"
      ? imagePicker.launchCameraAsync({
          mediaTypes: ["images"],
          allowsEditing: false,
          quality: 1,
          base64: false,
        })
      : imagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsEditing: false,
          quality: 1,
          base64: false,
        })
  ).finally(endHandoff);
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;

  // Render once so EXIF orientation is baked into pixel coordinates before cropping.
  const context = ImageManipulator.manipulate(asset.uri);
  const rendered = await context.renderAsync();
  try {
    const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
    return {
      uri: saved.uri,
      width: rendered.width,
      height: rendered.height,
      temporaryUri: saved.uri,
    };
  } finally {
    rendered.release();
  }
}

/** Removes any temporary normalized photo written for the cropper. */
export async function releaseOpenBotPictureSource(source: OpenBotPictureSource): Promise<void> {
  if (!source.temporaryUri) return;
  try {
    const { File } = await import("expo-file-system");
    const file = new File(source.temporaryUri);
    if (file.exists) file.delete();
  } catch {
    // Best-effort temp cleanup.
  }
}

/** Crops and compresses a selected photo to OpenBot's square avatar budget. */
export async function cropOpenBotPicture(
  source: OpenBotPictureSource,
  crop: OpenBotSquareCrop,
): Promise<OpenBotAvatarImage | null> {
  const { ImageManipulator, SaveFormat } = await import("expo-image-manipulator");
  for (const [index, outputSize] of OUTPUT_SIZES.entries()) {
    const target = Math.max(1, Math.min(crop.width, outputSize));
    const context = ImageManipulator.manipulate(source.uri)
      .crop(crop)
      .resize({ width: target, height: target });
    const image = await context.renderAsync();
    const saved = await image
      .saveAsync({
        format: SaveFormat.JPEG,
        compress: OUTPUT_QUALITIES[index] ?? 0.7,
        base64: true,
      })
      .finally(() => image.release());
    if (!saved.base64) continue;
    const approxBytes = Math.floor((saved.base64.length * 3) / 4);
    if (approxBytes <= PICTURE_MAX_BYTES || index === OUTPUT_SIZES.length - 1) {
      return { mimeType: "image/jpeg", base64: saved.base64 };
    }
  }
  return null;
}

/** Picks and center-crops a square photo without interactive framing. */
export async function pickOpenBotPicture(
  kind: OpenBotPictureSourceKind = "library",
): Promise<OpenBotAvatarImage | null> {
  const source = await pickOpenBotPictureSource(kind);
  if (!source) return null;
  try {
    return await cropOpenBotPicture(source, computeOpenBotSquareCrop(source, 512, 1, 0, 0));
  } finally {
    await releaseOpenBotPictureSource(source);
  }
}
