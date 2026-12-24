import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type { OpenBotClientComputerCommand } from "@t3tools/contracts/openbotClientComputer";
import { describe, expect, it } from "vite-plus/test";

import { executeClientComputerCommand } from "./ClientComputerBridge";

const noopComputerUse = async () => ({
  _tag: "Failure" as const,
  cause: null as never,
});

describe("ClientComputerBridge executeClientComputerCommand", () => {
  it("delegates native filesystem, shell, local open, and screenshot commands to Electron desktopBridge.clientComputer", async () => {
    const received: OpenBotClientComputerCommand[] = [];
    const nativeRunner: NonNullable<DesktopBridge["clientComputer"]> = {
      machineInfo: async () => ({
        platform: "darwin",
        home: "/Users/tester",
        shell: "/bin/zsh",
        displays: [{ id: "1", width: 1920, height: 1080, scaleFactor: 2, primary: true }],
      }),
      execute: async (command) => {
        received.push(command);
        if (command.kind === "screenshot") {
          return { ok: true, text: "Screenshot of the main display (1920x1080)", image: "cG5n" };
        }
        if (command.kind === "read_file" && command.path === "/missing") {
          return { ok: false, code: "not-found", message: "Not found: /missing" };
        }
        return { ok: true, text: `executed:${command.kind}`, image: null };
      },
    };

    const runOutcome = await executeClientComputerCommand(
      { kind: "run", command: "echo hi", cwd: null, timeoutMs: 5_000 },
      null,
      false,
      noopComputerUse,
      nativeRunner,
    );
    expect(runOutcome).toEqual({
      ok: true,
      result: { text: "executed:run", image: null },
      detail: "run",
    });

    const openLocal = await executeClientComputerCommand(
      { kind: "open", target: "/Users/tester/notes.md" },
      null,
      false,
      noopComputerUse,
      nativeRunner,
    );
    expect(openLocal.ok).toBe(true);

    const shot = await executeClientComputerCommand(
      { kind: "screenshot" },
      null,
      false,
      noopComputerUse,
      nativeRunner,
    );
    expect(shot).toEqual({
      ok: true,
      result: { text: "Screenshot of the main display (1920x1080)", image: "cG5n" },
      detail: "screenshot",
    });

    const missing = await executeClientComputerCommand(
      { kind: "read_file", path: "/missing" },
      null,
      false,
      noopComputerUse,
      nativeRunner,
    );
    expect(missing).toEqual({
      ok: false,
      errorCode: "not-found",
      error: "Not found: /missing",
    });

    expect(received.map((cmd) => cmd.kind)).toEqual(["run", "open", "screenshot", "read_file"]);
  });

  it("returns a clear fallback message on plain Web browsers without desktopBridge.clientComputer", async () => {
    const outcome = await executeClientComputerCommand(
      { kind: "run", command: "ls", cwd: null, timeoutMs: 5_000 },
      null,
      false,
      noopComputerUse,
      undefined,
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.errorCode).toBe("failed");
      expect(outcome.error).toContain("desktop app");
    }
  });

  it("supports typeText, keyPress, and hotkey tools with argument validation and native delegation", async () => {
    const received: OpenBotClientComputerCommand[] = [];
    const nativeRunner: NonNullable<DesktopBridge["clientComputer"]> = {
      machineInfo: async () => ({
        platform: "darwin",
        home: "/Users/tester",
        shell: "/bin/zsh",
        displays: [],
      }),
      execute: async (command) => {
        received.push(command);
        return { ok: true, text: `ok:${command.kind}`, image: null };
      },
    };

    const toolsList = await executeClientComputerCommand(
      { kind: "computer_tools", tool: null },
      null,
      true,
      noopComputerUse,
      nativeRunner,
    );
    expect(toolsList.ok).toBe(true);
    if (toolsList.ok) {
      expect(toolsList.result.text).toContain("typeText");
      expect(toolsList.result.text).toContain("keyPress");
      expect(toolsList.result.text).toContain("hotkey");
    }

    const typed = await executeClientComputerCommand(
      { kind: "computer_use", tool: "typeText", arguments: { text: "hello world" } },
      null,
      true,
      noopComputerUse,
      nativeRunner,
    );
    expect(typed.ok).toBe(true);

    const pressed = await executeClientComputerCommand(
      { kind: "computer_use", tool: "keyPress", arguments: { key: "Enter", modifiers: ["cmd"] } },
      null,
      true,
      noopComputerUse,
      nativeRunner,
    );
    expect(pressed.ok).toBe(true);

    const combo = await executeClientComputerCommand(
      { kind: "computer_use", tool: "hotkey", arguments: { keys: ["cmd", "shift", "p"] } },
      null,
      true,
      noopComputerUse,
      nativeRunner,
    );
    expect(combo.ok).toBe(true);

    expect(received).toEqual([
      { kind: "computer_use", tool: "type_text", arguments: { text: "hello world" } },
      { kind: "computer_use", tool: "key_press", arguments: { key: "Enter", modifiers: ["cmd"] } },
      { kind: "computer_use", tool: "key_press", arguments: { key: "cmd+shift+p" } },
    ]);

    const invalidType = await executeClientComputerCommand(
      { kind: "computer_use", tool: "typeText", arguments: {} },
      null,
      true,
      noopComputerUse,
      nativeRunner,
    );
    expect(invalidType.ok).toBe(false);
    if (!invalidType.ok) {
      expect(invalidType.errorCode).toBe("failed");
    }

    const noNative = await executeClientComputerCommand(
      { kind: "computer_use", tool: "keyPress", arguments: { key: "Escape" } },
      null,
      true,
      noopComputerUse,
      undefined,
    );
    expect(noNative.ok).toBe(false);
    if (!noNative.ok) {
      expect(noNative.errorCode).toBe("not-shared");
    }
  });
});
