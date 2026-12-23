import { MICROPHONE_GRANTED_MESSAGE } from "./dictation.ts";

const statusEl = document.getElementById("mic-status") as HTMLParagraphElement;
const actionsEl = document.getElementById("mic-actions") as HTMLDivElement;
const retryBtn = document.getElementById("mic-retry") as HTMLButtonElement;

async function requestMicrophonePermission(): Promise<void> {
  statusEl.textContent = "Requesting microphone permission for voice dictation…";
  actionsEl.classList.add("hidden");
  retryBtn.disabled = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    for (const track of stream.getTracks()) {
      track.stop();
    }
    statusEl.textContent = "Microphone access granted. Returning to Buding-Code…";
    await chrome.runtime.sendMessage({ kind: MICROPHONE_GRANTED_MESSAGE }).catch(() => undefined);
    const tab = await chrome.tabs.getCurrent().catch(() => undefined);
    if (tab?.id !== undefined) {
      await chrome.tabs.remove(tab.id).catch(() => undefined);
    }
  } catch {
    statusEl.textContent =
      "Microphone access was blocked. Allow microphone permission in Chrome and try again.";
    actionsEl.classList.remove("hidden");
    retryBtn.disabled = false;
  }
}

retryBtn.addEventListener("click", () => {
  void requestMicrophonePermission();
});

void requestMicrophonePermission();
