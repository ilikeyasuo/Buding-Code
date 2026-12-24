import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type {
  OpenBotClientComputerCommand,
  OpenBotClientComputerCommandResult,
  OpenBotClientComputerDisplay,
  OpenBotClientComputerFailureCode,
  OpenBotClientComputerPendingCommand,
} from "@t3tools/contracts/openbotClientComputer";
import type {
  OpenBotComputerUseAction,
  OpenBotComputerUseResult,
  OpenBotMacAutomationApp,
  OpenBotMacAutomationOperation,
  OpenBotMouseButton,
} from "@t3tools/contracts/openbotComputerUse";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { useOpenBotEnvironments } from "../../../state/botProjects";
import { clientHostEnvironmentAtom } from "../../../state/clientHostEnvironment";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { localEnvironmentIdAtom } from "../../../state/primaryEnvironment";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { readOpenBotDesktopBridge } from "../../../openbotDesktopBridge";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import {
  cancelAllClientComputerApprovals,
  detectClientPlatform,
  getClientComputerSettings,
  recordClientComputerCommand,
  requestClientComputerApproval,
  resolveCurrentClientComputerApproval,
  setClientComputerSettings,
  summarizeClientComputerCommand,
  updateClientComputerRuntime,
  useClientComputerRuntime,
  useClientComputerSettings,
  type PendingClientComputerApproval,
} from "./clientComputerStore";

const POLL_INTERVAL_MS = 1_750;
const HEARTBEAT_REREGISTER_MS = 30_000;
const ERROR_BACKOFF_INITIAL_MS = 3_000;
const ERROR_BACKOFF_MAX_MS = 30_000;
const APPROVAL_TIMEOUT_MS = 120_000;
const MAX_COMPLETED_CACHE = 200;
const PREVIEW_TEXT_LIMIT = 1_500;

const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("client-computer-false"));

const inFlightRequests = new Set<string>();
const completedRequests = new Set<string>();
const alwaysAllowedAgents = new Set<string>();
const pendingNativeApprovals = new Map<string, () => void>();

function agentApprovalScopeKey(
  environmentId: EnvironmentId,
  pending: Pick<OpenBotClientComputerPendingCommand, "agentId" | "agentName">,
): string {
  return `${environmentId}:${pending.agentId || pending.agentName}`;
}

function cancelNativeApproval(requestId: string): void {
  const cancel = pendingNativeApprovals.get(requestId);
  if (cancel) {
    pendingNativeApprovals.delete(requestId);
    cancel();
  }
  void readOpenBotDesktopBridge()
    ?.clientComputer?.cancelApproval?.(requestId)
    .catch(() => {});
}

function cancelAllNativeApprovals(): void {
  if (pendingNativeApprovals.size === 0) return;
  const entries = [...pendingNativeApprovals.entries()];
  pendingNativeApprovals.clear();
  for (const [requestId, cancel] of entries) {
    cancel();
    void readOpenBotDesktopBridge()
      ?.clientComputer?.cancelApproval?.(requestId)
      .catch(() => {});
  }
}

interface SupportedComputerToolSpec {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly description: string;
}

/* oxlint-disable t3code/no-untranslated-copy -- Agent-facing Computer Use tool catalog, results, and RPC errors stay English per docs/internals/14_i18n.md. */
const SUPPORTED_COMPUTER_TOOLS: readonly SupportedComputerToolSpec[] = [
  {
    name: "captureScreen",
    aliases: ["capture_screen", "screenshot", "get_window_state"],
    description: "Capture a screenshot of the local desktop.",
  },
  {
    name: "listWindows",
    aliases: ["list_windows", "windows"],
    description: "List visible desktop applications and the frontmost window.",
  },
  {
    name: "readStructuredTree",
    aliases: ["read_structured_tree", "structured_tree", "accessibility_tree"],
    description: "Read the structured accessibility tree for an application.",
  },
  {
    name: "mouseClick",
    aliases: ["mouse_click", "click"],
    description: "Click the mouse at coordinates (x, y) with optional button and clicks.",
  },
  {
    name: "mouseMove",
    aliases: ["mouse_move", "move"],
    description: "Move the mouse cursor to coordinates (x, y).",
  },
  {
    name: "mouseDrag",
    aliases: ["mouse_drag", "drag"],
    description: "Drag the mouse from (fromX, fromY) to (toX, toY).",
  },
  {
    name: "mouseScroll",
    aliases: ["mouse_scroll", "scroll"],
    description: "Scroll at coordinates (x, y) by (deltaX, deltaY).",
  },
  {
    name: "typeText",
    aliases: ["type_text", "type"],
    description: "Type text into the focused application.",
  },
  {
    name: "keyPress",
    aliases: ["key_press"],
    description: "Press a single key with optional modifier keys.",
  },
  {
    name: "hotkey",
    aliases: ["key_combo", "shortcut"],
    description: "Send a keyboard shortcut combination (key with modifiers).",
  },
  {
    name: "getIdleTime",
    aliases: ["get_idle_time", "idle_time"],
    description: "Return how many seconds the computer has been idle.",
  },
  {
    name: "setTargetApp",
    aliases: ["set_target_app", "activateApp", "activate_app"],
    description: "Lock or unlock the target application window for Computer Use.",
  },
  {
    name: "setKeepAwake",
    aliases: ["set_keep_awake"],
    description: "Enable or disable display keep-awake during automation.",
  },
  {
    name: "runMacAutomation",
    aliases: ["run_mac_automation", "mac_automation"],
    description: "Run macOS app automation for Calendar, Reminders, Notes, Contacts, or Mail.",
  },
];

type ExecutionOutcome =
  | {
      readonly ok: true;
      readonly result: OpenBotClientComputerCommandResult;
      readonly detail: string | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly errorCode: OpenBotClientComputerFailureCode;
    };

type RunComputerUseCommand = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: OpenBotComputerUseAction;
}) => Promise<
  | { readonly _tag: "Success"; readonly value: OpenBotComputerUseResult }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> }
>;

function formatCauseMessage(cause: Cause.Cause<unknown>, fallback: string): string {
  const squashed = Cause.squash(cause);
  if (squashed instanceof Error && squashed.message.trim().length > 0) {
    return squashed.message.trim();
  }
  if (
    typeof squashed === "object" &&
    squashed !== null &&
    "message" in squashed &&
    typeof squashed.message === "string" &&
    squashed.message.trim().length > 0
  ) {
    return squashed.message.trim();
  }
  return fallback;
}

function markCompleted(key: string): void {
  inFlightRequests.delete(key);
  completedRequests.add(key);
  if (completedRequests.size > MAX_COMPLETED_CACHE) {
    const oldest = completedRequests.values().next().value;
    if (oldest !== undefined) {
      completedRequests.delete(oldest);
    }
  }
}

function readNumber(
  record: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function readString(
  record: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return null;
}

function readMouseButton(value: unknown): OpenBotMouseButton | undefined {
  if (value === "left" || value === "right" || value === "middle") return value;
  return undefined;
}

function readMacAutomationApp(value: unknown): OpenBotMacAutomationApp | null {
  if (
    value === "calendar" ||
    value === "reminders" ||
    value === "notes" ||
    value === "contacts" ||
    value === "mail"
  ) {
    return value;
  }
  return null;
}

function readMacAutomationOperation(value: unknown): OpenBotMacAutomationOperation | null {
  if (value === "list" || value === "search" || value === "create") return value;
  return null;
}

function isWebTarget(target: string): boolean {
  if (!URL.canParse(target)) return false;
  const protocol = new URL(target).protocol;
  return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
}

async function collectLocalDisplays(): Promise<readonly OpenBotClientComputerDisplay[]> {
  const botPanels = typeof window !== "undefined" ? window.desktopBridge?.botPanels : undefined;
  if (botPanels) {
    const res = await settlePromise(() => botPanels.displays());
    if (res._tag === "Success" && res.value.displays.length > 0) {
      return res.value.displays.map((display) => ({
        id: String(display.id),
        width: Math.max(1, Math.round(display.bounds.width)),
        height: Math.max(1, Math.round(display.bounds.height)),
        primary: display.primary,
      }));
    }
  }
  if (typeof window !== "undefined" && window.screen) {
    return [
      {
        id: "primary",
        width: Math.max(1, Math.round(window.screen.width || 1280)),
        height: Math.max(1, Math.round(window.screen.height || 720)),
        scaleFactor: window.devicePixelRatio || 1,
        primary: true,
      },
    ];
  }
  return [];
}

function describeComputerTools(toolName: string | null): ExecutionOutcome {
  if (toolName === null || toolName.trim().length === 0) {
    const lines = SUPPORTED_COMPUTER_TOOLS.map((spec) => `${spec.name}: ${spec.description}`);
    return {
      ok: true,
      result: { text: lines.join("\n"), image: null },
      detail: `${SUPPORTED_COMPUTER_TOOLS.length} tools`,
    };
  }
  const normalized = toolName.trim().toLowerCase();
  const matched = SUPPORTED_COMPUTER_TOOLS.find(
    (spec) =>
      spec.name.toLowerCase() === normalized ||
      spec.aliases.some((alias) => alias.toLowerCase() === normalized),
  );
  if (!matched) {
    return {
      ok: false,
      errorCode: "not-found",
      error: `Unknown Computer Use tool "${toolName}".`,
    };
  }
  return {
    ok: true,
    result: {
      text: `${matched.name}: ${matched.description}`,
      image: null,
    },
    detail: matched.name,
  };
}

async function runLocalComputerUseAction(
  localEnvironmentId: EnvironmentId | null,
  canRunLocalComputerUse: boolean,
  runComputerUse: RunComputerUseCommand,
  action: OpenBotComputerUseAction,
): Promise<
  | { readonly ok: true; readonly value: OpenBotComputerUseResult }
  | {
      readonly ok: false;
      readonly error: string;
      readonly errorCode: OpenBotClientComputerFailureCode;
    }
> {
  if (localEnvironmentId === null || !canRunLocalComputerUse) {
    return {
      ok: false,
      errorCode: "not-shared",
      error: "Local Computer Use is not available on this device.",
    };
  }
  const res = await runComputerUse({
    environmentId: localEnvironmentId,
    input: action,
  });
  if (res._tag === "Failure") {
    return {
      ok: false,
      errorCode: "failed",
      error: formatCauseMessage(res.cause, "Local Computer Use action failed."),
    };
  }
  return { ok: true, value: res.value };
}

function readStringArray(
  record: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): readonly string[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      );
    }
  }
  return [];
}

function isKeyboardComputerTool(tool: string): boolean {
  const normalized = tool.trim().toLowerCase();
  return (
    normalized === "typetext" ||
    normalized === "type_text" ||
    normalized === "type" ||
    normalized === "keypress" ||
    normalized === "key_press" ||
    normalized === "hotkey" ||
    normalized === "key_combo" ||
    normalized === "shortcut"
  );
}

async function executeComputerUseTool(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  localEnvironmentId: EnvironmentId | null,
  canRunLocalComputerUse: boolean,
  runComputerUse: RunComputerUseCommand,
  nativeRunner?: DesktopBridge["clientComputer"],
): Promise<ExecutionOutcome> {
  const normalized = tool.trim().toLowerCase();

  if (normalized === "typetext" || normalized === "type_text" || normalized === "type") {
    const text = readString(args, "text", "value", "input");
    if (!text) {
      return {
        ok: false,
        errorCode: "failed",
        error: "typeText requires a non-empty text string.",
      };
    }
    if (!nativeRunner) {
      return {
        ok: false,
        errorCode: "not-shared",
        error: "Keyboard input requires the T3 Code desktop app.",
      };
    }
    const res = await settlePromise(() =>
      nativeRunner.execute({
        kind: "computer_use",
        tool: "type_text",
        arguments: { text },
      }),
    );
    if (res._tag === "Failure") {
      return {
        ok: false,
        errorCode: "failed",
        error: formatCauseMessage(res.cause, "typeText failed on the desktop bridge."),
      };
    }
    if (!res.value.ok) {
      return { ok: false, errorCode: res.value.code, error: res.value.message };
    }
    return {
      ok: true,
      result: {
        text: res.value.text || `Typed ${text.length} characters.`,
        image: res.value.image,
      },
      detail: `${text.length} chars`,
    };
  }

  if (
    normalized === "keypress" ||
    normalized === "key_press" ||
    normalized === "hotkey" ||
    normalized === "key_combo" ||
    normalized === "shortcut"
  ) {
    const key = readString(args, "key", "combo", "shortcut")?.trim() ?? "";
    const modifiers = readStringArray(args, "modifiers", "mods");
    const keysList = readStringArray(args, "keys");
    const effectiveKey = key || (keysList.length > 0 ? keysList.join("+") : "");
    if (!effectiveKey) {
      return {
        ok: false,
        errorCode: "failed",
        error: `${normalized === "hotkey" || normalized === "key_combo" || normalized === "shortcut" ? "hotkey" : "keyPress"} requires a non-empty key string.`,
      };
    }
    if (!nativeRunner) {
      return {
        ok: false,
        errorCode: "not-shared",
        error: "Keyboard input requires the T3 Code desktop app.",
      };
    }
    const res = await settlePromise(() =>
      nativeRunner.execute({
        kind: "computer_use",
        tool: "key_press",
        arguments: {
          key: effectiveKey,
          ...(modifiers.length > 0 ? { modifiers } : {}),
        },
      }),
    );
    if (res._tag === "Failure") {
      return {
        ok: false,
        errorCode: "failed",
        error: formatCauseMessage(res.cause, "keyPress failed on the desktop bridge."),
      };
    }
    if (!res.value.ok) {
      return { ok: false, errorCode: res.value.code, error: res.value.message };
    }
    return {
      ok: true,
      result: {
        text: res.value.text || `Sent keystroke "${effectiveKey}".`,
        image: res.value.image,
      },
      detail: modifiers.length > 0 ? `${modifiers.join("+")}+${effectiveKey}` : effectiveKey,
    };
  }

  if (
    normalized === "capturescreen" ||
    normalized === "capture_screen" ||
    normalized === "screenshot" ||
    normalized === "get_window_state"
  ) {
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "captureScreen" },
    );
    if (!res.ok) return res;
    if (res.value._tag !== "screenshot") {
      return { ok: false, errorCode: "failed", error: "Unexpected screenshot response." };
    }
    return {
      ok: true,
      result: {
        text: `Captured screenshot (${res.value.mimeType})`,
        image: res.value.dataBase64,
      },
      detail: res.value.mimeType,
    };
  }

  if (normalized === "listwindows" || normalized === "list_windows" || normalized === "windows") {
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "listWindows" },
    );
    if (!res.ok) return res;
    if (res.value._tag !== "windows") {
      return { ok: false, errorCode: "failed", error: "Unexpected window list response." };
    }
    return {
      ok: true,
      result: {
        text: JSON.stringify({ apps: res.value.apps, frontmost: res.value.frontmost }),
        image: null,
      },
      detail: `${res.value.apps.length} apps`,
    };
  }

  if (
    normalized === "readstructuredtree" ||
    normalized === "read_structured_tree" ||
    normalized === "structured_tree" ||
    normalized === "accessibility_tree"
  ) {
    const app = readString(args, "app") ?? undefined;
    const query = readString(args, "query") ?? undefined;
    const maxElements = readNumber(args, "maxElements", "max_elements") ?? undefined;
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      {
        _tag: "readStructuredTree",
        ...(app !== undefined ? { app } : {}),
        ...(query !== undefined ? { query } : {}),
        ...(maxElements !== undefined ? { maxElements } : {}),
      },
    );
    if (!res.ok) return res;
    if (res.value._tag !== "structuredTree") {
      return { ok: false, errorCode: "failed", error: "Unexpected structured tree response." };
    }
    return {
      ok: true,
      result: { text: res.value.text, image: null },
      detail: res.value.source,
    };
  }

  if (normalized === "mouseclick" || normalized === "mouse_click" || normalized === "click") {
    const x = readNumber(args, "x");
    const y = readNumber(args, "y");
    if (x === null || y === null) {
      return { ok: false, errorCode: "failed", error: "mouseClick requires numeric x and y." };
    }
    const button = readMouseButton(args.button);
    const clicks = readNumber(args, "clicks") ?? undefined;
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      {
        _tag: "mouseClick",
        x,
        y,
        ...(button !== undefined ? { button } : {}),
        ...(clicks !== undefined ? { clicks } : {}),
      },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      result: { text: `Clicked at (${x}, ${y}).`, image: null },
      detail: `(${x}, ${y})`,
    };
  }

  if (normalized === "mousemove" || normalized === "mouse_move" || normalized === "move") {
    const x = readNumber(args, "x");
    const y = readNumber(args, "y");
    if (x === null || y === null) {
      return { ok: false, errorCode: "failed", error: "mouseMove requires numeric x and y." };
    }
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "mouseMove", x, y },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      result: { text: `Moved mouse to (${x}, ${y}).`, image: null },
      detail: `(${x}, ${y})`,
    };
  }

  if (normalized === "mousedrag" || normalized === "mouse_drag" || normalized === "drag") {
    const fromX = readNumber(args, "fromX", "from_x", "startX", "start_x");
    const fromY = readNumber(args, "fromY", "from_y", "startY", "start_y");
    const toX = readNumber(args, "toX", "to_x", "endX", "end_x");
    const toY = readNumber(args, "toY", "to_y", "endY", "end_y");
    if (fromX === null || fromY === null || toX === null || toY === null) {
      return {
        ok: false,
        errorCode: "failed",
        error: "mouseDrag requires numeric fromX, fromY, toX, and toY.",
      };
    }
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "mouseDrag", fromX, fromY, toX, toY },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      result: { text: `Dragged from (${fromX}, ${fromY}) to (${toX}, ${toY}).`, image: null },
      detail: `(${fromX},${fromY}) → (${toX},${toY})`,
    };
  }

  if (normalized === "mousescroll" || normalized === "mouse_scroll" || normalized === "scroll") {
    const x = readNumber(args, "x") ?? 0;
    const y = readNumber(args, "y") ?? 0;
    const deltaX = readNumber(args, "deltaX", "delta_x") ?? 0;
    const deltaY = readNumber(args, "deltaY", "delta_y") ?? 0;
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "mouseScroll", x, y, deltaX, deltaY },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      result: { text: `Scrolled at (${x}, ${y}) by (${deltaX}, ${deltaY}).`, image: null },
      detail: `(${deltaX}, ${deltaY})`,
    };
  }

  if (
    normalized === "getidletime" ||
    normalized === "get_idle_time" ||
    normalized === "idle_time"
  ) {
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "getIdleTime" },
    );
    if (!res.ok) return res;
    if (res.value._tag !== "idle") {
      return { ok: false, errorCode: "failed", error: "Unexpected idle time response." };
    }
    return {
      ok: true,
      result: { text: JSON.stringify({ idleSeconds: res.value.idleSeconds }), image: null },
      detail: `${res.value.idleSeconds}s`,
    };
  }

  if (
    normalized === "settargetapp" ||
    normalized === "set_target_app" ||
    normalized === "activateapp" ||
    normalized === "activate_app"
  ) {
    const app = args.app === null ? null : readString(args, "app");
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "setTargetApp", app },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      result: { text: app ? `Target app set to ${app}.` : "Target app cleared.", image: null },
      detail: app ?? "unlocked",
    };
  }

  if (normalized === "setkeepawake" || normalized === "set_keep_awake") {
    const enabled = args.enabled === true;
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      { _tag: "setKeepAwake", enabled },
    );
    if (!res.ok) return res;
    return {
      ok: true,
      result: { text: `Keep awake ${enabled ? "enabled" : "disabled"}.`, image: null },
      detail: enabled ? "on" : "off",
    };
  }

  if (
    normalized === "runmacautomation" ||
    normalized === "run_mac_automation" ||
    normalized === "mac_automation"
  ) {
    const app = readMacAutomationApp(args.app);
    const operation = readMacAutomationOperation(args.operation);
    if (app === null || operation === null) {
      return {
        ok: false,
        errorCode: "failed",
        error: "runMacAutomation requires valid app and operation.",
      };
    }
    const query = readString(args, "query") ?? undefined;
    const title = readString(args, "title") ?? undefined;
    const body = readString(args, "body") ?? undefined;
    const dueDate = readString(args, "dueDate", "due_date") ?? undefined;
    const res = await runLocalComputerUseAction(
      localEnvironmentId,
      canRunLocalComputerUse,
      runComputerUse,
      {
        _tag: "runMacAutomation",
        app,
        operation,
        ...(query !== undefined ? { query } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(dueDate !== undefined ? { dueDate } : {}),
      },
    );
    if (!res.ok) return res;
    if (res.value._tag !== "macAutomation") {
      return { ok: false, errorCode: "failed", error: "Unexpected macOS automation response." };
    }
    return {
      ok: true,
      result: {
        text: res.value.output || JSON.stringify(res.value.items),
        image: null,
      },
      detail: `${app}:${operation}`,
    };
  }

  if (normalized === "control") {
    const kind = readString(args, "kind");
    if (kind === "activateApp") {
      const app = readString(args, "app");
      if (!app) {
        return {
          ok: false,
          errorCode: "failed",
          error: "control.activateApp requires an app name.",
        };
      }
      const res = await runLocalComputerUseAction(
        localEnvironmentId,
        canRunLocalComputerUse,
        runComputerUse,
        { _tag: "setTargetApp", app },
      );
      if (!res.ok) return res;
      return {
        ok: true,
        result: { text: `Activated target app ${app}.`, image: null },
        detail: app,
      };
    }
    return {
      ok: false,
      errorCode: "failed",
      error: `Desktop control action "${kind ?? "unknown"}" is not exposed over the web client bridge.`,
    };
  }

  return {
    ok: false,
    errorCode: "not-found",
    error: `Unsupported Computer Use tool "${tool}".`,
  };
}

export async function executeClientComputerCommand(
  command: OpenBotClientComputerCommand,
  localEnvironmentId: EnvironmentId | null,
  canRunLocalComputerUse: boolean,
  runComputerUse: RunComputerUseCommand,
  nativeRunner: DesktopBridge["clientComputer"] = typeof window !== "undefined"
    ? window.desktopBridge?.clientComputer
    : undefined,
): Promise<ExecutionOutcome> {
  if (command.kind === "rename") {
    const previous = getClientComputerSettings().deviceName;
    const trimmed = command.name.trim();
    if (!trimmed) {
      return { ok: false, errorCode: "failed", error: "Device name cannot be empty." };
    }
    setClientComputerSettings({ deviceName: trimmed });
    const updated = getClientComputerSettings().deviceName;
    return {
      ok: true,
      result: {
        text: `Renamed the computer "${previous}" to "${updated}".`,
        image: null,
      },
      detail: updated,
    };
  }

  if (
    nativeRunner &&
    (command.kind === "run" ||
      command.kind === "read_file" ||
      command.kind === "write_file" ||
      command.kind === "list_directory" ||
      command.kind === "open" ||
      command.kind === "screenshot")
  ) {
    const res = await settlePromise(() => nativeRunner.execute(command));
    if (res._tag === "Failure") {
      return {
        ok: false,
        errorCode: "failed",
        error: formatCauseMessage(res.cause, `Native desktop command "${command.kind}" failed.`),
      };
    }
    if (!res.value.ok) {
      return {
        ok: false,
        errorCode: res.value.code,
        error: res.value.message,
      };
    }
    return {
      ok: true,
      result: {
        text: res.value.text,
        image: res.value.image,
      },
      detail: command.kind,
    };
  }

  switch (command.kind) {
    case "screenshot": {
      return executeComputerUseTool(
        "captureScreen",
        {},
        localEnvironmentId,
        canRunLocalComputerUse,
        runComputerUse,
      );
    }
    case "open": {
      if (!isWebTarget(command.target)) {
        return {
          ok: false,
          errorCode: "failed",
          error: "Opening local file paths is not supported from the web client bridge.",
        };
      }
      if (typeof window !== "undefined" && window.desktopBridge?.openExternal) {
        const opened = await settlePromise(() =>
          window.desktopBridge!.openExternal(command.target),
        );
        if (opened._tag === "Failure" || !opened.value) {
          return {
            ok: false,
            errorCode: "failed",
            error: `Could not open ${command.target}.`,
          };
        }
        return {
          ok: true,
          result: { text: `Opened ${command.target}.`, image: null },
          detail: command.target,
        };
      }
      if (typeof window !== "undefined") {
        window.open(command.target, "_blank", "noopener,noreferrer");
        return {
          ok: true,
          result: { text: `Opened ${command.target}.`, image: null },
          detail: command.target,
        };
      }
      return { ok: false, errorCode: "failed", error: "No browser window is available." };
    }
    case "computer_tools": {
      if (!canRunLocalComputerUse && nativeRunner) {
        const res = await settlePromise(() => nativeRunner.execute(command));
        if (res._tag === "Success" && res.value.ok) {
          return {
            ok: true,
            result: { text: res.value.text, image: res.value.image },
            detail: command.tool ?? "native",
          };
        }
      }
      return describeComputerTools(command.tool);
    }
    case "computer_use": {
      if (isKeyboardComputerTool(command.tool)) {
        return executeComputerUseTool(
          command.tool,
          command.arguments,
          localEnvironmentId,
          canRunLocalComputerUse,
          runComputerUse,
          nativeRunner,
        );
      }
      if (canRunLocalComputerUse) {
        const hostOutcome = await executeComputerUseTool(
          command.tool,
          command.arguments,
          localEnvironmentId,
          canRunLocalComputerUse,
          runComputerUse,
          nativeRunner,
        );
        if (hostOutcome.ok || !nativeRunner) {
          return hostOutcome;
        }
      }
      if (nativeRunner) {
        const res = await settlePromise(() => nativeRunner.execute(command));
        if (res._tag === "Success") {
          if (res.value.ok) {
            return {
              ok: true,
              result: { text: res.value.text, image: res.value.image },
              detail: command.tool,
            };
          }
          return {
            ok: false,
            errorCode: res.value.code,
            error: res.value.message,
          };
        }
      }
      return executeComputerUseTool(
        command.tool,
        command.arguments,
        localEnvironmentId,
        canRunLocalComputerUse,
        runComputerUse,
        nativeRunner,
      );
    }
    case "run":
    case "read_file":
    case "write_file":
    case "list_directory": {
      return {
        ok: false,
        errorCode: "failed",
        error: `Command "${command.kind}" requires the T3 Code desktop app and is not supported in a plain web browser.`,
      };
    }
  }
}
/* oxlint-enable t3code/no-untranslated-copy */

function formatApprovalPayload(
  command: OpenBotClientComputerCommand,
  gt: ReturnType<typeof useGT>,
): string {
  let raw: string;
  switch (command.kind) {
    case "screenshot":
      raw = gt`Capture a screenshot of this display.`;
      break;
    case "rename":
      raw = gt`New computer name: ${{ name: command.name }}`;
      break;
    case "open":
      raw = gt`Target: ${{ target: command.target }}`;
      break;
    case "run":
      raw = `${command.cwd ? `cwd: ${command.cwd}\n` : ""}${command.command}`;
      break;
    case "read_file":
      raw = gt`Path: ${{ path: command.path }}`;
      break;
    case "write_file":
      raw = command.append
        ? gt`Path: ${{ path: command.path }} (append)\n\n${{ text: command.text }}`
        : gt`Path: ${{ path: command.path }}\n\n${{ text: command.text }}`;
      break;
    case "list_directory":
      raw = gt`Directory: ${{ path: command.path }}`;
      break;
    case "computer_tools":
      raw = command.tool
        ? gt`Inspect tool: ${{ tool: command.tool }}`
        : gt`List available Computer Use tools`;
      break;
    case "computer_use": {
      const argKeys = Object.keys(command.arguments);
      raw =
        argKeys.length > 0
          ? `${command.tool}\n${JSON.stringify(command.arguments, null, 2)}`
          : command.tool;
      break;
    }
  }
  if (raw.length <= PREVIEW_TEXT_LIMIT) return raw;
  return `${raw.slice(0, PREVIEW_TEXT_LIMIT)}\n…`;
}

function commandKindLabel(
  command: OpenBotClientComputerCommand,
  gt: ReturnType<typeof useGT>,
): string {
  switch (command.kind) {
    case "screenshot":
      return gt`Screenshot`;
    case "rename":
      return gt`Rename computer`;
    case "open":
      return gt`Open link`;
    case "run":
      return gt`Run command`;
    case "read_file":
      return gt`Read file`;
    case "write_file":
      return command.append ? gt`Append file` : gt`Write file`;
    case "list_directory":
      return gt`List directory`;
    case "computer_tools":
      return gt`Inspect tools`;
    case "computer_use":
      return gt`Computer Use`;
  }
}

function ClientComputerApprovalDialog({
  approval,
  pendingCount,
  environmentLabel,
}: {
  readonly approval: PendingClientComputerApproval | null;
  readonly pendingCount: number;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const pending = approval?.pending ?? null;

  return (
    <Dialog
      open={approval !== null}
      onOpenChange={(open) => {
        if (!open) {
          resolveCurrentClientComputerApproval("deny");
        }
      }}
    >
      <DialogPopup showCloseButton={false}>
        {pending ? (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <ShieldAlertIcon className="size-5 shrink-0 text-warning-foreground" />
                <DialogTitle>
                  <T>Approve computer action?</T>
                </DialogTitle>
              </div>
              <DialogDescription>
                <T>
                  <Var>{pending.agentName}</Var> on <Var>{environmentLabel}</Var> requested an
                  action on this computer.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge size="sm" variant="secondary">
                  {pending.agentColor ? (
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: pending.agentColor }}
                    />
                  ) : null}
                  <Var>{pending.agentName}</Var>
                </Badge>
                <Badge size="sm" variant="info">
                  <Var>{commandKindLabel(pending.command, gt)}</Var>
                </Badge>
                {pendingCount > 1 ? (
                  <Badge size="sm" variant="warning">
                    <T>
                      1 of <Var>{pendingCount}</Var> pending
                    </T>
                  </Badge>
                ) : null}
              </div>

              <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs text-foreground">
                {formatApprovalPayload(pending.command, gt)}
              </pre>

              <p className="text-xs text-muted-foreground">
                <T>
                  Choosing “Allow all” switches this device to Full access and automatically
                  approves future requests until you change it back in Settings.
                </T>
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="destructive-outline"
                onClick={() => {
                  resolveCurrentClientComputerApproval("deny");
                }}
              >
                <T>Deny</T>
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  resolveCurrentClientComputerApproval("allow-all");
                }}
              >
                <T>Allow all (switch to Full)</T>
              </Button>
              <DialogAction
                onClick={() => {
                  resolveCurrentClientComputerApproval("allow");
                }}
              >
                <T>Allow once</T>
              </DialogAction>
            </DialogFooter>
          </>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

export function ClientComputerBridge() {
  const gt = useGT();
  const settings = useClientComputerSettings();
  const runtime = useClientComputerRuntime();
  const openBotEnvironments = useOpenBotEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);

  const selectedTarget =
    (settings.targetEnvironmentId !== null
      ? openBotEnvironments.find((env) => env.environmentId === settings.targetEnvironmentId)
      : null) ??
    (primaryEnvironmentId !== null
      ? openBotEnvironments.find((env) => env.environmentId === primaryEnvironmentId)
      : null) ??
    openBotEnvironments[0] ??
    null;

  const targetEnvironmentId = selectedTarget?.environmentId ?? null;
  const targetIsClientHost = useAtomValue(
    targetEnvironmentId ? clientHostEnvironmentAtom(targetEnvironmentId) : FALSE_ATOM,
  );
  const localExecutionEnvironmentId =
    localEnvironmentId ?? (targetIsClientHost ? targetEnvironmentId : null);

  const canShareOnTarget = useAtomValue(
    targetEnvironmentId
      ? serverEnvironment.openbotClientComputerAction.permissionAtom(targetEnvironmentId)
      : FALSE_ATOM,
  );
  const canRunLocalComputerUse = useAtomValue(
    localExecutionEnvironmentId
      ? serverEnvironment.openbotComputerUseAction.permissionAtom(localExecutionEnvironmentId)
      : FALSE_ATOM,
  );

  const runClientComputerAction = useAtomCommand(serverEnvironment.openbotClientComputerAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const runComputerUseAction = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
    reportDefect: false,
  });

  const lastHeartbeatSentAtRef = useRef(0);
  const activeRegistrationRef = useRef<{
    readonly environmentId: EnvironmentId;
    readonly deviceId: string;
  } | null>(null);

  const registerPresence = useEffectEvent(
    async (
      envId: EnvironmentId,
      override?: {
        readonly deviceName: string;
        readonly accessMode: "ask" | "full";
        readonly computerUseEnabled: boolean;
      },
    ): Promise<{ readonly ok: boolean; readonly error: string | null }> => {
      const current = getClientComputerSettings();
      const deviceName = override?.deviceName ?? current.deviceName;
      const access = override?.accessMode ?? current.accessMode;
      const nativeBridge =
        typeof window !== "undefined" ? window.desktopBridge?.clientComputer : undefined;
      const machineInfoRes = nativeBridge
        ? await settlePromise(() => nativeBridge.machineInfo())
        : null;
      const nativeMachine =
        machineInfoRes && machineInfoRes._tag === "Success" ? machineInfoRes.value : null;
      const computerUseEnabled =
        override?.computerUseEnabled ?? (canRunLocalComputerUse || Boolean(nativeBridge));
      const platform = nativeMachine?.platform ?? detectClientPlatform();
      const displays =
        nativeMachine && nativeMachine.displays.length > 0
          ? nativeMachine.displays
          : await collectLocalDisplays();
      const capabilities = [
        "client-computer-v1",
        ...(nativeBridge ? ["client-computer-native-v1"] : []),
        ...(computerUseEnabled ? ["client-computer-use-v1"] : []),
      ];
      const res = await runClientComputerAction({
        environmentId: envId,
        input: {
          _tag: "registerPresence",
          clientId: current.deviceId,
          deviceName,
          platform,
          access,
          computerUseEnabled,
          capabilities,
          ...(nativeMachine?.home ? { home: nativeMachine.home } : {}),
          ...(nativeMachine?.shell ? { shell: nativeMachine.shell } : {}),
          ...(displays.length > 0 ? { displays } : {}),
        },
      });
      if (res._tag === "Success") {
        lastHeartbeatSentAtRef.current = Date.now();
        activeRegistrationRef.current = { environmentId: envId, deviceId: current.deviceId };
        updateClientComputerRuntime({
          connectionStatus: "connected",
          lastError: null,
          lastHeartbeatAt: new Date().toISOString(),
          registeredEnvironmentId: envId,
        });
        return { ok: true, error: null };
      }
      const message = formatCauseMessage(res.cause, gt`Could not register this computer.`);
      updateClientComputerRuntime({
        connectionStatus: "error",
        lastError: message,
      });
      return { ok: false, error: message };
    },
  );

  const unregisterPresence = useEffectEvent((envId: EnvironmentId, deviceId: string) => {
    if (
      activeRegistrationRef.current?.environmentId === envId &&
      activeRegistrationRef.current?.deviceId === deviceId
    ) {
      activeRegistrationRef.current = null;
    }
    void runClientComputerAction({
      environmentId: envId,
      input: {
        _tag: "unregisterPresence",
        clientId: deviceId,
      },
    });
  });

  const processIncomingCommand = useEffectEvent(
    async (envId: EnvironmentId, pending: OpenBotClientComputerPendingCommand) => {
      const dedupeKey = `${envId}:${pending.requestId}`;
      const summary = summarizeClientComputerCommand(pending.command);
      const currentSettings = getClientComputerSettings();

      const agentApprovalKey = agentApprovalScopeKey(envId, pending);
      const needsApproval =
        pending.command.kind !== "computer_tools" &&
        currentSettings.accessMode === "ask" &&
        !alwaysAllowedAgents.has(agentApprovalKey);

      if (needsApproval) {
        const nativeClientComputer = readOpenBotDesktopBridge()?.clientComputer;
        const nativeApprove = nativeClientComputer?.approve;
        let decision: "allow" | "allow-all" | "deny" | "timeout" | "cancelled";
        if (nativeApprove) {
          const serverDisplayName =
            openBotEnvironments.find((env) => env.environmentId === envId)?.label ??
            selectedTarget?.label ??
            gt`Connected environment`;
          let timeoutId: number | undefined;
          let resolveCancelled: (() => void) | undefined;
          const cancelPromise = new Promise<"cancelled">((resolve) => {
            resolveCancelled = () => resolve("cancelled");
          });
          if (resolveCancelled) {
            pendingNativeApprovals.set(pending.requestId, resolveCancelled);
          }
          const nativeResult = await Promise.race([
            nativeApprove({
              requestId: pending.requestId,
              agentName: pending.agentName,
              serverName: envId,
              serverDisplayName,
              timeoutMs: APPROVAL_TIMEOUT_MS,
              command: pending.command,
            }).catch(() => "deny" as const),
            new Promise<"timeout">((resolve) => {
              timeoutId = window.setTimeout(() => resolve("timeout"), APPROVAL_TIMEOUT_MS);
            }),
            cancelPromise,
          ]);
          pendingNativeApprovals.delete(pending.requestId);
          if (timeoutId !== undefined) window.clearTimeout(timeoutId);
          if (nativeResult === "timeout") {
            void nativeClientComputer.cancelApproval?.(pending.requestId).catch(() => {});
          }
          if (nativeResult === "always") {
            alwaysAllowedAgents.add(agentApprovalKey);
            decision = "allow";
          } else {
            decision = nativeResult;
          }
        } else {
          void window.desktopBridge?.revealWindow?.().catch(() => {});
          decision = await requestClientComputerApproval({
            environmentId: envId,
            pending,
            timeoutMs: APPROVAL_TIMEOUT_MS,
          });
        }
        if (decision === "deny") {
          await runClientComputerAction({
            environmentId: envId,
            input: {
              _tag: "submitCommandResult",
              requestId: pending.requestId,
              clientId: currentSettings.deviceId,
              // oxlint-disable-next-line t3code/no-untranslated-copy -- Agent-facing RPC refusal stays English per docs/internals/14_i18n.md.
              error: "The user denied the client computer action.",
              errorCode: "denied",
            },
          });
          recordClientComputerCommand({
            id: pending.requestId,
            timestamp: new Date().toISOString(),
            agentName: pending.agentName,
            commandKind: pending.command.kind,
            summary,
            outcome: "denied",
            detail: gt`Denied by user`,
          });
          markCompleted(dedupeKey);
          return;
        }
        if (decision === "timeout") {
          await runClientComputerAction({
            environmentId: envId,
            input: {
              _tag: "submitCommandResult",
              requestId: pending.requestId,
              clientId: currentSettings.deviceId,
              // oxlint-disable-next-line t3code/no-untranslated-copy -- Agent-facing RPC error stays English per docs/internals/14_i18n.md.
              error: "Approval timed out on the client computer.",
              errorCode: "timeout",
            },
          });
          recordClientComputerCommand({
            id: pending.requestId,
            timestamp: new Date().toISOString(),
            agentName: pending.agentName,
            commandKind: pending.command.kind,
            summary,
            outcome: "error",
            detail: gt`Approval timed out`,
          });
          markCompleted(dedupeKey);
          return;
        }
        if (decision === "cancelled") {
          await runClientComputerAction({
            environmentId: envId,
            input: {
              _tag: "submitCommandResult",
              requestId: pending.requestId,
              clientId: currentSettings.deviceId,
              // oxlint-disable-next-line t3code/no-untranslated-copy -- Agent-facing RPC error stays English per docs/internals/14_i18n.md.
              error: "Client computer sharing was disabled before approval.",
              errorCode: "not-shared",
            },
          });
          recordClientComputerCommand({
            id: pending.requestId,
            timestamp: new Date().toISOString(),
            agentName: pending.agentName,
            commandKind: pending.command.kind,
            summary,
            outcome: "denied",
            detail: gt`Cancelled`,
          });
          markCompleted(dedupeKey);
          return;
        }
      }

      const outcome = await executeClientComputerCommand(
        pending.command,
        localExecutionEnvironmentId,
        canRunLocalComputerUse,
        runComputerUseAction,
      );

      if (outcome.ok) {
        await runClientComputerAction({
          environmentId: envId,
          input: {
            _tag: "submitCommandResult",
            requestId: pending.requestId,
            clientId: currentSettings.deviceId,
            result: outcome.result,
          },
        });
        recordClientComputerCommand({
          id: pending.requestId,
          timestamp: new Date().toISOString(),
          agentName: pending.agentName,
          commandKind: pending.command.kind,
          summary,
          outcome: "allowed",
          detail: outcome.detail,
        });
      } else {
        await runClientComputerAction({
          environmentId: envId,
          input: {
            _tag: "submitCommandResult",
            requestId: pending.requestId,
            clientId: currentSettings.deviceId,
            error: outcome.error,
            errorCode: outcome.errorCode,
          },
        });
        recordClientComputerCommand({
          id: pending.requestId,
          timestamp: new Date().toISOString(),
          agentName: pending.agentName,
          commandKind: pending.command.kind,
          summary,
          outcome: "error",
          detail: outcome.error,
        });
      }

      markCompleted(dedupeKey);
    },
  );

  const pollOnce = useEffectEvent(
    async (envId: EnvironmentId): Promise<{ readonly ok: boolean }> => {
      const current = getClientComputerSettings();
      const now = Date.now();
      if (now - lastHeartbeatSentAtRef.current >= HEARTBEAT_REREGISTER_MS) {
        const heart = await registerPresence(envId);
        if (!heart.ok) return { ok: false };
      }

      const res = await runClientComputerAction({
        environmentId: envId,
        input: {
          _tag: "pollPendingCommands",
          clientId: current.deviceId,
        },
      });

      if (res._tag === "Failure") {
        const message = formatCauseMessage(res.cause, gt`Lost connection while polling commands.`);
        updateClientComputerRuntime({
          connectionStatus: "error",
          lastError: message,
        });
        return { ok: false };
      }

      if (res.value._tag === "pendingCommands") {
        const stillRegistered = res.value.snapshot.devices.some(
          (device) => device.id === current.deviceId,
        );
        if (!stillRegistered) {
          const recovered = await registerPresence(envId);
          if (!recovered.ok) return { ok: false };
        } else {
          updateClientComputerRuntime({
            connectionStatus: "connected",
            lastError: null,
            lastHeartbeatAt: new Date().toISOString(),
            registeredEnvironmentId: envId,
          });
        }

        for (const cancelledId of res.value.cancelledRequestIds ?? []) {
          if (pendingNativeApprovals.has(cancelledId)) {
            cancelNativeApproval(cancelledId);
          }
        }

        for (const pending of res.value.commands) {
          const key = `${envId}:${pending.requestId}`;
          if (inFlightRequests.has(key) || completedRequests.has(key)) continue;
          inFlightRequests.add(key);
          void processIncomingCommand(envId, pending);
        }
      }

      return { ok: true };
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Manage client computer presence registration, polling timer, and unload cleanup with the remote environment.
  useEffect(() => {
    if (!settings.enabled) {
      alwaysAllowedAgents.clear();
      cancelAllNativeApprovals();
      cancelAllClientComputerApprovals();
      const previous = activeRegistrationRef.current;
      if (previous) {
        unregisterPresence(previous.environmentId, previous.deviceId);
      }
      updateClientComputerRuntime({
        connectionStatus: "idle",
        lastError: null,
        registeredEnvironmentId: null,
      });
      return;
    }

    if (
      typeof window === "undefined" ||
      (!window.desktopBridge?.clientComputer && !canRunLocalComputerUse)
    ) {
      updateClientComputerRuntime({
        connectionStatus: "error",
        lastError: gt`Desktop app required for local control.`,
        registeredEnvironmentId: null,
      });
      return;
    }

    if (!targetEnvironmentId) {
      updateClientComputerRuntime({
        connectionStatus: "error",
        lastError: gt`No connected environment is available to share this computer with.`,
        registeredEnvironmentId: null,
      });
      return;
    }

    if (!canShareOnTarget) {
      updateClientComputerRuntime({
        connectionStatus: "error",
        lastError: gt`This connection does not have permission to share a client computer.`,
        registeredEnvironmentId: null,
      });
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = ERROR_BACKOFF_INITIAL_MS;
    const activeDeviceId = settings.deviceId;

    updateClientComputerRuntime({
      connectionStatus: "connecting",
      lastError: null,
      registeredEnvironmentId: targetEnvironmentId,
    });

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timer = setTimeout(() => {
        void tick();
      }, delayMs);
    };

    const tick = async () => {
      if (cancelled) return;
      const result = await pollOnce(targetEnvironmentId);
      if (cancelled) return;
      if (result.ok) {
        backoffMs = ERROR_BACKOFF_INITIAL_MS;
        scheduleNext(POLL_INTERVAL_MS);
      } else {
        const delay = backoffMs;
        backoffMs = Math.min(ERROR_BACKOFF_MAX_MS, backoffMs * 2);
        scheduleNext(delay);
      }
    };

    const start = async () => {
      const initial = await registerPresence(targetEnvironmentId);
      if (cancelled) return;
      if (initial.ok) {
        backoffMs = ERROR_BACKOFF_INITIAL_MS;
        scheduleNext(POLL_INTERVAL_MS);
      } else {
        const delay = backoffMs;
        backoffMs = Math.min(ERROR_BACKOFF_MAX_MS, backoffMs * 2);
        scheduleNext(delay);
      }
    };

    const handleBeforeUnload = () => {
      unregisterPresence(targetEnvironmentId, activeDeviceId);
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    void start();

    return () => {
      cancelled = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      window.removeEventListener("beforeunload", handleBeforeUnload);
      cancelAllNativeApprovals();
      cancelAllClientComputerApprovals();
      unregisterPresence(targetEnvironmentId, activeDeviceId);
    };
  }, [
    settings.enabled,
    settings.deviceId,
    targetEnvironmentId,
    canShareOnTarget,
    canRunLocalComputerUse,
    gt,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Push updated device metadata (name, access mode, Computer Use capability) to the registered server session.
  useEffect(() => {
    if (!settings.enabled || !targetEnvironmentId || !canShareOnTarget) return;
    if (activeRegistrationRef.current?.environmentId !== targetEnvironmentId) return;
    const computerUseEnabled =
      canRunLocalComputerUse ||
      (typeof window !== "undefined" && Boolean(window.desktopBridge?.clientComputer));
    void registerPresence(targetEnvironmentId, {
      deviceName: settings.deviceName,
      accessMode: settings.accessMode,
      computerUseEnabled,
    });
  }, [
    settings.enabled,
    settings.deviceName,
    settings.accessMode,
    targetEnvironmentId,
    canShareOnTarget,
    canRunLocalComputerUse,
  ]);

  const approvalEnvironmentLabel =
    openBotEnvironments.find((env) => env.environmentId === runtime.pendingApproval?.environmentId)
      ?.label ??
    selectedTarget?.label ??
    gt`Connected environment`;

  return (
    <ClientComputerApprovalDialog
      approval={runtime.pendingApproval}
      pendingCount={runtime.pendingApprovalCount}
      environmentLabel={approvalEnvironmentLabel}
    />
  );
}
