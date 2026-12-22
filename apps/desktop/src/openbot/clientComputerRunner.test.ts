// oxlint-disable effecttsgo/node-builtin-import -- Unit test exercises local temp directories against the Node desktop runner.

import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  cancelClientComputerApproval,
  capHeadTailText,
  CLIENT_COMPUTER_IMAGE_LIMIT,
  encodeComputerImage,
  executeClientComputerCommand,
  getClientComputerMachineInfo,
  mapClientComputerPlatform,
  requestClientComputerApproval,
  runCuaDriverDaemonTool,
  type ClientComputerImageLike,
} from "./clientComputerRunner.ts";

describe("clientComputerRunner", () => {
  let tempDir = "";
  const testPlatform: NodeJS.Platform = "darwin";

  beforeEach(async () => {
    tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "openbot-cc-runner-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await NodeFSP.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("maps machineInfo with platform, home, shell, and displays", async () => {
    expect(mapClientComputerPlatform("darwin")).toBe("darwin");
    expect(mapClientComputerPlatform("win32")).toBe("win32");
    expect(mapClientComputerPlatform("linux")).toBe("linux");
    expect(() => mapClientComputerPlatform("freebsd")).toThrow(
      "Unsupported client computer platform: freebsd",
    );

    const info = await getClientComputerMachineInfo({
      platform: "darwin",
      home: tempDir,
      shell: "/bin/zsh",
      getDisplays: () => [{ id: "1", width: 2560, height: 1440, scaleFactor: 2, primary: true }],
    });
    expect(info).toEqual({
      platform: "darwin",
      home: tempDir,
      shell: "/bin/zsh",
      displays: [{ id: "1", width: 2560, height: 1440, scaleFactor: 2, primary: true }],
    });
  });

  it("writes, appends, reads text, detects binary, and reads image files", async () => {
    const deps = {
      platform: testPlatform,
      home: tempDir,
      shell: "/bin/sh",
      readImageFile: async () => ({ base64: "aW1hZ2U=", width: 64, height: 32 }),
    };

    const writeRes = await executeClientComputerCommand(
      { kind: "write_file", path: "nested/hello.txt", text: "Hello", append: false },
      deps,
    );
    expect(writeRes.ok).toBe(true);

    const appendRes = await executeClientComputerCommand(
      { kind: "write_file", path: "nested/hello.txt", text: " World", append: true },
      deps,
    );
    expect(appendRes.ok).toBe(true);

    const readRes = await executeClientComputerCommand(
      { kind: "read_file", path: "nested/hello.txt" },
      deps,
    );
    expect(readRes).toEqual({ ok: true, text: "Hello World", image: null });

    await NodeFSP.writeFile(
      NodePath.join(tempDir, "bin.dat"),
      Buffer.from([0x89, 0x50, 0x00, 0x47]),
    );
    const binaryRes = await executeClientComputerCommand(
      { kind: "read_file", path: "bin.dat" },
      deps,
    );
    expect(binaryRes.ok).toBe(true);
    if (binaryRes.ok) {
      expect(binaryRes.text).toContain("binary file");
      expect(binaryRes.image).toBeNull();
    }

    await NodeFSP.writeFile(NodePath.join(tempDir, "pic.png"), Buffer.from([1, 2, 3]));
    const imgRes = await executeClientComputerCommand({ kind: "read_file", path: "pic.png" }, deps);
    expect(imgRes.ok).toBe(true);
    if (imgRes.ok) {
      expect(imgRes.image).toBe("aW1hZ2U=");
      expect(imgRes.text).toContain("(64x32)");
    }

    const missingRes = await executeClientComputerCommand(
      { kind: "read_file", path: "does-not-exist.txt" },
      deps,
    );
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.code).toBe("not-found");
    }
  });

  it("lists directories sorted with folders first", async () => {
    await NodeFSP.mkdir(NodePath.join(tempDir, "beta-dir"));
    await NodeFSP.writeFile(NodePath.join(tempDir, "alpha.txt"), "abc", "utf8");

    const res = await executeClientComputerCommand(
      { kind: "list_directory", path: "." },
      { platform: testPlatform, home: tempDir, shell: "/bin/sh" },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      const lines = res.text.split("\n");
      expect(lines[0]).toContain("(2 entries)");
      expect(lines[1]).toBe("beta-dir/");
      expect(lines[2]).toContain("alpha.txt");
    }
  });

  it("runs shell commands, handles missing cwd, and enforces timeout", async () => {
    const deps = { platform: testPlatform, home: tempDir, shell: "/bin/sh" };

    const okRes = await executeClientComputerCommand(
      { kind: "run", command: "printf 'hi-runner'", cwd: ".", timeoutMs: 5_000 },
      deps,
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.text).toContain("Exit code: 0");
      expect(okRes.text).toContain("hi-runner");
    }

    const badCwd = await executeClientComputerCommand(
      { kind: "run", command: "echo nope", cwd: "missing-dir", timeoutMs: 5_000 },
      deps,
    );
    expect(badCwd.ok).toBe(false);
    if (!badCwd.ok) {
      expect(badCwd.code).toBe("not-found");
    }

    const timedOut = await executeClientComputerCommand(
      { kind: "run", command: "sleep 5", cwd: ".", timeoutMs: 1_000 },
      deps,
    );
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) {
      expect(timedOut.code).toBe("timeout");
    }
  });

  it("truncates large output keeping head and tail", () => {
    const large = `${"A".repeat(100_000)}${"B".repeat(100_000)}`;
    const capped = capHeadTailText(large, 150_000);
    expect(capped).toContain("bytes left out");
    expect(capped.startsWith("AAAA")).toBe(true);
    expect(capped.endsWith("BBBB")).toBe(true);
  });

  it("handles open, screenshot, rename, computer_tools, and computer_use", async () => {
    const openedUrls: string[] = [];
    const openedPaths: string[] = [];
    let clip = "";

    const deps = {
      platform: testPlatform,
      home: tempDir,
      shell: "/bin/sh",
      openExternal: async (url: string) => {
        openedUrls.push(url);
      },
      openPath: async (targetPath: string) => {
        openedPaths.push(targetPath);
        return "";
      },
      captureScreenshot: async () => ({ base64: "c2hvdA==", width: 1280, height: 720 }),
      readClipboardText: () => clip,
      writeClipboardText: (value: string) => {
        clip = value;
      },
    };

    const webOpen = await executeClientComputerCommand(
      { kind: "open", target: "https://example.com" },
      deps,
    );
    expect(webOpen.ok).toBe(true);
    expect(openedUrls).toEqual(["https://example.com"]);

    const fileOpen = await executeClientComputerCommand(
      { kind: "open", target: "docs/spec.pdf" },
      deps,
    );
    expect(fileOpen.ok).toBe(true);
    expect(openedPaths).toEqual([NodePath.join(tempDir, "docs/spec.pdf")]);

    const shot = await executeClientComputerCommand({ kind: "screenshot" }, deps);
    expect(shot).toEqual({
      ok: true,
      text: "Screenshot of the main display (1280x720)",
      image: "c2hvdA==",
    });

    const renamed = await executeClientComputerCommand({ kind: "rename", name: "Work Mac" }, deps);
    expect(renamed.ok).toBe(true);

    const tools = await executeClientComputerCommand({ kind: "computer_tools", tool: null }, deps);
    expect(tools.ok).toBe(true);
    if (tools.ok) {
      expect(tools.text).toContain("screenshot");
      expect(tools.text).toContain("clipboard_read");
    }

    const writeClip = await executeClientComputerCommand(
      { kind: "computer_use", tool: "clipboard_write", arguments: { text: "hello-clip" } },
      deps,
    );
    expect(writeClip.ok).toBe(true);

    const readClip = await executeClientComputerCommand(
      { kind: "computer_use", tool: "clipboard_read", arguments: {} },
      deps,
    );
    expect(readClip).toEqual({ ok: true, text: "hello-clip", image: null });

    const unsupported = await executeClientComputerCommand(
      { kind: "computer_use", tool: "teleport_mouse", arguments: {} },
      deps,
    );
    expect(unsupported.ok).toBe(false);
  });

  it("supports mouse, typing, window list, UI tree, idle time, and releases display awake guard", async () => {
    const jxaCalls: Array<{ script: string; args: readonly string[] }> = [];
    const appleCalls: string[] = [];
    let awakeAcquired = 0;
    let awakeReleased = 0;

    const deps = {
      platform: testPlatform,
      home: tempDir,
      shell: "/bin/sh",
      runAppleScript: async (script: string) => {
        appleCalls.push(script);
        return "ok";
      },
      runJxaScript: async (script: string, args: readonly string[] = []) => {
        jxaCalls.push({ script, args });
        return JSON.stringify({ args });
      },
      getSystemIdleTime: () => 17,
      acquireDisplayAwake: () => {
        awakeAcquired += 1;
        return () => {
          awakeReleased += 1;
        };
      },
    };

    const moveRes = await executeClientComputerCommand(
      { kind: "computer_use", tool: "mouse_move", arguments: { x: 120, y: 240 } },
      deps,
    );
    expect(moveRes.ok).toBe(true);

    const clickRes = await executeClientComputerCommand(
      {
        kind: "computer_use",
        tool: "mouse_click",
        arguments: { x: 300, y: 400, button: "right", clicks: 2 },
      },
      deps,
    );
    expect(clickRes.ok).toBe(true);

    const dragRes = await executeClientComputerCommand(
      {
        kind: "computer_use",
        tool: "mouse_drag",
        arguments: { fromX: 10, fromY: 20, toX: 200, toY: 250 },
      },
      deps,
    );
    expect(dragRes.ok).toBe(true);

    const scrollRes = await executeClientComputerCommand(
      {
        kind: "computer_use",
        tool: "mouse_scroll",
        arguments: { x: 50, y: 60, deltaX: 0, deltaY: -4 },
      },
      deps,
    );
    expect(scrollRes.ok).toBe(true);

    const typeRes = await executeClientComputerCommand(
      { kind: "computer_use", tool: "type_text", arguments: { text: "Hello Bud" } },
      deps,
    );
    expect(typeRes.ok).toBe(true);
    expect(appleCalls.at(-1)).toContain('keystroke "Hello Bud"');

    const windowsRes = await executeClientComputerCommand(
      { kind: "computer_use", tool: "list_windows", arguments: { app: "Safari" } },
      deps,
    );
    expect(windowsRes.ok).toBe(true);

    const treeRes = await executeClientComputerCommand(
      {
        kind: "computer_use",
        tool: "read_structured_tree",
        arguments: { app: "Safari", query: "Search", maxElements: 40 },
      },
      deps,
    );
    expect(treeRes.ok).toBe(true);

    const idleRes = await executeClientComputerCommand(
      { kind: "computer_use", tool: "get_idle_time", arguments: {} },
      deps,
    );
    expect(idleRes).toEqual({ ok: true, text: "17", image: null });

    expect(jxaCalls.map((call) => call.args)).toEqual([
      ["120", "240"],
      ["300", "400", "right", "2"],
      ["10", "20", "200", "250"],
      ["50", "60", "-4", "0"],
      ["Safari"],
      ["Safari", "Search", "40"],
    ]);
    expect(awakeAcquired).toBe(8);
    expect(awakeReleased).toBe(8);

    const catalogRes = await executeClientComputerCommand(
      { kind: "computer_tools", tool: null },
      deps,
    );
    expect(catalogRes.ok).toBe(true);
    if (catalogRes.ok) {
      expect(catalogRes.text).toContain("mouse_click");
      expect(catalogRes.text).toContain("mouse_drag");
      expect(catalogRes.text).toContain("read_structured_tree");
      expect(catalogRes.text).toContain("list_windows");
    }
  });

  it("executes Windows PowerShell/.NET automation actions without unsupported driver stubs", async () => {
    const psCalls: Array<{ script: string; args: readonly string[] }> = [];
    const deps = {
      platform: "win32" as const,
      home: tempDir,
      shell: "powershell.exe",
      acquireDisplayAwake: () => () => undefined,
      runPowerShell: async (script: string, args: readonly string[] = []) => {
        psCalls.push({ script, args });
        if (script.includes("GetWindowRect")) {
          return JSON.stringify([
            { app: "notepad", title: "Notes", frontmost: true, bounds: null },
          ]);
        }
        return JSON.stringify({ ok: true, args });
      },
    };

    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "activate_app", arguments: { app: "notepad" } },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "key_press",
            arguments: { key: "c", modifiers: ["control"] },
          },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "type_text", arguments: { text: "hi+1" } },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "mouse_click",
            arguments: { x: 10, y: 20, button: "right" },
          },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "mouse_drag",
            arguments: { fromX: 1, fromY: 2, toX: 30, toY: 40 },
          },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "mouse_scroll", arguments: { deltaY: -3 } },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "list_windows", arguments: {} },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "read_structured_tree", arguments: { app: "notepad" } },
          deps,
        )
      ).ok,
    ).toBe(true);

    expect(psCalls.map((call) => call.args)).toEqual([
      ["notepad"],
      ["^c"],
      ["hi{+}1"],
      ["10", "20", "right", "1"],
      ["1", "2", "30", "40"],
      ["", "", "-3", "0"],
      [""],
      ["notepad", "", "120"],
    ]);
    for (const call of psCalls) {
      expect(call.script).not.toContain("??");
    }
    const scrollCall = psCalls[5];
    expect(scrollCall?.script).toContain(
      "-not [string]::IsNullOrEmpty($env:OPENBOT_ARG_0) -and -not [string]::IsNullOrEmpty($env:OPENBOT_ARG_1)",
    );
    expect(scrollCall?.script).not.toContain('$env:OPENBOT_ARG_0 -ne ""');

    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "ctrl+shift++" } },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(psCalls.at(-1)?.args).toEqual(["^+{+}"]);
  });

  it("translates macOS named keys and modifier combos to AppleScript key codes and Linux ydotool fallbacks", async () => {
    const appleCalls: string[] = [];
    const macDeps = {
      platform: "darwin" as const,
      home: tempDir,
      shell: "/bin/sh",
      acquireDisplayAwake: () => () => undefined,
      runAppleScript: async (script: string) => {
        appleCalls.push(script);
        return "ok";
      },
    };

    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "enter" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "cmd+c" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "key_press",
            arguments: { key: "escape", modifiers: ["shift"] },
          },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "forwarddelete" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "up" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "f12" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "cmd++" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "ctrl+shift++" } },
          macDeps,
        )
      ).ok,
    ).toBe(true);

    expect(appleCalls).toEqual([
      'tell application "System Events" to key code 36',
      'tell application "System Events" to keystroke "c" using {command down}',
      'tell application "System Events" to key code 53 using {shift down}',
      'tell application "System Events" to key code 117',
      'tell application "System Events" to key code 126',
      'tell application "System Events" to key code 111',
      'tell application "System Events" to keystroke "+" using {command down}',
      'tell application "System Events" to keystroke "+" using {control down, shift down}',
    ]);

    const ydotoolCalls: Array<{ command: string; args: readonly string[] }> = [];
    const linuxFallbackDeps = {
      platform: "linux" as const,
      home: tempDir,
      shell: "/bin/sh",
      acquireDisplayAwake: () => () => undefined,
      runLinuxTool: async (command: string, args: readonly string[]) => {
        if (command === "xdotool") {
          throw new Error("xdotool not found");
        }
        ydotoolCalls.push({ command, args });
        return "";
      },
    };

    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "key_press", arguments: { key: "ctrl+enter" } },
          linuxFallbackDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "mouse_click",
            arguments: { x: 150, y: 260, button: "right", clicks: 2 },
          },
          linuxFallbackDeps,
        )
      ).ok,
    ).toBe(true);

    expect(ydotoolCalls).toEqual([
      { command: "ydotool", args: ["key", "29:1", "28:1", "28:0", "29:0"] },
      { command: "ydotool", args: ["mousemove", "--absolute", "-x", "150", "-y", "260"] },
      { command: "ydotool", args: ["click", "--repeat", "2", "0xC1"] },
    ]);
  });

  it("executes Linux xdotool/wmctrl automation actions without unsupported driver stubs", async () => {
    const linuxCalls: Array<{ command: string; args: readonly string[] }> = [];
    const deps = {
      platform: "linux" as const,
      home: tempDir,
      shell: "/bin/sh",
      acquireDisplayAwake: () => () => undefined,
      runLinuxTool: async (command: string, args: readonly string[]) => {
        linuxCalls.push({ command, args });
        if (command === "wmctrl" && args[0] === "-lGp") {
          return "0x01000003  0 4321  100 200 800 600 host Firefox Browser\n";
        }
        return "";
      },
    };

    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "activate_app", arguments: { app: "Firefox" } },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "key_press",
            arguments: { key: "enter", modifiers: ["ctrl", "shift"] },
          },
          deps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          { kind: "computer_use", tool: "mouse_move", arguments: { x: 42, y: 84 } },
          deps,
        )
      ).ok,
    ).toBe(true);
    const windowsRes = await executeClientComputerCommand(
      { kind: "computer_use", tool: "list_windows", arguments: { app: "firefox" } },
      deps,
    );
    expect(windowsRes.ok).toBe(true);
    if (windowsRes.ok) {
      expect(JSON.parse(windowsRes.text)).toEqual([
        {
          app: "pid:4321",
          title: "Firefox Browser",
          frontmost: true,
          bounds: { x: 100, y: 200, width: 800, height: 600 },
        },
      ]);
    }

    expect(linuxCalls).toEqual([
      { command: "wmctrl", args: ["-a", "Firefox"] },
      { command: "xdotool", args: ["key", "--clearmodifiers", "ctrl+shift+Return"] },
      { command: "xdotool", args: ["mousemove", "--sync", "42", "84"] },
      { command: "wmctrl", args: ["-lGp"] },
    ]);
  });

  it("progressively downscales screenshots as JPEG within CLIENT_COMPUTER_IMAGE_LIMIT", () => {
    const attempts: Array<{ width: number; height: number; quality: number }> = [];
    const makeImage = (width: number, height: number): ClientComputerImageLike => ({
      isEmpty: () => false,
      getSize: () => ({ width, height }),
      resize: ({ width: nextW, height: nextH }) => makeImage(nextW, nextH),
      toJPEG: (quality: number) => {
        attempts.push({ width, height, quality });
        // Simulate large JPEG until side <= 1024.
        const byteCount = width > 1024 ? CLIENT_COMPUTER_IMAGE_LIMIT : 120;
        return Buffer.alloc(byteCount, 0x41);
      },
    });
    const encoded = encodeComputerImage(makeImage(3200, 2000));
    expect(encoded).not.toBeNull();
    expect(encoded?.width).toBe(1024);
    expect(encoded?.height).toBe(640);
    expect(encoded?.base64.length).toBeLessThanOrEqual(CLIENT_COMPUTER_IMAGE_LIMIT);
    expect(attempts.map((step) => `${step.width}@${step.quality}`)).toEqual([
      "1600@80",
      "1600@60",
      "1280@60",
      "1024@50",
    ]);
  });

  it("prompts via native OS dialog for approval and enforces deny decisions", async () => {
    let attentionCalled = 0;
    const approval = await requestClientComputerApproval(
      {
        agentName: "Atlas",
        serverName: "Work",
        command: { kind: "run", command: "echo hi", cwd: null, timeoutMs: 5_000 },
      },
      {
        attention: () => {
          attentionCalled += 1;
        },
        dialog: {
          showMessageBox: async () => ({ response: 2, checkboxChecked: false }),
        },
      },
    );
    expect(attentionCalled).toBe(1);
    expect(approval).toBe("always");

    const denied = await executeClientComputerCommand(
      { kind: "run", command: "echo blocked", cwd: tempDir, timeoutMs: 5_000 },
      {
        platform: testPlatform,
        home: tempDir,
        approvalContext: { agentName: "Atlas", serverName: "Work", requireApproval: true },
        approveCommand: async () => "deny",
      },
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.code).toBe("denied");
    }
  });

  it("uses JXA Unicode typing on macOS for non-ASCII/newlines, ydotool fallback on Linux, and cua-driver delegation", async () => {
    const jxaCalls: Array<{ script: string; args: readonly string[] }> = [];
    const macUnicodeRes = await executeClientComputerCommand(
      { kind: "computer_use", tool: "type_text", arguments: { text: "你好\n🚀" } },
      {
        platform: "darwin",
        home: tempDir,
        acquireDisplayAwake: () => () => undefined,
        runJxaScript: async (script, args = []) => {
          jxaCalls.push({ script, args });
          return "ok";
        },
      },
    );
    expect(macUnicodeRes.ok).toBe(true);
    expect(jxaCalls).toHaveLength(1);
    expect(jxaCalls[0]?.script).toContain("CGEventKeyboardSetUnicodeString");
    expect(jxaCalls[0]?.args).toEqual(["你好\n🚀"]);

    const linuxFallbacks: Array<{ command: string; args: readonly string[] }> = [];
    const linuxDeps = {
      platform: "linux" as const,
      home: tempDir,
      acquireDisplayAwake: () => () => undefined,
      runLinuxTool: async (command: string, args: readonly string[]) => {
        if (command === "xdotool") throw new Error("xdotool unavailable on Wayland");
        linuxFallbacks.push({ command, args });
        return "";
      },
    };
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "mouse_drag",
            arguments: { fromX: 10, fromY: 20, toX: 100, toY: 120 },
          },
          linuxDeps,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await executeClientComputerCommand(
          {
            kind: "computer_use",
            tool: "mouse_scroll",
            arguments: { x: 50, y: 60, deltaX: 0, deltaY: -3 },
          },
          linuxDeps,
        )
      ).ok,
    ).toBe(true);
    expect(linuxFallbacks).toEqual([
      { command: "ydotool", args: ["mousemove", "--absolute", "-x", "10", "-y", "20"] },
      { command: "ydotool", args: ["click", "0x40"] },
      { command: "ydotool", args: ["mousemove", "--absolute", "-x", "100", "-y", "120"] },
      { command: "ydotool", args: ["click", "0x80"] },
      { command: "ydotool", args: ["mousemove", "--absolute", "-x", "50", "-y", "60"] },
      { command: "ydotool", args: ["mousemove", "--wheel", "-x", "0", "-y", "-3"] },
    ]);

    const delegated = await executeClientComputerCommand(
      { kind: "computer_use", tool: "browser_prepare", arguments: { profile: "default" } },
      {
        platform: "darwin",
        home: tempDir,
        acquireDisplayAwake: () => () => undefined,
        delegateCuaDriver: async (tool, args) => ({
          ok: true,
          text: `delegated:${tool}:${String(args.profile)}`,
          image: null,
        }),
      },
    );
    expect(delegated).toEqual({
      ok: true,
      text: "delegated:browser_prepare:default",
      image: null,
    });
  });

  it("supports approval cancellation by requestId, human-readable serverDisplayName, and UUID fallback", async () => {
    let seenMessage = "";
    let seenSignal: AbortSignal | undefined;

    const pending = requestClientComputerApproval(
      {
        requestId: "req-cancel-1",
        agentName: "Atlas",
        serverName: "550e8400-e29b-41d4-a716-446655440000",
        serverDisplayName: "Studio Mac",
        command: { kind: "read_file", path: "/tmp/notes.md" },
      },
      {
        attention: () => undefined,
        dialog: {
          showMessageBox: async (firstArg) => {
            const opts = firstArg as Electron.MessageBoxOptions;
            seenMessage = opts.message;
            seenSignal = opts.signal;
            return await new Promise((resolve) => {
              opts.signal?.addEventListener(
                "abort",
                () => resolve({ response: 0, checkboxChecked: false }),
                { once: true },
              );
            });
          },
        },
      },
    );

    expect(seenMessage).toContain("Studio Mac");
    expect(seenMessage).not.toContain("550e8400-e29b-41d4-a716-446655440000");
    expect(seenSignal?.aborted).toBe(false);
    expect(cancelClientComputerApproval("req-cancel-1")).toBe(true);
    expect(seenSignal?.aborted).toBe(true);
    expect(await pending).toBe("deny");

    let uuidFallbackMessage = "";
    const denied = await requestClientComputerApproval(
      {
        agentName: "Atlas",
        serverName: "550e8400-e29b-41d4-a716-446655440000",
        command: { kind: "screenshot" },
      },
      {
        attention: () => undefined,
        dialog: {
          showMessageBox: async (firstArg) => {
            const opts = firstArg as Electron.MessageBoxOptions;
            uuidFallbackMessage = opts.message;
            return { response: 0, checkboxChecked: false };
          },
        },
      },
    );
    expect(denied).toBe("deny");
    expect(uuidFallbackMessage).not.toContain("550e8400-e29b-41d4-a716-446655440000");
  });

  it("delegates computer_use calls to a running cua-driver daemon socket before OS fallback", async () => {
    const socketPath = NodePath.join(tempDir, "driver.sock");
    const received: Array<Record<string, unknown>> = [];
    const server = NodeNet.createServer((socket) => {
      socket.setEncoding("utf8");
      let buf = "";
      socket.on("data", (chunk: string) => {
        buf += chunk;
        const idx = buf.indexOf("\n");
        if (idx === -1) return;
        const req = JSON.parse(buf.slice(0, idx)) as Record<string, unknown>;
        received.push(req);
        socket.end(
          `${JSON.stringify({
            ok: true,
            result: {
              content: [
                { type: "text", text: `daemon:${String(req.name)}` },
                { type: "image", data: "aW1nZGF0YQ==" },
              ],
            },
          })}\n`,
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const direct = await runCuaDriverDaemonTool(socketPath, "click", { x: 12, y: 34 });
      expect(direct).toEqual({ ok: true, text: "daemon:click", image: "aW1nZGF0YQ==" });
      expect(received[0]?.method).toBe("call");
      expect(received[0]?.name).toBe("click");

      const viaRunner = await executeClientComputerCommand(
        { kind: "computer_use", tool: "mouse_click", arguments: { x: 1, y: 2 } },
        {
          platform: "darwin",
          home: tempDir,
          acquireDisplayAwake: () => () => undefined,
          cuaDriverSocketPath: socketPath,
        },
      );
      expect(viaRunner).toEqual({ ok: true, text: "daemon:mouse_click", image: "aW1nZGF0YQ==" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
