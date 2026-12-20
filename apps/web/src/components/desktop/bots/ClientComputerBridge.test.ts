import type { DesktopBridge, OpenBotClientComputerCommand } from "@t3tools/contracts";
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
});
