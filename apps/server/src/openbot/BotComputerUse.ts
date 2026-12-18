// oxlint-disable effecttsgo/node-builtin-import -- Host desktop capture, CUA driver daemon sockets, and macOS JXA/CoreGraphics automation require node:child_process, node:net, and node:os.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import {
  OpenBotChannelError,
  type OpenBotComputerUseAction,
  type OpenBotComputerUseResult,
  type OpenBotComputerUseSnapshot,
  type OpenBotMacAutomationApp,
  OpenBotMacAutomationItem,
  type OpenBotMacAutomationOperation,
  type OpenBotMacAutomationPermissionResult,
  type OpenBotMacAutomationPermissionTarget,
  type OpenBotMacAutomationRule,
  type OpenBotMouseButton,
} from "@t3tools/contracts";
import {
  caffeinateDisplayHold,
  ComputerUseDisplayAwake,
  createComputerIdle,
  CuaDriverDaemonClient,
  CuaDriverRuntime,
  isSupportedCuaDriverTarget,
  parseAnswerLine,
  resolveCuaDriver,
  resolveCuaDriverEndpoint,
  rewriteCallAnswer,
} from "@t3tools/openbot-vendor/cua";
import {
  MAC_AUTOMATION_TARGETS,
  type MacAutomationTarget,
  requestMacAutomation,
} from "@t3tools/openbot-vendor/mac-automation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { AppendAuditInput } from "./BotAdminPolicies.ts";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const MacAutomationPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(OpenBotMacAutomationItem),
    output: Schema.String,
  }),
);
const decodeMacAutomationPayload = Schema.decodeUnknownSync(MacAutomationPayloadSchema);

const WindowBoundsSchema = Schema.fromJsonString(
  Schema.Struct({
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  }),
);
const decodeWindowBounds = Schema.decodeUnknownSync(WindowBoundsSchema);

const MAC_AUTOMATION_APPS: readonly OpenBotMacAutomationApp[] = [
  "calendar",
  "reminders",
  "notes",
  "contacts",
  "mail",
];

interface StoredComputerUseSettings {
  readonly enabled: boolean;
  readonly allowScreenCapture: boolean;
  readonly allowInputControl: boolean;
  readonly targetApp: string | null;
}

interface StoredMacAutomationFile {
  readonly rules?: ReadonlyArray<{
    readonly app?: unknown;
    readonly allowed?: unknown;
    readonly updatedAt?: unknown;
  }>;
}

export type DesktopControlCommand =
  | { readonly kind: "activateApp"; readonly app: string }
  | { readonly kind: "typeText"; readonly text: string }
  | { readonly kind: "keystroke"; readonly key: string; readonly modifiers?: readonly string[] };

export interface MouseClickInput {
  readonly x: number;
  readonly y: number;
  readonly button?: OpenBotMouseButton;
  readonly clicks?: number;
}

export interface MouseMoveInput {
  readonly x: number;
  readonly y: number;
}

export interface MouseDragInput {
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

export interface MouseScrollInput {
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

export interface RunMacAutomationInput {
  readonly app: OpenBotMacAutomationApp;
  readonly operation: OpenBotMacAutomationOperation;
  readonly query?: string;
  readonly title?: string;
  readonly body?: string;
  readonly dueDate?: string;
}

export interface MacAutomationResult {
  readonly app: OpenBotMacAutomationApp;
  readonly operation: OpenBotMacAutomationOperation;
  readonly items: readonly OpenBotMacAutomationItem[];
  readonly output: string;
}

export interface ReadStructuredTreeInput {
  readonly app?: string;
  readonly query?: string;
  readonly maxElements?: number;
}

export interface BotComputerUseOptions {
  readonly platform?: NodeJS.Platform;
  readonly cuaDriverPath?: string | null;
  readonly requestMacAutomation?: (
    platform: NodeJS.Platform,
    targets: readonly MacAutomationTarget[],
  ) => Effect.Effect<readonly OpenBotMacAutomationPermissionResult[]>;
  readonly canAgentUseComputer?: (agentId: string) => boolean;
  readonly onAudit?: (entry: AppendAuditInput) => Effect.Effect<void>;
}

const CUA_CALL_TIMEOUT_MS = 10_000;
const CUA_CALL_MAX_BYTES = 4 * 1024 * 1024;
const CUA_SESSION_ID = "t3-computer-use";

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const extractCuaResultText = (result: unknown): string => {
  if (!isPlainRecord(result)) return "";
  const content = result.content;
  if (!Array.isArray(content)) return "";
  const lines: string[] = [];
  for (const item of content) {
    if (isPlainRecord(item) && item.type === "text" && typeof item.text === "string") {
      lines.push(item.text);
    }
  }
  return lines.join("\n").trim();
};

const extractCuaWindows = (
  payload: unknown,
): { readonly apps: string[]; readonly frontmost: string | null } => {
  if (!isPlainRecord(payload) || !Array.isArray(payload.windows)) {
    return { apps: [], frontmost: null };
  }
  const seen = new Set<string>();
  const apps: string[] = [];
  let frontmost: string | null = null;
  let bestZ = -Infinity;
  for (const entry of payload.windows) {
    if (!isPlainRecord(entry)) continue;
    const name = typeof entry.app_name === "string" ? entry.app_name.trim() : "";
    if (!name || name === "cua-driver") continue;
    if (!seen.has(name)) {
      seen.add(name);
      apps.push(name);
    }
    const zIndex = typeof entry.z_index === "number" ? entry.z_index : 0;
    const onScreen = entry.is_on_screen !== false;
    if (onScreen && zIndex >= bestZ) {
      bestZ = zIndex;
      frontmost = name;
    }
  }
  return { apps, frontmost };
};

const cuaDaemonCall = (
  socketPath: string,
  name: string,
  args: Record<string, unknown>,
): Effect.Effect<{ readonly result: unknown; readonly text: string }, OpenBotChannelError> =>
  Effect.callback<{ readonly result: unknown; readonly text: string }, OpenBotChannelError>(
    (resume) => {
      const socket = NodeNet.connect(socketPath);
      let buffer = "";
      let settled = false;
      const finish = (
        outcome: Effect.Effect<
          { readonly result: unknown; readonly text: string },
          OpenBotChannelError
        >,
      ) => {
        if (settled) return;
        settled = true;
        socket.removeAllListeners();
        socket.destroy();
        resume(outcome);
      };
      socket.setEncoding("utf8");
      socket.once("connect", () => {
        const line = `${JSON.stringify({
          method: "call",
          name,
          args,
          session_id: CUA_SESSION_ID,
          client_kind: "cli",
        })}\n`;
        socket.write(line);
      });
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf("\n");
        if (newline >= 0) {
          const rawLine = buffer.slice(0, newline);
          const parsed = parseAnswerLine(rawLine);
          if (!parsed) {
            finish(Effect.fail(refused("CUA driver returned invalid JSON.")));
            return;
          }
          const rewritten = rewriteCallAnswer(parsed);
          const normalized = rewritten ? (parseAnswerLine(rewritten) ?? parsed) : parsed;
          if (normalized.ok !== true) {
            const errorText =
              typeof normalized.error === "string"
                ? normalized.error
                : `CUA driver call ${name} failed.`;
            finish(Effect.fail(refused(errorText)));
            return;
          }
          const result = normalized.result;
          const text = extractCuaResultText(result);
          if (isPlainRecord(result) && result.isError === true) {
            const structured = isPlainRecord(result.structuredContent)
              ? result.structuredContent
              : null;
            const message =
              (structured && typeof structured.message === "string" ? structured.message : "") ||
              text ||
              `CUA driver call ${name} was refused.`;
            finish(Effect.fail(refused(message)));
            return;
          }
          finish(Effect.succeed({ result, text }));
          return;
        }
        if (buffer.length > CUA_CALL_MAX_BYTES) {
          finish(Effect.fail(refused("CUA driver response exceeded maximum size.")));
        }
      });
      socket.once("error", (error) => {
        finish(Effect.fail(refused(error.message || "CUA driver connection error.")));
      });
      socket.once("close", () => {
        finish(Effect.fail(refused("CUA driver closed the connection before answering.")));
      });
      return Effect.sync(() => {
        settled = true;
        socket.removeAllListeners();
        socket.destroy();
      });
    },
  ).pipe(
    Effect.timeoutOrElse({
      duration: CUA_CALL_TIMEOUT_MS,
      orElse: () => Effect.fail(refused(`CUA driver call ${name} timed out.`)),
    }),
  );

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const execFileAsync = (
  file: string,
  args: readonly string[],
  timeoutMs = 15_000,
): Effect.Effect<string, OpenBotChannelError> =>
  Effect.callback<string, OpenBotChannelError>((resume) => {
    const child = NodeChildProcess.execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          resume(
            Effect.fail(refused(stderr?.trim() || error.message || `Command ${file} failed.`)),
          );
          return;
        }
        resume(Effect.succeed(stdout ?? ""));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const JXA_MODIFIER_MAP: Readonly<Record<string, string>> = {
  command: "command down",
  cmd: "command down",
  shift: "shift down",
  option: "option down",
  alt: "option down",
  control: "control down",
  ctrl: "control down",
};

const JXA_TYPE_TEXT_SCRIPT = `
function run(argv) {
  const text = String(argv[0] || "");
  if (!text) return "ok";
  const se = Application("System Events");
  se.keystroke(text);
  return "ok";
}
`;

const JXA_KEY_PRESS_SCRIPT = `
function run(argv) {
  const key = String(argv[0] || "");
  if (!key) throw new Error("Key is required.");
  const mods = argv.slice(1).filter(Boolean);
  const se = Application("System Events");
  const keyCodes = {
    return: 36,
    enter: 36,
    tab: 48,
    space: 49,
    backspace: 51,
    delete: 51,
    forwarddelete: 117,
    escape: 53,
    esc: 53,
    left: 123,
    arrowleft: 123,
    right: 124,
    arrowright: 124,
    down: 125,
    arrowdown: 125,
    up: 126,
    arrowup: 126,
    home: 115,
    end: 119,
    pageup: 116,
    pagedown: 121,
    f1: 122,
    f2: 120,
    f3: 99,
    f4: 118,
    f5: 96,
    f6: 97,
    f7: 98,
    f8: 100,
    f9: 101,
    f10: 109,
    f11: 103,
    f12: 111
  };
  const mappedCode = keyCodes[key.toLowerCase()];
  if (mappedCode !== undefined) {
    if (mods.length > 0) {
      se.keyCode(mappedCode, { using: mods });
    } else {
      se.keyCode(mappedCode);
    }
  } else if (mods.length > 0) {
    se.keystroke(key, { using: mods });
  } else {
    se.keystroke(key);
  }
  return "ok";
}
`;

const JXA_MOUSE_CLICK_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const button = String(argv[2] || "left");
  const clicks = Math.max(1, Math.min(3, Math.floor(Number(argv[3] || "1"))));
  const pt = $.CGPointMake(x, y);
  let downType = $.kCGEventLeftMouseDown;
  let upType = $.kCGEventLeftMouseUp;
  let btn = $.kCGMouseButtonLeft;
  if (button === "right") {
    downType = $.kCGEventRightMouseDown;
    upType = $.kCGEventRightMouseUp;
    btn = $.kCGMouseButtonRight;
  } else if (button === "middle") {
    downType = $.kCGEventOtherMouseDown;
    upType = $.kCGEventOtherMouseUp;
    btn = $.kCGMouseButtonCenter;
  }
  const move = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, btn);
  $.CGEventPost($.kCGHIDEventTap, move);
  for (let i = 1; i <= clicks; i++) {
    const down = $.CGEventCreateMouseEvent(null, downType, pt, btn);
    $.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, i);
    const up = $.CGEventCreateMouseEvent(null, upType, pt, btn);
    $.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, down);
    delay(0.03);
    $.CGEventPost($.kCGHIDEventTap, up);
    if (i < clicks) delay(0.04);
  }
  return "ok";
}
`;

const JXA_MOUSE_MOVE_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const pt = $.CGPointMake(x, y);
  const ev = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, ev);
  return "ok";
}
`;

const JXA_MOUSE_DRAG_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const fromX = Number(argv[0]);
  const fromY = Number(argv[1]);
  const toX = Number(argv[2]);
  const toY = Number(argv[3]);
  const start = $.CGPointMake(fromX, fromY);
  const end = $.CGPointMake(toX, toY);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, start, $.kCGMouseButtonLeft));
  delay(0.02);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, start, $.kCGMouseButtonLeft));
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const pt = $.CGPointMake(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t);
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDragged, pt, $.kCGMouseButtonLeft));
    delay(0.015);
  }
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, end, $.kCGMouseButtonLeft));
  return "ok";
}
`;

const JXA_MOUSE_SCROLL_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const deltaX = Math.round(Number(argv[2]));
  const deltaY = Math.round(Number(argv[3]));
  const pt = $.CGPointMake(x, y);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
  const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 2, deltaY, deltaX);
  $.CGEventPost($.kCGHIDEventTap, ev);
  return "ok";
}
`;

const JXA_WINDOW_BOUNDS_SCRIPT = `
function run(argv) {
  const appName = String(argv[0] || "");
  if (!appName) return "";
  const se = Application("System Events");
  const proc = se.applicationProcesses.byName(appName);
  if (!proc.exists()) return "";
  const wins = proc.windows();
  if (!wins || wins.length === 0) return "";
  const pos = wins[0].position();
  const sz = wins[0].size();
  return JSON.stringify({ x: Number(pos[0]), y: Number(pos[1]), width: Number(sz[0]), height: Number(sz[1]) });
}
`;

const JXA_MAC_AUTOMATION_SCRIPT = `
function run(argv) {
  const appKind = String(argv[0] || "");
  const operation = String(argv[1] || "");
  const query = String(argv[2] || "").trim();
  const title = String(argv[3] || "").trim();
  const body = String(argv[4] || "");
  const dueDateRaw = String(argv[5] || "").trim();
  const queryLower = query.toLowerCase();
  const MAX_ITEMS = 30;

  function iso(value) {
    try {
      if (!value) return undefined;
      const d = value instanceof Date ? value : new Date(value);
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    } catch (_) {
      return undefined;
    }
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\\n/g, "<br>");
  }

  function parseDateOrNull(raw) {
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const items = [];

  if (appKind === "calendar") {
    const app = Application("Calendar");
    if (operation === "create") {
      if (!title) throw new Error("title is required to create a calendar event.");
      const cals = app.calendars();
      if (!cals.length) throw new Error("No calendars available in Calendar.app.");
      let targetCal = cals[0];
      for (const c of cals) {
        try {
          if (c.writable()) { targetCal = c; break; }
        } catch (_) {}
      }
      const start = parseDateOrNull(dueDateRaw) || new Date(Date.now() + 3600000);
      const end = new Date(start.getTime() + 3600000);
      const ev = app.Event({ summary: title, description: body, startDate: start, endDate: end });
      targetCal.events.push(ev);
      const created = { title, subtitle: targetCal.name(), body: body || undefined, date: iso(start) };
      return JSON.stringify({ items: [created], output: "Created calendar event: " + title });
    }
    const cals = app.calendars();
    for (const cal of cals) {
      if (items.length >= MAX_ITEMS) break;
      const calName = cal.name();
      let events = [];
      try { events = cal.events(); } catch (_) { events = []; }
      for (let i = 0; i < events.length && items.length < MAX_ITEMS; i++) {
        const ev = events[i];
        const summary = String(ev.summary() || "");
        let desc = "";
        try { desc = String(ev.description() || ""); } catch (_) {}
        if (operation === "search" && !summary.toLowerCase().includes(queryLower) && !desc.toLowerCase().includes(queryLower)) {
          continue;
        }
        items.push({
          id: String(ev.uid() || ""),
          title: summary || "(Untitled event)",
          subtitle: calName,
          body: desc ? desc.slice(0, 300) : undefined,
          date: iso(ev.startDate()),
        });
      }
    }
    return JSON.stringify({ items, output: "Found " + items.length + " calendar event(s)." });
  }

  if (appKind === "reminders") {
    const app = Application("Reminders");
    if (operation === "create") {
      if (!title) throw new Error("title is required to create a reminder.");
      const lists = app.lists();
      if (!lists.length) throw new Error("No reminder lists available in Reminders.app.");
      const props = { name: title };
      if (body) props.body = body;
      const due = parseDateOrNull(dueDateRaw);
      if (due) props.dueDate = due;
      const rem = app.Reminder(props);
      lists[0].reminders.push(rem);
      return JSON.stringify({
        items: [{ title, subtitle: lists[0].name(), body: body || undefined, date: due ? iso(due) : undefined }],
        output: "Created reminder: " + title,
      });
    }
    const lists = app.lists();
    for (const list of lists) {
      if (items.length >= MAX_ITEMS) break;
      const listName = list.name();
      let rems = [];
      try { rems = list.reminders.whose({ completed: false })(); } catch (_) { rems = []; }
      for (let i = 0; i < rems.length && items.length < MAX_ITEMS; i++) {
        const rem = rems[i];
        const name = String(rem.name() || "");
        let remBody = "";
        try { remBody = String(rem.body() || ""); } catch (_) {}
        if (operation === "search" && !name.toLowerCase().includes(queryLower) && !remBody.toLowerCase().includes(queryLower)) {
          continue;
        }
        let due;
        try { due = iso(rem.dueDate()); } catch (_) {}
        items.push({
          id: String(rem.id() || ""),
          title: name || "(Untitled reminder)",
          subtitle: listName,
          body: remBody ? remBody.slice(0, 300) : undefined,
          date: due,
        });
      }
    }
    return JSON.stringify({ items, output: "Found " + items.length + " reminder(s)." });
  }

  if (appKind === "notes") {
    const app = Application("Notes");
    if (operation === "create") {
      if (!title) throw new Error("title is required to create a note.");
      const html = "<div><h1>" + escapeHtml(title) + "</h1>" + (body ? "<div>" + escapeHtml(body) + "</div>" : "") + "</div>";
      const note = app.Note({ name: title, body: html });
      const folders = app.folders();
      if (folders.length > 0) {
        folders[0].notes.push(note);
      } else {
        app.notes.push(note);
      }
      return JSON.stringify({
        items: [{ title, body: body || undefined }],
        output: "Created note: " + title,
      });
    }
    const notes = app.notes();
    for (let i = 0; i < notes.length && items.length < MAX_ITEMS; i++) {
      const note = notes[i];
      const name = String(note.name() || "");
      let plain = "";
      try { plain = String(note.plaintext() || ""); } catch (_) {}
      if (operation === "search" && !name.toLowerCase().includes(queryLower) && !plain.toLowerCase().includes(queryLower)) {
        continue;
      }
      items.push({
        id: String(note.id() || ""),
        title: name || "(Untitled note)",
        body: plain ? plain.slice(0, 300) : undefined,
        date: iso(note.modificationDate()),
      });
    }
    return JSON.stringify({ items, output: "Found " + items.length + " note(s)." });
  }

  if (appKind === "contacts") {
    const app = Application("Contacts");
    if (operation === "create") {
      if (!title) throw new Error("title (full name) is required to create a contact.");
      const parts = title.split(/\\s+/);
      const firstName = parts[0] || title;
      const lastName = parts.slice(1).join(" ");
      const person = app.Person({ firstName: firstName, lastName: lastName, note: body || "" });
      app.people.push(person);
      if (query && query.includes("@")) {
        person.emails.push(app.Email({ label: "work", value: query }));
      }
      app.save();
      return JSON.stringify({
        items: [{ title, subtitle: query || undefined, body: body || undefined }],
        output: "Created contact: " + title,
      });
    }
    const people = app.people();
    for (let i = 0; i < people.length && items.length < MAX_ITEMS; i++) {
      const person = people[i];
      const name = String(person.name() || "");
      let org = "";
      try { org = String(person.organization() || ""); } catch (_) {}
      let email = "";
      try {
        const emails = person.emails();
        if (emails.length > 0) email = String(emails[0].value() || "");
      } catch (_) {}
      let phone = "";
      try {
        const phones = person.phones();
        if (phones.length > 0) phone = String(phones[0].value() || "");
      } catch (_) {}
      const haystack = [name, org, email, phone].join(" ").toLowerCase();
      if (operation === "search" && !haystack.includes(queryLower)) continue;
      items.push({
        id: String(person.id() || ""),
        title: name || "(Unnamed contact)",
        subtitle: [email, phone, org].filter(Boolean).join(" · ") || undefined,
      });
    }
    return JSON.stringify({ items, output: "Found " + items.length + " contact(s)." });
  }

  if (appKind === "mail") {
    const app = Application("Mail");
    if (operation === "create") {
      if (!title) throw new Error("title (subject) is required to create a mail draft.");
      const draft = app.OutgoingMessage({ subject: title, content: body || "", visible: true });
      app.outgoingMessages.push(draft);
      if (query && query.includes("@")) {
        draft.toRecipients.push(app.ToRecipient({ address: query }));
      }
      return JSON.stringify({
        items: [{ title, subtitle: query || undefined, body: body || undefined }],
        output: "Created Mail draft: " + title,
      });
    }
    const messages = app.inbox.messages();
    const limit = Math.min(messages.length, operation === "search" ? 200 : MAX_ITEMS);
    for (let i = 0; i < limit && items.length < MAX_ITEMS; i++) {
      const msg = messages[i];
      const subject = String(msg.subject() || "");
      const sender = String(msg.sender() || "");
      if (operation === "search" && !subject.toLowerCase().includes(queryLower) && !sender.toLowerCase().includes(queryLower)) {
        continue;
      }
      items.push({
        id: String(msg.id() || ""),
        title: subject || "(No subject)",
        subtitle: sender || undefined,
        date: iso(msg.dateReceived()),
      });
    }
    return JSON.stringify({ items, output: "Found " + items.length + " mail message(s)." });
  }

  throw new Error("Unsupported macOS automation app: " + appKind);
}
`;

const assertFiniteNumber = (value: number, label: string) =>
  Number.isFinite(value) ? Effect.void : Effect.fail(refused(`${label} must be a finite number.`));

const defaultMacRules = (): Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule> => ({
  calendar: { app: "calendar", allowed: false, updatedAt: "" },
  reminders: { app: "reminders", allowed: false, updatedAt: "" },
  notes: { app: "notes", allowed: false, updatedAt: "" },
  contacts: { app: "contacts", allowed: false, updatedAt: "" },
  mail: { app: "mail", allowed: false, updatedAt: "" },
});

const isMacAutomationApp = (value: unknown): value is OpenBotMacAutomationApp =>
  typeof value === "string" && (MAC_AUTOMATION_APPS as readonly string[]).includes(value);

export const makeBotComputerUse = Effect.fn("OpenBot.computerUse")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotComputerUseOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const filePath = path.join(stateDir, "openbot-computer-use.json");
  const macRulesPath = path.join(stateDir, "openbot-mac-automation.json");
  const capturesDir = path.join(stateDir, "openbot-captures");
  const lock = Semaphore.makeUnsafe(1);
  const audit = (entry: AppendAuditInput) =>
    options?.onAudit ? options.onAudit(entry).pipe(Effect.ignore) : Effect.void;
  const assertAgentAllowed = (agentId: string): Effect.Effect<void, OpenBotChannelError> =>
    options?.canAgentUseComputer?.(agentId) === false
      ? Effect.fail(refused("Computer Use is disabled for this agent by host admin policy."))
      : Effect.void;

  const hostPlatform = yield* HostProcess.Platform;
  const platform = options?.platform ?? hostPlatform;
  const architecture = yield* HostProcess.Architecture;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const cuaSupported = isSupportedCuaDriverTarget(platform, architecture);

  const cuaDriverPath =
    options?.cuaDriverPath !== undefined
      ? options.cuaDriverPath
      : yield* resolveCuaDriver({
          isPackaged: false,
          resourcesPath: stateDir,
          sourceRoot: stateDir,
          platform,
          architecture,
          homeDirectory,
          pathVariable: env.PATH ?? null,
          overrides: [env.T3_CUA_DRIVER_PATH, env.OPENBOT_CUA_DRIVER_PATH],
          installDirectory: env.CUA_DRIVER_INSTALL_DIR,
          localAppDataDirectory: env.LOCALAPPDATA,
          applicationsDirectory: "/Applications",
        });

  const cuaDriverAvailable = cuaDriverPath !== null;
  const supported = platform === "darwin" || platform === "linux" || cuaDriverAvailable;

  const cuaEndpoint = yield* resolveCuaDriverEndpoint({
    platform,
    userDataPath: stateDir,
    temporaryDirectory: NodeOS.tmpdir(),
    runtimeDirectory: env.XDG_RUNTIME_DIR,
  }).pipe(Effect.orElseSucceed(() => null));

  const cuaRuntime =
    cuaEndpoint !== null
      ? new CuaDriverRuntime({
          executable: cuaDriverPath,
          endpoint: cuaEndpoint,
          stateDirectory: path.join(stateDir, "cua-driver"),
          supported: cuaSupported,
          hostBundleId: "com.t3code.desktop",
          platform,
        })
      : null;

  const cuaDaemon = new CuaDriverDaemonClient(() =>
    cuaRuntime?.running() ? cuaRuntime.socketPath() : null,
  );

  const computerIdle = process.versions.electron
    ? createComputerIdle(() => false)
    : { seconds: () => 0 };
  const runRequestMacAutomation = options?.requestMacAutomation ?? requestMacAutomation;

  let settings: StoredComputerUseSettings = {
    enabled: false,
    allowScreenCapture: false,
    allowInputControl: false,
    targetApp: null,
  };

  let macRules: Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule> = defaultMacRules();
  let keepAwake = false;
  let emergencyStopped = false;
  let idleSeconds = 0;

  const displayAwake = new ComputerUseDisplayAwake({
    turnRunning: () => keepAwake,
    hold: caffeinateDisplayHold(() => {
      if (keepAwake) {
        keepAwake = false;
        changed();
      }
    }),
  });

  if (yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(raw) as Partial<StoredComputerUseSettings>,
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        const rawTarget = typeof parsed.targetApp === "string" ? parsed.targetApp.trim() : "";
        settings = {
          enabled: parsed.enabled === true,
          allowScreenCapture: parsed.allowScreenCapture === true,
          allowInputControl: parsed.allowInputControl === true,
          targetApp: rawTarget || null,
        };
      }
    }
  }

  if (yield* fs.exists(macRulesPath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(macRulesPath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(raw) as StoredMacAutomationFile,
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed && Array.isArray(parsed.rules)) {
        const loaded = defaultMacRules();
        for (const entry of parsed.rules) {
          const app = entry?.app;
          if (!isMacAutomationApp(app)) continue;
          loaded[app] = {
            app,
            allowed: entry.allowed === true,
            updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
          };
        }
        macRules = loaded;
      }
    }
  }

  const persistSettings = Effect.fn("OpenBot.computerUsePersist")(function* (
    next: StoredComputerUseSettings,
  ) {
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown(next));
    settings = next;
  });

  const persistMacRules = Effect.fn("OpenBot.computerUsePersistMacRules")(function* (
    next: Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule>,
  ) {
    yield* fs.makeDirectory(path.dirname(macRulesPath), { recursive: true });
    yield* fs.writeFileString(
      macRulesPath,
      encodeJsonUnknown({ rules: MAC_AUTOMATION_APPS.map((app) => next[app]) }),
    );
    macRules = next;
  });

  const stopKeepAwake = Effect.fn("OpenBot.computerUseStopKeepAwake")(function* () {
    keepAwake = false;
    yield* Effect.sync(() => {
      displayAwake.release();
    });
  });

  const startKeepAwake = Effect.fn("OpenBot.computerUseStartKeepAwake")(function* () {
    keepAwake = true;
    yield* Effect.sync(() => {
      displayAwake.noteToolCall();
    });
  });

  const ensureCuaDriverRunning = Effect.fn("OpenBot.computerUseEnsureCuaDriver")(function* () {
    if (!cuaDriverAvailable || !cuaRuntime) return false;
    if (cuaRuntime.running()) return true;
    return yield* cuaRuntime.start().pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  const cuaCall = Effect.fn("OpenBot.computerUseCuaCall")(function* (
    name: string,
    args: Record<string, unknown>,
  ) {
    const running = yield* ensureCuaDriverRunning();
    if (!running || !cuaRuntime) {
      return yield* refused("CUA driver is not available.");
    }
    if (keepAwake) {
      displayAwake.noteToolCall();
    }
    return yield* cuaDaemonCall(cuaRuntime.socketPath(), name, args);
  });

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* stopKeepAwake();
      yield* cuaDaemon.close().pipe(Effect.ignore);
      if (cuaRuntime) {
        yield* cuaRuntime.stop().pipe(Effect.ignore);
      }
    }),
  );

  const snapshot = (): OpenBotComputerUseSnapshot => ({
    enabled: settings.enabled,
    platform,
    supported,
    cuaDriverAvailable,
    cuaDriverPath,
    allowScreenCapture: settings.allowScreenCapture,
    allowInputControl: settings.allowInputControl,
    keepAwake,
    emergencyStopped,
    targetApp: settings.targetApp,
    idleSeconds,
    macAutomationRules: MAC_AUTOMATION_APPS.map((app) => macRules[app]),
  });

  const requireNotStopped = () =>
    emergencyStopped
      ? Effect.fail(refused("Computer Use is paused by Emergency Stop. Resume in Settings → Bots."))
      : Effect.void;

  const requireInputControl = Effect.fn("OpenBot.computerUseRequireInput")(function* () {
    yield* requireNotStopped();
    if (!settings.enabled || !settings.allowInputControl) {
      return yield* refused("Desktop input control is disabled. Enable it in Settings → Bots.");
    }
    if (platform !== "darwin" && !cuaDriverAvailable) {
      return yield* refused(
        `Desktop input control is only supported on macOS or when cua-driver is installed (current: ${platform}).`,
      );
    }
  });

  const ensureTargetAppFocused = Effect.fn("OpenBot.computerUseFocusTarget")(function* () {
    if (!settings.targetApp) return;
    yield* execFileAsync("/usr/bin/open", ["-a", settings.targetApp]);
  });

  const captureScreen = Effect.fn("OpenBot.computerUseCapture")(function* () {
    yield* requireNotStopped();
    if (!settings.enabled || !settings.allowScreenCapture) {
      return yield* refused(
        "Screen capture is disabled. Enable Computer Use & Screen Capture in Settings → Bots.",
      );
    }
    if (!supported) {
      return yield* refused(`Screen capture is not supported on ${platform}.`);
    }
    yield* fs
      .makeDirectory(capturesDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create screenshot directory.")));
    const fileName = `capture-${(yield* random.uuidV4()).slice(0, 12)}.png`;
    const outPath = path.join(capturesDir, fileName);
    if (platform === "darwin") {
      let regionArg: string | null = null;
      if (settings.targetApp) {
        const boundsRaw = yield* execFileAsync("/usr/bin/osascript", [
          "-l",
          "JavaScript",
          "-e",
          JXA_WINDOW_BOUNDS_SCRIPT,
          "--",
          settings.targetApp,
        ]).pipe(Effect.orElseSucceed(() => ""));
        const trimmed = boundsRaw.trim();
        if (trimmed) {
          const parsed = yield* Effect.try({
            try: () => decodeWindowBounds(trimmed),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (parsed && parsed.width > 0 && parsed.height > 0) {
            regionArg = `${Math.round(parsed.x)},${Math.round(parsed.y)},${Math.round(parsed.width)},${Math.round(parsed.height)}`;
          }
        }
      }
      const captureArgs = regionArg ? ["-x", "-R", regionArg, outPath] : ["-x", outPath];
      yield* execFileAsync("/usr/sbin/screencapture", captureArgs);
    } else {
      yield* execFileAsync("gnome-screenshot", ["-f", outPath]);
    }
    const bytes = yield* fs
      .readFile(outPath)
      .pipe(Effect.mapError(() => refused("Could not read captured screenshot.")));
    return {
      mimeType: "image/png",
      dataBase64: Buffer.from(bytes).toString("base64"),
      path: outPath,
    };
  });

  const listWindows = Effect.fn("OpenBot.computerUseWindows")(function* () {
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    if (cuaDriverAvailable && (yield* ensureCuaDriverRunning())) {
      const payload = yield* cuaDaemon.listWindows().pipe(Effect.orElseSucceed(() => null));
      const extracted = extractCuaWindows(payload);
      if (extracted.apps.length > 0) {
        return extracted;
      }
    }
    if (platform !== "darwin") {
      return { apps: [] as string[], frontmost: null as string | null };
    }
    const appsRaw = yield* execFileAsync("/usr/bin/osascript", [
      "-e",
      'tell application "System Events" to get name of every application process whose background only is false',
    ]);
    const frontRaw = yield* execFileAsync("/usr/bin/osascript", [
      "-e",
      'tell application "System Events" to get name of first application process whose frontmost is true',
    ]).pipe(Effect.orElseSucceed(() => ""));
    const apps = appsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const frontmost = frontRaw.trim() || null;
    return { apps, frontmost };
  });

  const readStructuredTree = Effect.fn("OpenBot.computerUseReadStructuredTree")(function* (
    input: ReadStructuredTreeInput = {},
  ) {
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    const targetApp = input.app?.trim() || settings.targetApp || undefined;
    if (cuaDriverAvailable) {
      const args: Record<string, unknown> = {
        ...(targetApp ? { app: targetApp } : {}),
        ...(input.query?.trim() ? { query: input.query.trim() } : {}),
        ...(input.maxElements !== undefined && Number.isFinite(input.maxElements)
          ? { max_elements: Math.max(1, Math.floor(input.maxElements)) }
          : {}),
      };
      const driverResult = yield* cuaCall("get_window_state", args).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (driverResult && driverResult.text.length > 0) {
        return { text: driverResult.text, source: "cua-driver" as const };
      }
    }
    const listed = yield* listWindows();
    const fallbackSummary = encodeJsonUnknown({
      targetApp: targetApp ?? null,
      frontmost: listed.frontmost,
      apps: listed.apps,
    });
    return { text: fallbackSummary, source: "fallback" as const };
  });

  const activateApp = Effect.fn("OpenBot.computerUseActivateApp")(function* (app: string) {
    yield* requireInputControl();
    const appName = app.trim();
    if (!appName) return yield* refused("Application name is required.");
    if (settings.targetApp && settings.targetApp !== appName) {
      return yield* refused(
        `Target window is locked to "${settings.targetApp}". Unlock it before activating "${appName}".`,
      );
    }
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("focus_window", { app: appName }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* execFileAsync("/usr/bin/open", ["-a", appName]);
    return { ok: true as const };
  });

  const typeText = Effect.fn("OpenBot.computerUseTypeText")(function* (text: string) {
    yield* requireInputControl();
    const bounded = text.slice(0, 1000);
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("type_text", {
        text: bounded,
        ...(settings.targetApp ? { app: settings.targetApp } : {}),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    yield* execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      JXA_TYPE_TEXT_SCRIPT,
      "--",
      bounded,
    ]);
    return { ok: true as const };
  });

  const keyPress = Effect.fn("OpenBot.computerUseKeyPress")(function* (
    key: string,
    modifiers?: readonly string[],
  ) {
    yield* requireInputControl();
    const trimmed = key.slice(0, 32);
    if (!trimmed) return yield* refused("Key is required.");
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("press_key", {
        key: trimmed,
        ...(modifiers && modifiers.length > 0 ? { modifiers: [...modifiers] } : {}),
        ...(settings.targetApp ? { app: settings.targetApp } : {}),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    const mods = (modifiers ?? [])
      .map((m) => JXA_MODIFIER_MAP[m.toLowerCase()])
      .filter((v): v is string => v !== undefined);
    yield* execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      JXA_KEY_PRESS_SCRIPT,
      "--",
      trimmed,
      ...mods,
    ]);
    return { ok: true as const };
  });

  const mouseClick = Effect.fn("OpenBot.computerUseMouseClick")(function* (input: MouseClickInput) {
    yield* requireInputControl();
    yield* assertFiniteNumber(input.x, "x");
    yield* assertFiniteNumber(input.y, "y");
    const clicks = input.clicks ?? 1;
    yield* assertFiniteNumber(clicks, "clicks");
    const clampedClicks = Math.max(1, Math.min(3, Math.floor(clicks)));
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("click", {
        x: input.x,
        y: input.y,
        button: input.button ?? "left",
        clicks: clampedClicks,
        ...(settings.targetApp ? { app: settings.targetApp } : {}),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    yield* execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      JXA_MOUSE_CLICK_SCRIPT,
      "--",
      String(input.x),
      String(input.y),
      input.button ?? "left",
      String(clampedClicks),
    ]);
    return { ok: true as const };
  });

  const mouseMove = Effect.fn("OpenBot.computerUseMouseMove")(function* (input: MouseMoveInput) {
    yield* requireInputControl();
    yield* assertFiniteNumber(input.x, "x");
    yield* assertFiniteNumber(input.y, "y");
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("move_cursor", {
        x: input.x,
        y: input.y,
        ...(settings.targetApp ? { app: settings.targetApp } : {}),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    yield* execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      JXA_MOUSE_MOVE_SCRIPT,
      "--",
      String(input.x),
      String(input.y),
    ]);
    return { ok: true as const };
  });

  const mouseDrag = Effect.fn("OpenBot.computerUseMouseDrag")(function* (input: MouseDragInput) {
    yield* requireInputControl();
    yield* assertFiniteNumber(input.fromX, "fromX");
    yield* assertFiniteNumber(input.fromY, "fromY");
    yield* assertFiniteNumber(input.toX, "toX");
    yield* assertFiniteNumber(input.toY, "toY");
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("drag", {
        from_x: input.fromX,
        from_y: input.fromY,
        to_x: input.toX,
        to_y: input.toY,
        ...(settings.targetApp ? { app: settings.targetApp } : {}),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    yield* execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      JXA_MOUSE_DRAG_SCRIPT,
      "--",
      String(input.fromX),
      String(input.fromY),
      String(input.toX),
      String(input.toY),
    ]);
    return { ok: true as const };
  });

  const mouseScroll = Effect.fn("OpenBot.computerUseMouseScroll")(function* (
    input: MouseScrollInput,
  ) {
    yield* requireInputControl();
    yield* assertFiniteNumber(input.x, "x");
    yield* assertFiniteNumber(input.y, "y");
    yield* assertFiniteNumber(input.deltaX, "deltaX");
    yield* assertFiniteNumber(input.deltaY, "deltaY");
    if (cuaDriverAvailable) {
      const handled = yield* cuaCall("scroll", {
        x: input.x,
        y: input.y,
        delta_x: input.deltaX,
        delta_y: input.deltaY,
        ...(settings.targetApp ? { app: settings.targetApp } : {}),
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (handled) return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    yield* execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      JXA_MOUSE_SCROLL_SCRIPT,
      "--",
      String(input.x),
      String(input.y),
      String(input.deltaX),
      String(input.deltaY),
    ]);
    return { ok: true as const };
  });

  const control = Effect.fn("OpenBot.computerUseControl")(function* (cmd: DesktopControlCommand) {
    switch (cmd.kind) {
      case "activateApp":
        return yield* activateApp(cmd.app);
      case "typeText":
        return yield* typeText(cmd.text);
      case "keystroke":
        return yield* keyPress(cmd.key, cmd.modifiers);
    }
  });

  const getIdleTimeInternal = Effect.fn("OpenBot.computerUseIdleTime")(function* () {
    const idleFromPowerMonitor = computerIdle.seconds();
    let normalized =
      Number.isFinite(idleFromPowerMonitor) && idleFromPowerMonitor > 0
        ? Math.floor(idleFromPowerMonitor)
        : 0;
    if (normalized === 0 && platform === "darwin") {
      const raw = yield* execFileAsync("/usr/sbin/ioreg", ["-c", "IOHIDSystem"]).pipe(
        Effect.orElseSucceed(() => ""),
      );
      const match = raw.match(/"HIDIdleTime"\s*=\s*(\d+)/u);
      const nextSeconds = match?.[1]
        ? Math.max(0, Math.floor(Number(match[1]) / 1_000_000_000))
        : 0;
      normalized = Number.isFinite(nextSeconds) ? nextSeconds : 0;
    }
    if (normalized !== idleSeconds) {
      idleSeconds = normalized;
      changed();
    }
    return { idleSeconds: normalized };
  });

  const setTargetAppInternal = Effect.fn("OpenBot.computerUseSetTargetApp")(function* (
    app: string | null,
  ) {
    const normalized = app?.trim() || null;
    if (normalized !== null) {
      yield* requireNotStopped();
    }
    const next: StoredComputerUseSettings = {
      ...settings,
      targetApp: normalized,
    };
    yield* persistSettings(next).pipe(
      Effect.mapError(() => refused("Could not save target application lock.")),
    );
    yield* audit({
      actor: "owner",
      action: "computer-use.target-app",
      target: normalized ?? "any",
      summary: normalized
        ? `Locked Computer Use target app to "${normalized}"`
        : "Cleared Computer Use target app lock",
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const setKeepAwakeInternal = Effect.fn("OpenBot.computerUseSetKeepAwake")(function* (
    enabled: boolean,
  ) {
    if (!enabled) {
      yield* stopKeepAwake();
      yield* audit({
        actor: "owner",
        action: "computer-use.keep-awake",
        target: "host",
        summary: "Disabled Computer Use display keep-awake",
        outcome: "succeeded",
      });
      changed();
      return snapshot();
    }
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    if (platform !== "darwin") {
      return yield* refused(
        `Display keep-awake is only supported on macOS (current: ${platform}).`,
      );
    }
    yield* startKeepAwake();
    yield* audit({
      actor: "owner",
      action: "computer-use.keep-awake",
      target: "host",
      summary: "Enabled Computer Use display keep-awake",
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const emergencyStopInternal = Effect.fn("OpenBot.computerUseEmergencyStop")(function* (
    stopped: boolean,
  ) {
    if (stopped) {
      yield* stopKeepAwake();
      emergencyStopped = true;
      if (settings.targetApp !== null) {
        yield* persistSettings({ ...settings, targetApp: null }).pipe(
          Effect.mapError(() => refused("Could not clear target application lock.")),
        );
      }
    } else {
      emergencyStopped = false;
    }
    yield* audit({
      actor: "owner",
      action: "computer-use.emergency-stop",
      target: "host",
      summary: stopped
        ? "Activated Computer Use emergency stop"
        : "Cleared Computer Use emergency stop",
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const setMacAutomationRuleInternal = Effect.fn("OpenBot.computerUseSetMacRule")(function* (
    app: OpenBotMacAutomationApp,
    allowed: boolean,
  ) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const next: Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule> = {
      ...macRules,
      [app]: { app, allowed, updatedAt },
    };
    yield* persistMacRules(next).pipe(
      Effect.mapError(() => refused("Could not save macOS automation rules.")),
    );
    yield* audit({
      actor: "owner",
      action: "computer-use.mac-rule",
      target: app,
      summary: `${allowed ? "Allowed" : "Blocked"} macOS automation for ${app}`,
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const requestMacAutomationPermissionsInternal = Effect.fn(
    "OpenBot.computerUseRequestMacAutomationPermissions",
  )(function* (targets?: readonly OpenBotMacAutomationPermissionTarget[]) {
    yield* requireNotStopped();
    const resolvedTargets: readonly MacAutomationTarget[] =
      targets && targets.length > 0 ? targets : MAC_AUTOMATION_TARGETS;
    const results = yield* runRequestMacAutomation(platform, resolvedTargets);
    return { results: [...results] };
  });

  const runMacAutomationInternal = Effect.fn("OpenBot.computerUseRunMacAutomation")(function* (
    input: RunMacAutomationInput,
  ): Effect.fn.Return<MacAutomationResult, OpenBotChannelError> {
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    if (platform !== "darwin") {
      return yield* refused(
        `macOS application automation is only supported on macOS (current: ${platform}).`,
      );
    }
    const rule = macRules[input.app];
    if (!rule.allowed) {
      return yield* refused(
        `macOS automation for ${input.app} is denied. Allow it in Settings → Bots.`,
      );
    }
    if (input.operation === "search" && !input.query?.trim()) {
      return yield* refused("A search query is required for search operations.");
    }
    if (input.operation === "create" && !input.title?.trim()) {
      return yield* refused("A title is required for create operations.");
    }
    const stdout = yield* execFileAsync(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        JXA_MAC_AUTOMATION_SCRIPT,
        "--",
        input.app,
        input.operation,
        input.query ?? "",
        input.title ?? "",
        input.body ?? "",
        input.dueDate ?? "",
      ],
      20_000,
    );
    const decoded = yield* Effect.try({
      try: () => decodeMacAutomationPayload(stdout.trim()),
      catch: () => refused("Could not parse macOS automation response."),
    });
    return {
      app: input.app,
      operation: input.operation,
      items: decoded.items,
      output: decoded.output,
    };
  });

  const setTargetApp = (app: string | null) => lock.withPermit(setTargetAppInternal(app));
  const setKeepAwake = (enabled: boolean) => lock.withPermit(setKeepAwakeInternal(enabled));
  const emergencyStop = (stopped: boolean) => lock.withPermit(emergencyStopInternal(stopped));
  const getIdleTime = () => getIdleTimeInternal();
  const setMacAutomationRule = (app: OpenBotMacAutomationApp, allowed: boolean) =>
    lock.withPermit(setMacAutomationRuleInternal(app, allowed));
  const requestMacAutomationPermissions = (
    targets?: readonly OpenBotMacAutomationPermissionTarget[],
  ) => lock.withPermit(requestMacAutomationPermissionsInternal(targets));
  const runMacAutomation = (input: RunMacAutomationInput) => runMacAutomationInternal(input);

  const action = Effect.fn("OpenBot.computerUseAction")(function* (
    input: OpenBotComputerUseAction,
  ): Effect.fn.Return<OpenBotComputerUseResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "setSettings": {
            const next: StoredComputerUseSettings = {
              enabled: input.enabled,
              allowScreenCapture:
                input.allowScreenCapture ?? (input.enabled ? settings.allowScreenCapture : false),
              allowInputControl:
                input.allowInputControl ?? (input.enabled ? settings.allowInputControl : false),
              targetApp: input.enabled ? settings.targetApp : null,
            };
            if (!input.enabled) {
              yield* stopKeepAwake();
            }
            yield* persistSettings(next).pipe(
              Effect.mapError(() => refused("Could not save Computer Use settings.")),
            );
            yield* audit({
              actor: "owner",
              action: "computer-use.settings",
              target: "host",
              summary: `Updated Computer Use (enabled=${String(next.enabled)}, screenCapture=${String(next.allowScreenCapture)}, inputControl=${String(next.allowInputControl)})`,
              outcome: "succeeded",
            });
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "captureScreen": {
            const captured = yield* captureScreen();
            return { _tag: "screenshot" as const, ...captured };
          }
          case "listWindows": {
            const listed = yield* listWindows();
            return { _tag: "windows" as const, ...listed };
          }
          case "readStructuredTree": {
            const tree = yield* readStructuredTree({
              ...(input.app !== undefined ? { app: input.app } : {}),
              ...(input.query !== undefined ? { query: input.query } : {}),
              ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
            });
            return { _tag: "structuredTree" as const, ...tree };
          }
          case "mouseClick": {
            const res = yield* mouseClick({
              x: input.x,
              y: input.y,
              ...(input.button !== undefined ? { button: input.button } : {}),
              ...(input.clicks !== undefined ? { clicks: input.clicks } : {}),
            });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseMove": {
            const res = yield* mouseMove({ x: input.x, y: input.y });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseDrag": {
            const res = yield* mouseDrag({
              fromX: input.fromX,
              fromY: input.fromY,
              toX: input.toX,
              toY: input.toY,
            });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseScroll": {
            const res = yield* mouseScroll({
              x: input.x,
              y: input.y,
              deltaX: input.deltaX,
              deltaY: input.deltaY,
            });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "setTargetApp": {
            const nextSnap = yield* setTargetAppInternal(input.app);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "setKeepAwake": {
            const nextSnap = yield* setKeepAwakeInternal(input.enabled);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "emergencyStop": {
            const nextSnap = yield* emergencyStopInternal(input.stopped);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "getIdleTime": {
            const idle = yield* getIdleTimeInternal();
            return { _tag: "idle" as const, idleSeconds: idle.idleSeconds };
          }
          case "setMacAutomationRule": {
            const nextSnap = yield* setMacAutomationRuleInternal(input.app, input.allowed);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "requestMacAutomationPermissions": {
            const res = yield* requestMacAutomationPermissionsInternal(input.targets);
            return { _tag: "macAutomationPermissions" as const, ...res };
          }
          case "runMacAutomation": {
            const res = yield* runMacAutomationInternal({
              app: input.app,
              operation: input.operation,
              ...(input.query !== undefined ? { query: input.query } : {}),
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.body !== undefined ? { body: input.body } : {}),
              ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
            });
            return { _tag: "macAutomation" as const, ...res };
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
    assertAgentAllowed,
    captureScreen,
    listWindows,
    readStructuredTree,
    cuaCall,
    control,
    activateApp,
    typeText,
    keyPress,
    mouseClick,
    mouseMove,
    mouseDrag,
    mouseScroll,
    setTargetApp,
    setKeepAwake,
    emergencyStop,
    getIdleTime,
    setMacAutomationRule,
    requestMacAutomationPermissions,
    runMacAutomation,
  };
});
