import * as NodeVM from "node:vm";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";

import {
  CLICK_PRESS_ATTEMPTS,
  PressGuardCommandError,
  browserClickMovedMessage,
  cdpSessionSendCommand,
  guardedPress,
  type PressGuardSendCommand,
} from "./browserPressGuard.ts";

describe("browserPressGuard", () => {
  it.effect("runs press directly when executionContextId is undefined", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const send: PressGuardSendCommand<never> = (method) => {
        calls.push(method);
        return Effect.succeed({});
      };
      let pressed = false;
      const missed = yield* guardedPress(
        send,
        42,
        undefined,
        undefined,
        Effect.sync(() => {
          pressed = true;
        }),
      );
      expect(pressed).toBe(true);
      expect(missed).toBeUndefined();
      expect(calls).toEqual([]);
    }),
  );

  it.effect("installs guard, runs press, returns missed tag, and always releases objects", () =>
    Effect.gen(function* () {
      const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
      const send: PressGuardSendCommand<never> = (method, params) => {
        calls.push({ method, params });
        if (method === "DOM.resolveNode") {
          return Effect.succeed({ object: { objectId: "node-1" } });
        }
        if (method === "Runtime.callFunctionOn" && params?.objectId === "node-1") {
          return Effect.succeed({ result: { objectId: "guard-1" } });
        }
        if (method === "Runtime.callFunctionOn" && params?.objectId === "guard-1") {
          return Effect.succeed({ result: { value: "div" } });
        }
        return Effect.succeed({});
      };

      const missed = yield* guardedPress(send, 10, 2, "sess-1", Effect.void);
      expect(missed).toBe("div");
      expect(calls.map((call) => call.method)).toEqual([
        "DOM.resolveNode",
        "Runtime.callFunctionOn",
        "Runtime.releaseObject",
        "Runtime.callFunctionOn",
        "Runtime.releaseObject",
      ]);
      expect(calls[2]?.params).toEqual({ objectId: "node-1" });
      expect(calls[4]?.params).toEqual({ objectId: "guard-1" });
    }),
  );

  it.effect("stops and releases guard even when press fails", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const send: PressGuardSendCommand<never> = (method, params) => {
        calls.push(`${method}:${String(params?.objectId ?? "")}`);
        if (method === "DOM.resolveNode") {
          return Effect.succeed({ object: { objectId: "node-2" } });
        }
        if (method === "Runtime.callFunctionOn" && params?.objectId === "node-2") {
          return Effect.succeed({ result: { objectId: "guard-2" } });
        }
        return Effect.succeed({ result: { value: null } });
      };

      const exit = yield* Effect.exit(
        guardedPress(send, 11, 3, undefined, Effect.fail("press-failed" as const)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(calls).toEqual([
        "DOM.resolveNode:",
        "Runtime.callFunctionOn:node-2",
        "Runtime.releaseObject:node-2",
        "Runtime.callFunctionOn:guard-2",
        "Runtime.releaseObject:guard-2",
      ]);
    }),
  );

  it.effect(
    "executes the installed guard script to block missed trusted clicks and allow target/label hits",
    () =>
      Effect.gen(function* () {
        let capturedFunctionDeclaration = "";
        const send = cdpSessionSendCommand({
          send: vi.fn(async (method: string, params?: Record<string, unknown>) => {
            if (method === "DOM.resolveNode") return { object: { objectId: "node-3" } };
            if (method === "Runtime.callFunctionOn" && params?.objectId === "node-3") {
              capturedFunctionDeclaration = String(params.functionDeclaration ?? "");
              return { result: { objectId: "guard-3" } };
            }
            if (method === "Runtime.callFunctionOn" && params?.objectId === "guard-3") {
              return { result: { value: null } };
            }
            return {};
          }) as never,
        });

        const result = yield* guardedPress(send, 99, 5, undefined, Effect.void);
        expect(result).toBeUndefined();
        expect(capturedFunctionDeclaration).toContain("composedPath");

        // Execute the captured guard function against a minimal DOM harness.
        const listeners = new Map<string, Array<(event: unknown) => void>>();
        const view = {
          addEventListener(type: string, fn: (event: unknown) => void) {
            const list = listeners.get(type) ?? [];
            list.push(fn);
            listeners.set(type, list);
          },
          removeEventListener(type: string, fn: (event: unknown) => void) {
            const list = listeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx >= 0) list.splice(idx, 1);
          },
        };
        const target = {
          isConnected: true,
          localName: "button",
          ownerDocument: { defaultView: view },
          getRootNode: () => ({ nodeType: 9 }),
        };
        const install = NodeVM.runInNewContext(`(${capturedFunctionDeclaration})`, {
          Node: { DOCUMENT_FRAGMENT_NODE: 11 },
        }) as () => { stop: () => string | null };

        // 1. Missed trusted click on an intercepting overlay div is prevented and reported.
        const guardMiss = install.call(target);
        let prevented = false;
        let stopped = false;
        const overlay = { localName: "div" };
        for (const fn of listeners.get("pointerdown") ?? []) {
          fn({
            isTrusted: true,
            composedPath: () => [overlay],
            preventDefault: () => {
              prevented = true;
            },
            stopImmediatePropagation: () => {
              stopped = true;
            },
          });
        }
        expect(prevented).toBe(true);
        expect(stopped).toBe(true);
        expect(guardMiss.stop()).toBe("div");
        expect(listeners.get("pointerdown")).toEqual([]);

        // 2. Trusted click hitting a label controlling the target passes through untouched.
        const guardLabel = install.call(target);
        let labelPrevented = false;
        for (const fn of listeners.get("pointerdown") ?? []) {
          fn({
            isTrusted: true,
            composedPath: () => [{ localName: "label", control: target }],
            preventDefault: () => {
              labelPrevented = true;
            },
            stopImmediatePropagation: () => {},
          });
        }
        expect(labelPrevented).toBe(false);
        expect(guardLabel.stop()).toBeNull();
      }),
  );

  it.effect("wraps CDP errors with PressGuardCommandError and formats moved message", () =>
    Effect.gen(function* () {
      const send = cdpSessionSendCommand({
        send: vi.fn(async () => {
          throw new Error("socket closed");
        }) as never,
      });
      const exit = yield* Effect.exit(send("DOM.resolveNode", { backendNodeId: 1 }));
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const failure = exit.cause.reasons[0];
        expect(failure?._tag).toBe("Fail");
        if (failure?._tag === "Fail") {
          expect(failure.error).toBeInstanceOf(PressGuardCommandError);
        }
      }
      expect(CLICK_PRESS_ATTEMPTS).toBe(3);
      expect(browserClickMovedMessage("div")).toContain("and the press went to div.");
    }),
  );
});
