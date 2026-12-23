import { useGT } from "gt-react";
import { useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import {
  addCustomBackdrop,
  applyChatBackdropSelection,
  type ChatBackdropChoice,
  CUSTOM_BACKDROP_UPLOAD_TYPES,
  customBackdropChoice,
  customBackdropId,
  customBackdropKind,
  isChatBackdropChoice,
  removeCustomBackdrop,
  useCustomBackdrops,
} from "../../lib/openbotCustomBackdropsPreference";
import { useOpenBotPreference } from "../../lib/openbotPreferencesStore";
import { toastManager } from "../ui/toast";
import { ChatBackdropSelect } from "./ChatBackdropSelect";

async function uploadBackdropFile(file: File): Promise<string | null> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return await addCustomBackdrop({
      name: file.name,
      mimeType: file.type,
      bytes,
    });
  } catch {
    return null;
  }
}

async function deleteBackdropFile(id: string): Promise<boolean> {
  try {
    await removeCustomBackdrop(id);
    return true;
  } catch {
    return false;
  }
}

export function ChatBackdropSetting() {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const rawChoice = useOpenBotPreference("chatBackdrop");
  const choice: ChatBackdropChoice | null = isChatBackdropChoice(rawChoice) ? rawChoice : null;
  const custom = useCustomBackdrops();
  const [busy, setBusy] = useState(false);
  const dark = resolvedTheme === "dark";

  const handleChange = async (next: ChatBackdropChoice | null, label: string) => {
    setBusy(true);
    const saved = await applyChatBackdropSelection({ choice: next, dark, label }).catch(
      () => false,
    );
    setBusy(false);
    if (!saved && next !== null) {
      toastManager.add({
        type: "error",
        title: gt`The backdrop was not saved.`,
      });
    }
  };

  const handleUpload = async (file: File) => {
    const kind = customBackdropKind(file.type, file.size);
    if (kind !== "image" && kind !== "video") {
      toastManager.add({
        type: "error",
        title: gt`Use a PNG, JPEG, GIF, WebP or AVIF image of 20 MB or less, or an MP4 or WebM video of 100 MB or less.`,
      });
      return;
    }
    setBusy(true);
    const id = await uploadBackdropFile(file);
    if (id === null) {
      setBusy(false);
      toastManager.add({
        type: "error",
        title: gt`The backdrop was not saved.`,
      });
      return;
    }
    const nextChoice = customBackdropChoice(id);
    const applied = await applyChatBackdropSelection({
      choice: nextChoice,
      dark,
      label: file.name,
    }).catch(() => false);
    setBusy(false);
    if (!applied) {
      toastManager.add({
        type: "error",
        title: gt`The backdrop was not saved.`,
      });
    }
  };

  const handleRemove = async (id: string) => {
    setBusy(true);
    const removed = await deleteBackdropFile(id);
    if (!removed) {
      setBusy(false);
      toastManager.add({
        type: "error",
        title: gt`The backdrop was not removed.`,
      });
      return;
    }
    if (choice !== null && customBackdropId(choice) === id) {
      await applyChatBackdropSelection({ choice: null, dark, label: "" }).catch(() => false);
    }
    setBusy(false);
  };

  return (
    <ChatBackdropSelect
      value={choice}
      onChange={(next, label) => void handleChange(next, label)}
      custom={custom}
      accept={CUSTOM_BACKDROP_UPLOAD_TYPES.join(",")}
      onUpload={(file) => void handleUpload(file)}
      onRemove={(id) => void handleRemove(id)}
      busy={busy}
    />
  );
}
