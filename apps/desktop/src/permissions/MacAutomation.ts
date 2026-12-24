// oxlint-disable effecttsgo/node-builtin-import -- macOS Automation TCC prompts invoke osascript directly.
import * as NodeChildProcess from "node:child_process";
import type { MacAutomationResult, MacAutomationTarget } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logWarning } = makeComponentLogger("desktop-mac-automation");

export const MAC_AUTOMATION_BUNDLE_IDS: Record<MacAutomationTarget, string> = {
  calendar: "com.apple.iCal",
  contacts: "com.apple.AddressBook",
  mail: "com.apple.mail",
  notes: "com.apple.Notes",
  reminders: "com.apple.reminders",
  messages: "com.apple.MobileSMS",
  safari: "com.apple.Safari",
};

const PROMPT_DEADLINE_MS = 120_000;
const NOT_AUTHORIZED = "-1743";

export function automationScript(bundleId: string): string {
  const app = `application id "${bundleId}"`;
  return [
    `set wasRunning to ${app} is running`,
    `tell ${app} to count windows`,
    "if not wasRunning then",
    "try",
    `tell ${app} to quit`,
    "end try",
    "end if",
  ].join("\n");
}

export type MacAutomationExecutor = (
  script: string,
  options: { readonly timeout: number; readonly signal: AbortSignal },
) => Promise<{ readonly error: Error | null; readonly stderr: string }>;

const defaultExecutor: MacAutomationExecutor = (script, options) =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "osascript",
      ["-e", script],
      { timeout: options.timeout, signal: options.signal },
      (error, _stdout, stderr) => {
        resolve({ error, stderr: stderr ?? "" });
      },
    );
  });

const requestOne = Effect.fn("desktop.permissions.requestMacAutomationTarget")(function* (
  target: MacAutomationTarget,
  execute: MacAutomationExecutor,
) {
  const result = yield* Effect.promise((signal) =>
    execute(automationScript(MAC_AUTOMATION_BUNDLE_IDS[target]), {
      timeout: PROMPT_DEADLINE_MS,
      signal,
    }),
  );
  if (!result.error) {
    return { target, status: "granted" } satisfies MacAutomationResult;
  }
  if (result.stderr.includes(NOT_AUTHORIZED)) {
    return { target, status: "denied" } satisfies MacAutomationResult;
  }
  yield* logWarning("macOS Automation access could not be requested.", {
    target,
    message: result.error.message,
  });
  return { target, status: "failed" } satisfies MacAutomationResult;
});

export const requestMacAutomation = Effect.fn("desktop.permissions.requestMacAutomation")(
  function* (
    platform: NodeJS.Platform,
    targets: readonly MacAutomationTarget[],
    execute: MacAutomationExecutor = defaultExecutor,
  ): Effect.fn.Return<readonly MacAutomationResult[]> {
    if (platform !== "darwin") {
      return targets.map((target): MacAutomationResult => ({ target, status: "failed" }));
    }
    return yield* Effect.forEach(targets, (target) => requestOne(target, execute));
  },
);
