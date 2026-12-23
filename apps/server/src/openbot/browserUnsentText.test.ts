import * as NodeVM from "node:vm";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  EDITED_TEXT_SCRIPT,
  FRAME_TEXT_SCRIPT,
  USER_EDITS_WORLD_NAME,
  WATCH_EDITS_SCRIPT,
  installUserEditsWatcher,
  pageHoldsUnsentText,
  watchUserEdits,
} from "./browserUnsentText.ts";

describe("browserUnsentText", () => {
  it("installs the watcher script on new documents in the isolated world", async () => {
    const send = vi.fn(async () => ({}));
    await installUserEditsWatcher({ send } as never);
    expect(send).toHaveBeenCalledWith("Page.addScriptToEvaluateOnNewDocument", {
      source: WATCH_EDITS_SCRIPT,
      worldName: USER_EDITS_WORLD_NAME,
      runImmediately: true,
    });
  });

  it("skips watchUserEdits and pageHoldsUnsentText when the page is closed", async () => {
    const send = vi.fn(async () => ({}));
    await watchUserEdits({ cdp: { send } as never, page: { isClosed: () => true } });
    expect(send).not.toHaveBeenCalled();

    const held = await pageHoldsUnsentText({
      cdp: { send } as never,
      page: { isClosed: () => true, mainFrame: () => null, frames: () => [] },
    });
    expect(held).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("checks both the main isolated world and attached subframes, and handles timeouts", async () => {
    const mainFrame = { id: "main" };
    const detachedSubframe = {
      isDetached: () => true,
      evaluate: vi.fn(async () => true),
    };
    const activeSubframe = {
      isDetached: () => false,
      evaluate: vi.fn(async () => true),
    };
    const send = vi.fn(async (method: string) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f-main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 99 };
      return { result: { value: false } };
    });

    const fromSubframe = await pageHoldsUnsentText({
      cdp: { send } as never,
      page: {
        isClosed: () => false,
        mainFrame: () => mainFrame,
        frames: () => [mainFrame as never, detachedSubframe, activeSubframe],
      },
    });
    expect(fromSubframe).toBe(true);
    expect(detachedSubframe.evaluate).not.toHaveBeenCalled();
    expect(activeSubframe.evaluate).toHaveBeenCalledWith(FRAME_TEXT_SCRIPT);

    const stalledSend = vi.fn(() => new Promise(() => {}));
    const timedOut = await pageHoldsUnsentText({
      cdp: { send: stalledSend } as never,
      page: {
        isClosed: () => false,
        mainFrame: () => mainFrame,
        frames: () => [mainFrame as never],
      },
      timeoutMs: 15,
    });
    expect(timedOut).toBeUndefined();
  });

  it("tracks trusted user edits and ignores searchboxes, whitespace, untrusted edits, and submitted inputs", () => {
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const sandbox: Record<string, unknown> = {
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    sandbox.globalThis = sandbox;
    const context = NodeVM.createContext(sandbox);

    NodeVM.runInContext(WATCH_EDITS_SCRIPT, context);
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(false);

    const makeField = (opts: {
      localName: string;
      type?: string;
      value?: string;
      role?: string;
      inSearch?: boolean;
      connected?: boolean;
    }) => ({
      localName: opts.localName,
      type: opts.type ?? "text",
      value: opts.value ?? "",
      defaultValue: "",
      isContentEditable: false,
      isConnected: opts.connected ?? true,
      getAttribute: (name: string) => (name === "role" ? (opts.role ?? null) : null),
      closest: () => (opts.inSearch ? {} : null),
    });

    const emit = (type: string, event: unknown) => {
      for (const fn of listeners.get(type) ?? []) fn(event);
    };

    // Untrusted input does not count.
    const untrustedInput = makeField({ localName: "textarea", value: "draft" });
    emit("input", { isTrusted: false, composedPath: () => [untrustedInput] });
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(false);

    // Searchbox input does not count.
    const searchbox = makeField({ localName: "input", role: "searchbox", value: "query" });
    emit("input", { isTrusted: true, composedPath: () => [searchbox] });
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(false);

    // Trusted edit with real text counts; zero-width / whitespace alone does not.
    const draft = makeField({ localName: "textarea", value: "\u200b   \ufeff" });
    emit("input", { isTrusted: true, composedPath: () => [draft] });
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(false);
    draft.value = "Hello world";
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(true);

    // Form submit clears contained edited fields.
    emit("submit", { target: { contains: (el: unknown) => el === draft } });
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(false);

    // Pressing Enter in an <input> clears its draft status.
    const textInput = makeField({ localName: "input", type: "text", value: "reply" });
    emit("input", { isTrusted: true, composedPath: () => [textInput] });
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(true);
    emit("keydown", { isTrusted: true, key: "Enter", composedPath: () => [textInput] });
    expect(NodeVM.runInContext(EDITED_TEXT_SCRIPT, context)).toBe(false);
  });
});
