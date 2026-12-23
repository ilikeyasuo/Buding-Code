import { describe, expect, it } from "vite-plus/test";

import {
  boundedPasteText,
  BROWSER_VIEW_MAX_CLIPBOARD_TEXT,
  hardwareClipboardAction,
  hardwareKeyInputs,
  namedKeyInputs,
} from "./browserKeys";
import { browserPermissionSite, parseAuthDialogMessage } from "./browserOverlayLogic";

describe("browser companion overlays (mobile)", () => {
  it("maps named hardware keys and Enter carriage return with DOM keyCodes", () => {
    expect(namedKeyInputs("Enter")).toEqual([
      {
        type: "key",
        action: "down",
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        text: "\r",
        modifiers: 0,
      },
      { type: "key", action: "up", key: "Enter", code: "Enter", keyCode: 13, modifiers: 0 },
    ]);
    expect(hardwareKeyInputs({ key: "ArrowLeft", text: "", modifiers: 8 })).toEqual([
      {
        type: "key",
        action: "down",
        key: "ArrowLeft",
        code: "ArrowLeft",
        keyCode: 37,
        modifiers: 8,
      },
      { type: "key", action: "up", key: "ArrowLeft", code: "ArrowLeft", keyCode: 37, modifiers: 8 },
    ]);
    expect(hardwareKeyInputs({ key: "UnknownKey", text: "", modifiers: 0 })).toEqual([]);
  });

  it("maps printable keys and shortcut combinations without emitting text on Ctrl/Meta", () => {
    expect(hardwareKeyInputs({ key: "", text: "a", modifiers: 0 })).toEqual([
      { type: "key", action: "down", key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 0 },
      { type: "key", action: "up", key: "a", code: "KeyA", keyCode: 65, modifiers: 0 },
    ]);
    expect(hardwareKeyInputs({ key: "", text: "C", modifiers: 4 })).toEqual([
      { type: "key", action: "down", key: "c", code: "KeyC", keyCode: 67, modifiers: 4 },
      { type: "key", action: "up", key: "c", code: "KeyC", keyCode: 67, modifiers: 4 },
    ]);
  });

  it("detects Cmd/Ctrl+C and Cmd/Ctrl+V clipboard actions", () => {
    expect(hardwareClipboardAction({ key: "", text: "v", modifiers: 4 })).toBe("paste");
    expect(hardwareClipboardAction({ key: "", text: "C", modifiers: 2 })).toBe("copy");
    expect(hardwareClipboardAction({ key: "", text: "v", modifiers: 4 | 8 })).toBeNull();
    expect(hardwareClipboardAction({ key: "", text: "a", modifiers: 4 })).toBeNull();
    expect(boundedPasteText("x".repeat(BROWSER_VIEW_MAX_CLIPBOARD_TEXT + 10)).length).toBe(
      BROWSER_VIEW_MAX_CLIPBOARD_TEXT,
    );
  });

  it("extracts site host and realm from ServerBrowser auth challenge messages", () => {
    expect(
      parseAuthDialogMessage(
        "https://admin.example.com:8443 asks you to sign in. It says: Internal",
      ),
    ).toEqual({ site: "admin.example.com:8443", realm: "Internal" });
    expect(
      parseAuthDialogMessage("The proxy http://proxy.local:3128 asks you to sign in."),
    ).toEqual({
      site: "proxy.local:3128",
      realm: null,
    });
    expect(browserPermissionSite("https://maps.example.com/path")).toBe("maps.example.com");
  });
});
