import { T3UIKit } from "app-t3uikit";
import { msg } from "gt-i18n";

import { m as mNow } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";

type PictureMimeType = "image/png" | "image/jpeg" | "image/webp";
const PICTURE_TYPES: ReadonlyArray<PictureMimeType> = ["image/jpeg", "image/png", "image/webp"];
// Pick at higher resolution so the user can zoom in before cropping down to 512px.
const PICK_MAX_EDGE = 2048;
const PICK_MAX_BYTES = 8_000_000;
const OUTPUT_SIZES = [512, 448, 384, 320] as const;
const OUTPUT_QUALITIES = [0.88, 0.82, 0.76, 0.7] as const;
const PICTURE_MAX_BYTES = 1_400_000;
export const PICTURE_CROP_MAX_SCALE = 5;

export type OpenBotPictureSourceKind = "camera" | "library";

export interface OpenBotPictureSource {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: PictureMimeType;
}

export interface OpenBotSquareCrop {
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
}

let picker: T3UIKit | undefined;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? alphabet[triple & 63] : "=";
  }
  return out;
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

/** Picks an uncropped photo from camera or photo library into the app cache; null when cancelled. */
export async function pickOpenBotPictureSource(
  kind: OpenBotPictureSourceKind,
): Promise<OpenBotPictureSource | null> {
  picker ??= new T3UIKit();
  const options = {
    selectionLimit: 1,
    includeVideos: false,
    maxImageBytes: PICK_MAX_BYTES,
    maxImageEdge: PICK_MAX_EDGE,
    imageMimeTypes: [...PICTURE_TYPES],
    maxVideoBytes: 0,
    shutterLabel: mNow(msg("Take Photo")),
    recordingLabel: "",
    startVideoLabel: "",
    stopVideoLabel: "",
  };
  const result =
    kind === "camera" ? await picker.takePhoto(options) : await picker.pickMedia(options);
  const picked = result.attachments[0];
  if (picked === undefined) return null;
  const mimeType = PICTURE_TYPES.find((type) => type === picked.mimeType) ?? "image/jpeg";
  return {
    path: picked.path,
    width: Math.max(1, picked.width || PICK_MAX_EDGE),
    height: Math.max(1, picked.height || PICK_MAX_EDGE),
    mimeType,
  };
}

/** Removes the cached photo after cropping or cancellation. */
export function releaseOpenBotPictureSource(source: OpenBotPictureSource): void {
  void t3Platform()
    .removeCacheFiles(source.path)
    .catch(() => undefined);
}

/** Crops and compresses a cached photo to OpenBot's square avatar budget. */
export async function cropOpenBotPicture(
  source: OpenBotPictureSource,
  crop: OpenBotSquareCrop,
): Promise<{ readonly mimeType: PictureMimeType; readonly base64: string } | null> {
  try {
    for (const [index, outputSize] of OUTPUT_SIZES.entries()) {
      const targetEdge = Math.max(1, Math.min(crop.width, outputSize));
      const buffer = await t3Platform().cropCacheImage(
        source.path,
        crop.originX,
        crop.originY,
        crop.width,
        crop.height,
        targetEdge,
        OUTPUT_QUALITIES[index] ?? 0.7,
      );
      if (buffer.byteLength <= PICTURE_MAX_BYTES || index === OUTPUT_SIZES.length - 1) {
        return { mimeType: "image/jpeg", base64: bytesToBase64(new Uint8Array(buffer)) };
      }
    }
    return null;
  } finally {
    releaseOpenBotPictureSource(source);
  }
}

/** Picks and center-crops one photo from the library or camera; null when cancelled. */
export async function pickOpenBotPicture(
  kind: OpenBotPictureSourceKind = "library",
): Promise<{ readonly mimeType: PictureMimeType; readonly base64: string } | null> {
  const source = await pickOpenBotPictureSource(kind);
  if (!source) return null;
  return cropOpenBotPicture(source, computeOpenBotSquareCrop(source, 512, 1, 0, 0));
}
