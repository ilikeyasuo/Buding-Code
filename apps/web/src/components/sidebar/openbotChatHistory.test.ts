import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  formatModShortcutLabel,
  isOpenBotNewBotShortcut,
  isOpenBotStopAllAgentsShortcut,
  openBotHistoryDirectionFromShortcut,
} from "../../keybindings";
import {
  OPENBOT_CHAT_HISTORY_LIMIT,
  nearestOpenBotHistoryIndex,
  recordOpenBotHistoryEntry,
  type OpenBotChatHistoryEntry,
  type OpenBotChatHistoryState,
} from "./openbotChatHistory";
import {
  OPENBOT_PREFERENCES_STORAGE_KEY,
  readRestoreLastWorkspacePreference,
  readSavedOpenBotWorkspace,
  writeSavedOpenBotWorkspace,
} from "./openbotRestoreWorkspace";

const envA = EnvironmentId.make("env-a");

const bot = (botId: string, threadId?: string): OpenBotChatHistoryEntry => ({
  kind: "bot",
  environmentId: envA,
  botId,
  ...(threadId ? { threadId } : {}),
});

const channel = (channelId: string): OpenBotChatHistoryEntry => ({
  kind: "channel",
  environmentId: envA,
  channelId,
});

describe("openbotChatHistory", () => {
  it("skips deleted/archived channels, hidden bots, and closed side threads", () => {
    let state: OpenBotChatHistoryState = { entries: [], index: -1 };
    const allValid = () => true;
    state = recordOpenBotHistoryEntry(state, bot("alpha", "t1"), null, allValid);
    state = recordOpenBotHistoryEntry(state, channel("archived-ch"), null, allValid);
    state = recordOpenBotHistoryEntry(state, bot("hidden-bot", "t2"), null, allValid);
    state = recordOpenBotHistoryEntry(state, bot("beta", "closed-side"), null, allValid);
    state = recordOpenBotHistoryEntry(state, bot("gamma", "t3"), null, allValid);

    const exists = (entry: OpenBotChatHistoryEntry) => {
      if (entry.kind === "channel" && entry.channelId === "archived-ch") return false;
      if (entry.kind === "bot" && entry.botId === "hidden-bot") return false;
      if (entry.kind === "bot" && entry.threadId === "closed-side") return false;
      return true;
    };

    expect(nearestOpenBotHistoryIndex(state, -1, exists)).toBe(0);
    expect(state.entries[0]).toEqual(bot("alpha", "t1"));
  });

  it("completes a bare bot entry with its resolved threadId without pushing a duplicate", () => {
    let state: OpenBotChatHistoryState = { entries: [], index: -1 };
    const exists = () => true;
    state = recordOpenBotHistoryEntry(state, bot("alpha"), null, exists);
    state = recordOpenBotHistoryEntry(state, bot("alpha", "main-thread"), null, exists);
    expect(state.entries).toEqual([bot("alpha", "main-thread")]);
    expect(state.index).toBe(0);
  });

  it("caps history at 50 entries and truncates forward entries on new navigation", () => {
    let state: OpenBotChatHistoryState = { entries: [], index: -1 };
    const exists = () => true;
    for (let i = 0; i < 60; i += 1) {
      state = recordOpenBotHistoryEntry(state, bot(`bot-${i}`, `t-${i}`), null, exists);
    }
    expect(state.entries).toHaveLength(OPENBOT_CHAT_HISTORY_LIMIT);
    expect(state.entries[0]).toEqual(bot("bot-10", "t-10"));
    expect(state.index).toBe(OPENBOT_CHAT_HISTORY_LIMIT - 1);

    // Jump back two steps using pending target
    const backIdx = state.index - 2;
    state = recordOpenBotHistoryEntry(state, state.entries[backIdx]!, backIdx, exists);
    expect(state.index).toBe(backIdx);

    // Navigate to a new channel — forward tail is truncated
    state = recordOpenBotHistoryEntry(state, channel("general"), null, exists);
    expect(state.entries.at(-1)).toEqual(channel("general"));
    expect(state.index).toBe(state.entries.length - 1);
    expect(nearestOpenBotHistoryIndex(state, 1, exists)).toBe(-1);
  });
});

describe("openbotRestoreWorkspace", () => {
  it("defaults restoreLastWorkspace to true and respects the shared preferences store key", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };

    expect(readRestoreLastWorkspacePreference(storage)).toBe(true);
    writeSavedOpenBotWorkspace(
      { entry: channel("general"), modal: "tasks", itemId: "task-1" },
      storage,
    );
    expect(readSavedOpenBotWorkspace(storage)).toEqual({
      entry: channel("general"),
      modal: "tasks",
      itemId: "task-1",
    });

    storage.setItem(
      OPENBOT_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ restoreLastWorkspace: false }),
    );
    expect(readRestoreLastWorkspacePreference(storage)).toBe(false);
    expect(readSavedOpenBotWorkspace(storage)).toBeNull();
  });
});

describe("OpenBot keybindings helpers", () => {
  it("formats platform-aware Mod shortcut labels for workspace rail tooltips", () => {
    expect(formatModShortcutLabel("1", "MacIntel")).toBe("⌘1");
    expect(formatModShortcutLabel("1", "Win32")).toBe("Ctrl+1");
    expect(formatModShortcutLabel("5", "Linux x86_64")).toBe("Ctrl+5");
  });

  it("matches OpenBot navigation shortcuts across macOS and non-macOS platforms", () => {
    expect(
      isOpenBotNewBotShortcut(
        { key: "E", code: "KeyE", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false },
        [],
        { platform: "MacIntel" },
      ),
    ).toBe(true);
    expect(
      isOpenBotStopAllAgentsShortcut(
        { key: ".", code: "Period", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        [],
        { platform: "Win32" },
      ),
    ).toBe(true);
    expect(
      openBotHistoryDirectionFromShortcut(
        {
          key: "[",
          code: "BracketLeft",
          metaKey: true,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
        },
        [],
        { platform: "MacIntel" },
      ),
    ).toBe(-1);
    expect(
      openBotHistoryDirectionFromShortcut(
        {
          key: "ArrowRight",
          code: "ArrowRight",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: true,
        },
        [],
        { platform: "Win32" },
      ),
    ).toBe(1);
  });
});
