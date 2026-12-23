import { MICROPHONE_GRANTED_MESSAGE } from "./dictation.ts";
import { initI18n, t } from "./i18n/index.ts";

const statusEl = document.getElementById("mic-status") as HTMLParagraphElement;
const actionsEl = document.getElementById("mic-actions") as HTMLDivElement;
const retryBtn = document.getElementById("mic-retry") as HTMLButtonElement;

async function requestMicrophonePermission(): Promise<void> {
  statusEl.textContent = t("mic.asking");
  actionsEl.classList.add("hidden");
  retryBtn.disabled = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    for (const track of stream.getTracks()) {
      track.stop();
    }
    statusEl.textContent = t("mic.allowed");
    await chrome.runtime.sendMessage({ kind: MICROPHONE_GRANTED_MESSAGE }).catch(() => undefined);
    const tab = await chrome.tabs.getCurrent().catch(() => undefined);
    if (tab?.id !== undefined) {
      await chrome.tabs.remove(tab.id).catch(() => undefined);
    }
  } catch {
    statusEl.textContent = t("mic.blocked");
    actionsEl.classList.remove("hidden");
    retryBtn.disabled = false;
  }
}

retryBtn.addEventListener("click", () => {
  void requestMicrophonePermission();
});

void initI18n().then(() => {
  document.title = t("mic.pageTitle");
  void requestMicrophonePermission();
});
