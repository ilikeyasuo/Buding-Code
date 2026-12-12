import type { OpenBotAvatarImage } from "@t3tools/contracts";

import { beginForegroundHandoff } from "../../lib/foreground-handoff";

/** OpenBot keeps pictures small; the longest edge it stores. */
const PICTURE_EDGE = 512;

/**
 * A square photo from the library, shrunk and encoded for a bot or channel picture.
 * Null when the person cancels.
 */
export async function pickOpenBotPicture(): Promise<OpenBotAvatarImage | null> {
  const [imagePicker, { ImageManipulator, SaveFormat }] = await Promise.all([
    import("expo-image-picker"),
    import("expo-image-manipulator"),
  ]);
  // Android pickers report background state; keep deferred restarts away mid-pick.
  const endHandoff = beginForegroundHandoff();
  const result = await imagePicker
    .launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 1,
      base64: false,
    })
    .finally(endHandoff);
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  const scale = Math.min(1, PICTURE_EDGE / Math.max(asset.width, asset.height));
  const context = ImageManipulator.manipulate(asset.uri);
  if (scale < 1) {
    context.resize({
      width: Math.max(1, Math.round(asset.width * scale)),
      height: Math.max(1, Math.round(asset.height * scale)),
    });
  }
  const image = await context.renderAsync();
  const saved = await image
    .saveAsync({ format: SaveFormat.JPEG, compress: 0.9, base64: true })
    .finally(() => image.release());
  return saved.base64 ? { mimeType: "image/jpeg", base64: saved.base64 } : null;
}
