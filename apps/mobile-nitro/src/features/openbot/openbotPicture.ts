import { T3UIKit } from "app-t3uikit";

import { t3Platform } from "../../platform/native.ts";

type PictureMimeType = "image/png" | "image/jpeg" | "image/webp";
const PICTURE_TYPES: ReadonlyArray<PictureMimeType> = ["image/jpeg", "image/png", "image/webp"];
// OpenBot stores pictures at 512px; the server bounds the encoded bytes.
const PICTURE_EDGE = 512;
const PICTURE_MAX_BYTES = 1_400_000;

let picker: T3UIKit | undefined;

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

/** One photo from the library, shrunk for a bot or channel picture; null when none was picked. */
export async function pickOpenBotPicture(): Promise<{
  readonly mimeType: PictureMimeType;
  readonly base64: string;
} | null> {
  picker ??= new T3UIKit();
  const result = await picker.pickMedia({
    selectionLimit: 1,
    includeVideos: false,
    maxImageBytes: PICTURE_MAX_BYTES,
    maxImageEdge: PICTURE_EDGE,
    imageMimeTypes: [...PICTURE_TYPES],
    maxVideoBytes: 0,
    shutterLabel: "",
    recordingLabel: "",
    startVideoLabel: "",
    stopVideoLabel: "",
  });
  const picked = result.attachments[0];
  if (picked === undefined) return null;
  const bytes = await t3Platform().readCacheFileBytes(picked.path);
  void t3Platform()
    .removeCacheFiles(picked.path)
    .catch(() => undefined);
  const mimeType = PICTURE_TYPES.find((type) => type === picked.mimeType) ?? "image/jpeg";
  return { mimeType, base64: bytesToBase64(new Uint8Array(bytes)) };
}
