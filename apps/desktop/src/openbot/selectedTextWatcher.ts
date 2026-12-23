// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Desktop main-process OS selection watchers use native koffi bindings, child processes, and OS polling timers directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type * as Electron from "electron";

export const MAX_SELECTED_TEXT_WATCH_CHARS = 12_000;

const UTF8_ENCODING = 0x08000100;
const AX_RECT = 3;
const AX_RANGE = 4;
const CG_SESSION_EVENT_STATE = 0;
const CG_LEFT_MOUSE_UP = 2;
const CG_KEY_UP = 11;
const CG_SCROLL_WHEEL = 22;
const X11_PRIMARY_ATOM = 1;
const X11_SELECTION_EVENTS = 1 | 2 | 4;
const X11_BUTTON_ONE = 1 << 8;
const CLI_EXEC_TIMEOUT_MS = 2_000;

export interface OsSelectionAnchor {
  readonly key: string;
  readonly bounds: Electron.Rectangle | null;
  readonly current?: () => boolean;
}

export interface MacSelectionReader {
  readonly activity: () => { readonly dragging: boolean; readonly stamp: string };
  readonly anchor: (signal: AbortSignal) => Promise<OsSelectionAnchor | null>;
  readonly text: (signal: AbortSignal, expected?: string) => Promise<string>;
}

interface KoffiLike {
  readonly load: (path: string) => {
    readonly func: (...args: unknown[]) => ((...callArgs: never[]) => unknown) & {
      readonly async?: (...callArgs: never[]) => void;
    };
  };
  readonly sizeof: (typeName: string) => number;
}

function defaultLoadKoffi(): KoffiLike | null {
  try {
    const requireModule = NodeModule.createRequire(import.meta.url);
    return requireModule("koffi") as KoffiLike;
  } catch {
    return null;
  }
}

interface FocusedMacElement {
  readonly id: string;
  readonly attribute: (name: string, parameter?: unknown) => Promise<unknown>;
}

let cachedMacReader: MacSelectionReader | null | undefined;

export function createMacSelectionReader(options?: {
  readonly loadKoffi?: () => KoffiLike | null;
}): MacSelectionReader | null {
  if (!options?.loadKoffi && cachedMacReader !== undefined) {
    return cachedMacReader;
  }
  const koffi = (options?.loadKoffi ?? defaultLoadKoffi)();
  if (!koffi) {
    if (!options?.loadKoffi) cachedMacReader = null;
    return null;
  }
  try {
    const ax = koffi.load(
      "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
    );
    const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
    koffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
    const objc = koffi.load("/usr/lib/libobjc.A.dylib");

    const getClass = objc.func("void *objc_getClass(const char *)") as (name: string) => unknown;
    const selector = objc.func("void *sel_registerName(const char *)") as (name: string) => unknown;
    const send = objc.func("objc_msgSend", "void *", ["void *", "void *"]) as (
      target: unknown,
      sel: unknown,
    ) => unknown;
    const pidOf = objc.func("objc_msgSend", "int32_t", ["void *", "void *"]) as (
      target: unknown,
      sel: unknown,
    ) => number;
    const workspace = send(getClass("NSWorkspace"), selector("sharedWorkspace"));
    const frontmostPid = () =>
      pidOf(send(workspace, selector("frontmostApplication")), selector("processIdentifier"));

    const application = ax.func("void *AXUIElementCreateApplication(int32_t)") as (
      pid: number,
    ) => unknown;
    const copy = ax.func("int32_t AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)");
    const parameterized = ax.func(
      "int32_t AXUIElementCopyParameterizedAttributeValue(void *, void *, void *, _Out_ void **)",
    );
    const setMessagingTimeout = ax.func(
      "int32_t AXUIElementSetMessagingTimeout(void *, float)",
    ) as (element: unknown, timeout: number) => number;
    const elementType = ax.func("unsigned long AXUIElementGetTypeID()") as () => number;
    const cfType = cf.func("unsigned long CFGetTypeID(void *)") as (value: unknown) => number;
    const stringType = cf.func("unsigned long CFStringGetTypeID()") as () => number;
    const makeString = cf.func(
      "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
    ) as (allocator: unknown, text: string, encoding: number) => unknown;
    const stringLength = cf.func("long CFStringGetLength(void *)") as (value: unknown) => number;
    const getString = cf.func("bool CFStringGetCString(void *, char *, long, uint32_t)") as (
      value: unknown,
      buffer: Buffer,
      length: number,
      encoding: number,
    ) => boolean;
    const release = cf.func("void CFRelease(void *)") as (value: unknown) => void;
    const hash = cf.func("uint64_t CFHash(void *)") as (value: unknown) => bigint | number;
    const valueType = ax.func("unsigned long AXValueGetTypeID()") as () => number;
    const valueBytes = ax.func("bool AXValueGetValue(void *, uint32_t, void *)") as (
      value: unknown,
      type: number,
      buffer: Buffer,
    ) => boolean;
    const numberType = cf.func("unsigned long CFNumberGetTypeID()") as () => number;
    const numberValue = cf.func("bool CFNumberGetValue(void *, int, _Out_ int *)") as (
      value: unknown,
      type: number,
      out: [number],
    ) => boolean;
    const mouseDown = ax.func("bool CGEventSourceButtonState(int32_t, uint32_t)") as (
      stateId: number,
      button: number,
    ) => boolean;
    const eventCount = ax.func("uint32_t CGEventSourceCounterForEventType(int32_t, uint32_t)") as (
      stateId: number,
      eventType: number,
    ) => number;

    const readString = (value: unknown): string => {
      if (!value || cfType(value) !== stringType()) return "";
      const length = Number(stringLength(value));
      if (length > MAX_SELECTED_TEXT_WATCH_CHARS) throw new RangeError("Selection too long.");
      const buffer = Buffer.alloc(length * 3 + 1);
      if (!getString(value, buffer, buffer.length, UTF8_ENCODING)) return "";
      const end = buffer.indexOf(0);
      return buffer.toString("utf8", 0, end === -1 ? buffer.length : end);
    };

    const readBounds = (value: unknown): Electron.Rectangle | null => {
      if (!value || cfType(value) !== valueType()) return null;
      const rect = Buffer.alloc(32);
      if (!valueBytes(value, AX_RECT, rect)) return null;
      const x = rect.readDoubleLE(0);
      const y = rect.readDoubleLE(8);
      const width = rect.readDoubleLE(16);
      const height = rect.readDoubleLE(24);
      if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
      return { x, y, width, height };
    };

    const readAnchor = async ({
      id,
      attribute,
    }: FocusedMacElement): Promise<OsSelectionAnchor | null> => {
      const range = await attribute("AXSelectedTextRange");
      if (range && cfType(range) === valueType()) {
        const pair = Buffer.alloc(16);
        if (valueBytes(range, AX_RANGE, pair)) {
          const start = pair.readBigInt64LE(0);
          const length = pair.readBigInt64LE(8);
          if (start < 0n || length <= 0n) return null;
          const key = `${id}:${start}:${length}`;
          const rect = readBounds(await attribute("AXBoundsForRange", range));
          if (rect) return { key, bounds: rect };
          const marker = await attribute("AXSelectedTextMarkerRange");
          return {
            key,
            bounds: marker
              ? readBounds(await attribute("AXBoundsForTextMarkerRange", marker))
              : null,
          };
        }
      }
      const marker = await attribute("AXSelectedTextMarkerRange");
      if (!marker) return null;
      const size = await attribute("AXLengthForTextMarkerRange", marker);
      const length: [number] = [0];
      const measured = size && cfType(size) === numberType() && numberValue(size, 9, length);
      if (measured && !length[0]) return null;
      const rect = readBounds(await attribute("AXBoundsForTextMarkerRange", marker));
      if (!measured && (!rect || rect.width <= 1)) return null;
      return { key: `${id}:marker:${length[0]}:${rect?.x}:${rect?.y}`, bounds: rect };
    };

    const withFocus = async <T>(
      signal: AbortSignal,
      read: (element: FocusedMacElement) => Promise<T>,
    ): Promise<T | null> => {
      const owned: unknown[] = [];
      const own = (pointer: unknown): unknown => {
        if (pointer) owned.push(pointer);
        return pointer;
      };
      const readAttribute = (
        element: unknown,
        name: string,
        parameter?: unknown,
      ): Promise<unknown> => {
        signal.throwIfAborted();
        const key = own(makeString(null, name, UTF8_ENCODING));
        const output: [unknown] = [null];
        return new Promise<unknown>((resolve, reject) => {
          const done = (error: unknown, status: number) => {
            if (error) reject(error);
            else resolve(status === 0 ? own(output[0]) : null);
          };
          if (parameter) {
            if (parameterized.async) {
              (parameterized.async as (...args: unknown[]) => void)(
                element,
                key,
                parameter,
                output,
                done,
              );
            } else {
              const status = (parameterized as (...args: unknown[]) => number)(
                element,
                key,
                parameter,
                output,
              );
              done(null, status);
            }
          } else if (copy.async) {
            (copy.async as (...args: unknown[]) => void)(element, key, output, done);
          } else {
            const status = (copy as (...args: unknown[]) => number)(element, key, output);
            done(null, status);
          }
        });
      };

      try {
        const pid = frontmostPid();
        if (pid <= 0) return null;
        const root = own(application(pid));
        if (!root) return null;
        setMessagingTimeout(root, 0.6);
        const focus = await readAttribute(root, "AXFocusedUIElement");
        if (!focus || cfType(focus) !== elementType()) return null;
        setMessagingTimeout(focus, 0.6);
        if (readString(await readAttribute(focus, "AXSubrole")) === "AXSecureTextField") {
          return null;
        }
        const result = await read({
          id: `${pid}:${hash(focus)}`,
          attribute: (name, parameter) => readAttribute(focus, name, parameter),
        });
        return frontmostPid() === pid ? result : null;
      } finally {
        for (const pointer of owned.reverse()) {
          try {
            release(pointer);
          } catch {}
        }
      }
    };

    const reader: MacSelectionReader = {
      activity: () => ({
        dragging: Boolean(mouseDown(CG_SESSION_EVENT_STATE, 0)),
        stamp: `${frontmostPid()}:${eventCount(CG_SESSION_EVENT_STATE, CG_LEFT_MOUSE_UP)}:${eventCount(CG_SESSION_EVENT_STATE, CG_KEY_UP)}:${eventCount(CG_SESSION_EVENT_STATE, CG_SCROLL_WHEEL)}`,
      }),
      anchor: (signal) => withFocus(signal, readAnchor),
      text: async (signal, expected) =>
        (await withFocus(signal, async (element) => {
          if (expected !== undefined && (await readAnchor(element))?.key !== expected) return "";
          const direct = readString(await element.attribute("AXSelectedText"));
          if (direct) return direct;
          const markerRange = await element.attribute("AXSelectedTextMarkerRange");
          return markerRange
            ? readString(await element.attribute("AXStringForTextMarkerRange", markerRange))
            : "";
        })) ?? "",
    };

    if (!options?.loadKoffi) cachedMacReader = reader;
    return reader;
  } catch {
    if (!options?.loadKoffi) cachedMacReader = null;
    return null;
  }
}

export function watchMacSelection(
  options: {
    readonly hasAccessibility: (prompt: boolean) => boolean;
    readonly reader?: MacSelectionReader | null;
    readonly intervalMs?: number;
    readonly now?: () => number;
  },
  changed: (anchor: OsSelectionAnchor | null) => void,
): () => void {
  const reader = options.reader !== undefined ? options.reader : createMacSelectionReader();
  if (!reader) {
    changed(null);
    return () => undefined;
  }
  const now = options.now ?? (() => Date.now());
  let granted = options.hasAccessibility(false);
  let nextPermissionCheck = now() + 1_000;
  let stamp = "";
  let settled = 0;
  let checking = false;
  let visible = false;
  const controller = new AbortController();
  const { signal } = controller;

  const check = () => {
    if (checking || signal.aborted) return;
    if (!granted) {
      if (now() < nextPermissionCheck) return;
      nextPermissionCheck = now() + 1_000;
      granted = options.hasAccessibility(false);
      if (!granted) return;
    }
    const activity = reader.activity();
    if (activity.dragging || activity.stamp !== stamp) {
      stamp = activity.stamp;
      settled = 0;
      return;
    }
    settled += 1;
    if (settled !== 1 && settled !== 4 && (!visible || settled % 10 !== 0)) return;
    checking = true;
    void reader
      .anchor(signal)
      .catch(() => null)
      .then((anchor) => {
        checking = false;
        if (signal.aborted) return;
        const latest = reader.activity();
        if (latest.dragging || latest.stamp !== stamp) return;
        visible = anchor !== null;
        changed(anchor);
      });
  };

  const timer = setInterval(check, options.intervalMs ?? 120);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    controller.abort();
  };
}

const WINDOWS_UI_AUTOMATION_PRELUDE = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
function Get-Selection {
  $element = [System.Windows.Automation.AutomationElement]::FocusedElement
  if (!$element -or $element.Current.IsPassword) { return }
  $pattern = $null
  if (!$element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { return }
  return [pscustomobject]@{ Element = $element; Ranges = $pattern.GetSelection() }
}
function Get-Anchor($selection) {
  $start = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start
  $end = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End
  foreach ($range in $selection.Ranges) {
    if ($range.CompareEndpoints($start, $range, $end) -eq 0) { continue }
    $identity = $selection.Element.GetRuntimeId() -join '.'
    $rects = $range.GetBoundingRectangles()
    if (!$rects.Count) { return "$identity,0,0,0,0" }
    $rect = $rects[-1]
    return ($identity, [int]$rect.X, [int]$rect.Y, [int]$rect.Width, [int]$rect.Height) -join ','
  }
}
`;

export const WINDOWS_WATCH_SELECTION_SCRIPT = `${WINDOWS_UI_AUTOMATION_PRELUDE}
while ($null -ne [Console]::ReadLine()) {
  $key = ''
  try { $key = Get-Anchor (Get-Selection) } catch { $key = '' }
  [Console]::WriteLine([string]$key)
}
`;

export const WINDOWS_READ_SELECTION_SCRIPT = `${WINDOWS_UI_AUTOMATION_PRELUDE}
$selection = Get-Selection
if (!$selection) { exit 0 }
if ($env:OPENBOT_SELECTION_ANCHOR -and (Get-Anchor $selection) -ne $env:OPENBOT_SELECTION_ANCHOR) { exit 0 }
$remaining = ${MAX_SELECTED_TEXT_WATCH_CHARS + 1}
$separator = ''
foreach ($range in $selection.Ranges) {
  $text = $range.GetText($remaining)
  if (!$text) { continue }
  [Console]::Write($separator + $text)
  $remaining -= $text.Length + $separator.Length
  $separator = [string][char]10
  if ($remaining -le 0) { break }
}
`;

export interface WindowsWindowApi {
  readonly foreground: () => number | bigint;
  readonly input: (buffer: Buffer) => number;
  readonly button: (virtualKey: number) => number;
}

function resolveWindowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.windir;
  if (!root || !/^[a-zA-Z]:[\\/]/u.test(root)) {
    throw new Error("Windows system directory unavailable.");
  }
  return NodePath.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function loadWindowsWindowApi(
  loadKoffi: () => KoffiLike | null = defaultLoadKoffi,
): WindowsWindowApi | null {
  const koffi = loadKoffi();
  if (!koffi) return null;
  try {
    const user = koffi.load("user32.dll");
    return {
      foreground: user.func(
        "intptr_t __stdcall GetForegroundWindow()",
      ) as WindowsWindowApi["foreground"],
      input: user.func("int __stdcall GetLastInputInfo(void *)") as WindowsWindowApi["input"],
      button: user.func("int16_t __stdcall GetAsyncKeyState(int)") as WindowsWindowApi["button"],
    };
  } catch {
    return null;
  }
}

export function parseWindowsAnchorLine(
  line: string,
  target: string,
  screen: Pick<Electron.Screen, "screenToDipRect">,
): OsSelectionAnchor | null {
  if (!/^[.\d-]+(?:,-?\d+){4}$/u.test(line)) return null;
  const [, x, y, width, height] = line.split(",").map(Number);
  const bounds =
    width && height && x !== undefined && y !== undefined
      ? screen.screenToDipRect(null, { x, y, width, height })
      : null;
  return { key: `${target}:${line}`, bounds };
}

export async function readWindowsSelectionText(
  signal?: AbortSignal,
  expected?: string,
  options?: {
    readonly loadWindowApi?: () => WindowsWindowApi | null;
    readonly powershellPath?: () => string;
    readonly execFileStdout?: (
      command: string,
      args: readonly string[],
      execOptions: {
        readonly signal?: AbortSignal;
        readonly env?: NodeJS.ProcessEnv;
      },
    ) => Promise<string | null>;
  },
): Promise<string> {
  if (signal?.aborted) return "";
  const api = (options?.loadWindowApi ?? (() => loadWindowsWindowApi()))();
  const windowHandle = api ? String(api.foreground()) : "";
  if (api && (!windowHandle || windowHandle === "0")) return "";
  if (expected && windowHandle && !expected.startsWith(`${windowHandle}:`)) return "";

  const command = options?.powershellPath
    ? options.powershellPath()
    : (() => {
        try {
          return resolveWindowsPowerShellPath();
        } catch {
          return "powershell.exe";
        }
      })();
  const expectedAnchor = expected?.includes(":") ? expected.slice(expected.indexOf(":") + 1) : "";
  const runner =
    options?.execFileStdout ??
    ((cmd, args, execOpts) =>
      execCommandStdout(cmd, args, execOpts.signal, {
        windowsHide: true,
        ...(execOpts.env ? { env: execOpts.env } : {}),
      }));
  const stdout = await runner(
    command,
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_READ_SELECTION_SCRIPT],
    {
      ...(signal ? { signal } : {}),
      env: { ...process.env, OPENBOT_SELECTION_ANCHOR: expectedAnchor },
    },
  );
  if (!stdout) return "";
  if (api && String(api.foreground()) !== windowHandle) return "";
  return stdout;
}

export interface WindowsWatchProcessLike {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  readonly exitCode: number | null;
  readonly kill: () => boolean;
  readonly once: (event: string, listener: () => void) => unknown;
}

export function watchWindowsSelection(
  options: {
    readonly screen: Pick<Electron.Screen, "screenToDipRect">;
    readonly loadWindowApi?: () => WindowsWindowApi | null;
    readonly powershellPath?: () => string;
    readonly spawnProcess?: (command: string, args: readonly string[]) => WindowsWatchProcessLike;
    readonly intervalMs?: number;
  },
  changed: (anchor: OsSelectionAnchor | null) => void,
): () => void {
  const api = (options.loadWindowApi ?? (() => loadWindowsWindowApi()))();
  if (!api) {
    changed(null);
    return () => undefined;
  }

  let command: string;
  try {
    command = (options.powershellPath ?? (() => resolveWindowsPowerShellPath()))();
  } catch {
    changed(null);
    return () => undefined;
  }

  const host = options.spawnProcess
    ? options.spawnProcess(command, [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        WINDOWS_WATCH_SELECTION_SCRIPT,
      ])
    : NodeChildProcess.spawn(
        command,
        ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_WATCH_SELECTION_SCRIPT],
        {
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        },
      );

  const lines = NodeReadline.createInterface({ input: host.stdout });
  const lastInput = Buffer.alloc(8);
  lastInput.writeUInt32LE(8, 0);
  let pending = false;
  let closed = false;
  let target = "";
  let stamp = -1;

  const timer = setInterval(() => {
    if (closed || pending || api.button(1) < 0 || !api.input(lastInput)) return;
    const windowHandle = String(api.foreground());
    const inputTime = lastInput.readUInt32LE(4);
    if (stamp === inputTime && target === windowHandle) return;
    stamp = inputTime;
    target = windowHandle;
    pending = true;
    try {
      host.stdin.write("check\n");
    } catch {
      close();
    }
  }, options.intervalMs ?? 200);
  timer.unref?.();

  lines.on("line", (line) => {
    pending = false;
    if (closed) return;
    if (String(api.foreground()) !== target) {
      changed(null);
      return;
    }
    changed(parseWindowsAnchorLine(line.trim(), target, options.screen));
  });

  function close(): void {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    lines.close();
    try {
      host.stdin.end();
    } catch {}
    if (host.exitCode === null) {
      try {
        host.kill();
      } catch {}
    }
    changed(null);
  }

  host.once("error", close);
  host.once("exit", close);
  host.stdin.on("error", close);
  return close;
}

export interface LinuxX11Api {
  readonly openDisplay: (name: string | null) => unknown;
  readonly closeDisplay: (display: unknown) => number;
  readonly defaultRootWindow: (display: unknown) => number;
  readonly getSelectionOwner: (display: unknown, atom: number) => number;
  readonly getInputFocus: (display: unknown, focusOut: [number], revertOut: [number]) => number;
  readonly queryPointer: (
    display: unknown,
    root: number,
    rootRet: [number],
    childRet: [number],
    rx: [number],
    ry: [number],
    wx: [number],
    wy: [number],
    maskRet: [number],
  ) => number;
  readonly pending: (display: unknown) => number;
  readonly nextEvent: (display: unknown, eventBuffer: Buffer) => number;
  readonly queryXFixes: (
    display: unknown,
    eventBaseOut: [number],
    errorBaseOut: [number],
  ) => number;
  readonly selectSelectionInput: (
    display: unknown,
    root: number,
    selectionAtom: number,
    eventMask: number,
  ) => void;
  readonly longSize: number;
}

function loadLinuxX11Api(loadKoffi: () => KoffiLike | null = defaultLoadKoffi): LinuxX11Api | null {
  const koffi = loadKoffi();
  if (!koffi) return null;
  try {
    const x = koffi.load("libX11.so.6");
    const fixes = koffi.load("libXfixes.so.3");
    return {
      openDisplay: x.func("void *XOpenDisplay(const char *)") as LinuxX11Api["openDisplay"],
      closeDisplay: x.func("int XCloseDisplay(void *)") as LinuxX11Api["closeDisplay"],
      defaultRootWindow: x.func(
        "unsigned long XDefaultRootWindow(void *)",
      ) as LinuxX11Api["defaultRootWindow"],
      getSelectionOwner: x.func(
        "unsigned long XGetSelectionOwner(void *, unsigned long)",
      ) as LinuxX11Api["getSelectionOwner"],
      getInputFocus: x.func(
        "int XGetInputFocus(void *, _Out_ unsigned long *, _Out_ int *)",
      ) as LinuxX11Api["getInputFocus"],
      queryPointer: x.func(
        "int XQueryPointer(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ unsigned int *)",
      ) as LinuxX11Api["queryPointer"],
      pending: x.func("int XPending(void *)") as LinuxX11Api["pending"],
      nextEvent: x.func("int XNextEvent(void *, void *)") as LinuxX11Api["nextEvent"],
      queryXFixes: fixes.func(
        "int XFixesQueryExtension(void *, _Out_ int *, _Out_ int *)",
      ) as LinuxX11Api["queryXFixes"],
      selectSelectionInput: fixes.func(
        "void XFixesSelectSelectionInput(void *, unsigned long, unsigned long, unsigned long)",
      ) as LinuxX11Api["selectSelectionInput"],
      longSize: koffi.sizeof("long"),
    };
  } catch {
    return null;
  }
}

export interface WaylandWatchProcessLike {
  readonly stdout: NodeJS.ReadableStream;
  readonly exitCode: number | null;
  readonly kill: () => boolean;
  readonly once: (event: string, listener: () => void) => unknown;
}

function watchWaylandPrimarySelection(
  options: {
    readonly hasPrimaryText: () => Promise<boolean>;
    readonly spawnWaylandWatch?: (
      command: string,
      args: readonly string[],
    ) => WaylandWatchProcessLike;
  },
  changed: (anchor: OsSelectionAnchor | null) => void,
): (() => void) | null {
  try {
    const child = options.spawnWaylandWatch
      ? options.spawnWaylandWatch("wl-paste", [
          "--primary",
          "--no-newline",
          "--watch",
          "printf",
          "changed\\n",
        ])
      : NodeChildProcess.spawn(
          "wl-paste",
          ["--primary", "--no-newline", "--watch", "printf", "changed\\n"],
          { stdio: ["ignore", "pipe", "ignore"] },
        );

    const lines = NodeReadline.createInterface({ input: child.stdout });
    let closed = false;
    let revision = 0;

    lines.on("line", () => {
      if (closed) return;
      const generation = ++revision;
      const current = () => !closed && generation === revision;
      void options.hasPrimaryText().then(
        (hasText) => {
          if (!current()) return;
          changed(hasText ? { key: `wl:${generation}`, bounds: null, current } : null);
        },
        () => undefined,
      );
    });

    const close = () => {
      if (closed) return;
      closed = true;
      lines.close();
      if (child.exitCode === null) {
        try {
          child.kill();
        } catch {}
      }
      changed(null);
    };

    child.once("error", close);
    child.once("exit", close);
    return close;
  } catch {
    return null;
  }
}

export function watchLinuxSelection(
  options: {
    readonly hasPrimaryText: () => Promise<boolean>;
    readonly loadX11Api?: () => LinuxX11Api | null;
    readonly spawnWaylandWatch?: (
      command: string,
      args: readonly string[],
    ) => WaylandWatchProcessLike;
    readonly env?: NodeJS.ProcessEnv;
    readonly intervalMs?: number;
  },
  changed: (anchor: OsSelectionAnchor | null) => void,
): () => void {
  const env = options.env ?? process.env;
  const x11 = (options.loadX11Api ?? (() => loadLinuxX11Api()))();
  if (x11) {
    const display = x11.openDisplay(null);
    if (display) {
      const eventBase: [number] = [0];
      if (x11.queryXFixes(display, eventBase, [0])) {
        const root = x11.defaultRootWindow(display);
        x11.selectSelectionInput(display, root, X11_PRIMARY_ATOM, X11_SELECTION_EVENTS);
        const eventBuffer = Buffer.alloc(24 * x11.longSize);
        const focusedWindow = () => {
          const active: [number] = [0];
          x11.getInputFocus(display, active, [0]);
          return active[0];
        };

        let closed = false;
        let revision = 0;
        let waiting = false;
        let visible: OsSelectionAnchor | null = null;

        const timer = setInterval(() => {
          if (closed) return;
          while (x11.pending(display)) {
            x11.nextEvent(display, eventBuffer);
            if (eventBuffer.readInt32LE(0) !== eventBase[0]) continue;
            revision += 1;
            waiting = true;
          }
          if (visible && visible.current && !visible.current()) {
            visible = null;
            changed(null);
          }
          if (!waiting) return;
          const mask: [number] = [0];
          x11.queryPointer(display, root, [0], [0], [0], [0], [0], [0], mask);
          if ((mask[0] ?? 0) & X11_BUTTON_ONE) return;
          waiting = false;
          const ownerWindow = x11.getSelectionOwner(display, X11_PRIMARY_ATOM);
          if (!ownerWindow) return;
          const generation = revision;
          const activeWindow = focusedWindow();
          const current = () =>
            !closed &&
            generation === revision &&
            !x11.pending(display) &&
            activeWindow === focusedWindow() &&
            x11.getSelectionOwner(display, X11_PRIMARY_ATOM) === ownerWindow;
          void options.hasPrimaryText().then(
            (hasText) => {
              if (!hasText || !current()) return;
              visible = { key: `x11:${generation}`, bounds: null, current };
              changed(visible);
            },
            () => undefined,
          );
        }, options.intervalMs ?? 150);
        timer.unref?.();

        return () => {
          if (closed) return;
          closed = true;
          clearInterval(timer);
          try {
            x11.closeDisplay(display);
          } catch {}
        };
      }
      try {
        x11.closeDisplay(display);
      } catch {}
    }
  }

  // Event-driven Wayland fallback (zero polling) when WAYLAND_DISPLAY is active.
  if (env.WAYLAND_DISPLAY?.trim()) {
    const stopWayland = watchWaylandPrimarySelection(options, changed);
    if (stopWayland) return stopWayland;
  }

  changed(null);
  return () => undefined;
}

function execCommandStdout(
  command: string,
  args: readonly string[],
  signal?: AbortSignal,
  extraOptions?: { readonly windowsHide?: boolean; readonly env?: NodeJS.ProcessEnv },
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = NodeChildProcess.execFile(
      command,
      [...args],
      {
        timeout: CLI_EXEC_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
        signal,
        ...(extraOptions?.windowsHide ? { windowsHide: true } : {}),
        ...(extraOptions?.env ? { env: extraOptions.env } : {}),
      },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
    const onAbort = () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      resolve(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("exit", () => {
      signal?.removeEventListener("abort", onAbort);
    });
  });
}

export async function readLinuxPrimarySelection(
  signal?: AbortSignal,
  options?: {
    readonly execFileStdout?: (
      command: string,
      args: readonly string[],
      signal?: AbortSignal,
    ) => Promise<string | null>;
  },
): Promise<string> {
  if (signal?.aborted) return "";
  const run = options?.execFileStdout ?? ((cmd, args, sig) => execCommandStdout(cmd, args, sig));
  const wl = (await run("wl-paste", ["--primary", "--no-newline"], signal))?.trim() ?? "";
  if (wl.length > 0 || signal?.aborted) return wl;
  const xclip = (await run("xclip", ["-o", "-selection", "primary"], signal))?.trim() ?? "";
  if (xclip.length > 0 || signal?.aborted) return xclip;
  return (await run("xsel", ["-o", "-p"], signal))?.trim() ?? "";
}

export interface SelectedTextWatchOptions {
  readonly platform: NodeJS.Platform;
  readonly hasAccessibility: (prompt: boolean) => boolean;
  readonly hasPrimaryText: () => Promise<boolean>;
  readonly screen: Pick<Electron.Screen, "screenToDipRect">;
  readonly macReader?: MacSelectionReader | null;
  readonly loadWindowsWindowApi?: () => WindowsWindowApi | null;
  readonly loadLinuxX11Api?: () => LinuxX11Api | null;
  readonly env?: NodeJS.ProcessEnv;
}

export function watchSelectedText(
  options: SelectedTextWatchOptions,
  changed: (anchor: OsSelectionAnchor | null) => void,
): () => void {
  try {
    if (options.platform === "darwin") {
      return watchMacSelection(
        {
          hasAccessibility: options.hasAccessibility,
          ...(options.macReader !== undefined ? { reader: options.macReader } : {}),
        },
        changed,
      );
    }
    if (options.platform === "win32") {
      return watchWindowsSelection(
        {
          screen: options.screen,
          ...(options.loadWindowsWindowApi ? { loadWindowApi: options.loadWindowsWindowApi } : {}),
        },
        changed,
      );
    }
    if (options.platform === "linux") {
      return watchLinuxSelection(
        {
          hasPrimaryText: options.hasPrimaryText,
          ...(options.loadLinuxX11Api ? { loadX11Api: options.loadLinuxX11Api } : {}),
          ...(options.env ? { env: options.env } : {}),
        },
        changed,
      );
    }
  } catch {
    changed(null);
  }
  return () => undefined;
}
