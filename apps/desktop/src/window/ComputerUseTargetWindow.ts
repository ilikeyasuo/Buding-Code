import type * as Electron from "electron";

export const MINIMUM_TARGET_SIZE = 120;
export const DRIVER_OVERLAY_APP = "cua-driver";
const LIVE_SESSION_IDLE_SECONDS = 60;
const HIGHLIGHT_OWNER_SHORT_ID = "highlight";

export const COMPUTER_USE_ACTION_MAX_AGE_MS = 60_000;
export const COMPUTER_USE_CURSOR_MAX_AGE_MS = 15_000;
export const COMPUTER_USE_HIGHLIGHT_LIMIT = 8;

export interface ObservedAction {
  readonly tool: string;
  readonly pid: number | null;
  readonly windowId: number | null;
  readonly at: number;
}

export interface ObservedPointer {
  readonly tool: string;
  readonly x: number;
  readonly y: number;
  readonly windowId: number | null;
  readonly screenshotWidth: number | null;
  readonly at: number;
}

export interface ComputerUseCursorPoint {
  readonly x: number;
  readonly y: number;
  readonly pressedAt?: number;
}

export interface ComputerUseAgentSession {
  readonly agentId: string;
  readonly agentName?: string | null;
  readonly lastCallAt: number;
  readonly action: ObservedAction | null;
  readonly pointer: ObservedPointer | null;
}

export interface DriverWindow {
  readonly windowId: number;
  readonly pid: number;
  readonly appName: string;
  readonly title: string;
  readonly bounds: Electron.Rectangle;
  /** Higher zIndex means closer to the user (frontmost has the largest zIndex). */
  readonly zIndex: number;
  readonly onScreen: boolean;
  readonly onCurrentSpace: boolean;
}

export interface ComputerUseHighlightTarget {
  readonly windowId: number;
  readonly title: string;
  readonly bounds: Electron.Rectangle;
  readonly covered: readonly Electron.Rectangle[];
}

export interface LiveSession {
  readonly idleSeconds: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function liveSession(
  payload: unknown,
  maxIdleSeconds = LIVE_SESSION_IDLE_SECONDS,
): LiveSession | null {
  const limit = Math.min(maxIdleSeconds, LIVE_SESSION_IDLE_SECONDS);
  if (!isRecord(payload) || !Array.isArray(payload.sessions)) return null;
  let busiest: LiveSession | null = null;
  for (const entry of payload.sessions) {
    if (!isRecord(entry)) continue;
    if (entry.client_kind === "cli" || entry.owner_short_id === HIGHLIGHT_OWNER_SHORT_ID) continue;
    if (entry.state !== "active") continue;
    const idle = entry.idle_seconds;
    const idleSeconds = typeof idle === "number" ? idle : 0;
    if (idleSeconds > limit) continue;
    if (!busiest || idleSeconds < busiest.idleSeconds) busiest = { idleSeconds };
  }
  return busiest;
}

export interface TargetChoice {
  readonly windows: unknown;
  readonly session: LiveSession | null;
  readonly action: ObservedAction | null;
  readonly ownPid: number;
  readonly ownCoveringWindowIds?: ReadonlySet<number>;
  readonly previous: ComputerUseHighlightTarget | null;
  readonly pointer?: ObservedPointer | null;
  readonly toDesktop?: (bounds: Electron.Rectangle) => Electron.Rectangle;
}

export interface AgentHighlight {
  readonly agentId: string;
  readonly target: ComputerUseHighlightTarget;
  readonly pointer: ComputerUseCursorPoint | null;
}

export interface TargetsChoice {
  readonly windows: unknown;
  readonly sessions: readonly ComputerUseAgentSession[];
  readonly ownPid: number;
  readonly ownCoveringWindowIds?: ReadonlySet<number>;
  readonly previous: ReadonlyMap<string, ComputerUseHighlightTarget>;
  readonly toDesktop?: (bounds: Electron.Rectangle) => Electron.Rectangle;
  readonly now: number;
}

interface WindowView {
  readonly all: readonly DriverWindow[];
  readonly plain: readonly DriverWindow[];
  readonly visible: readonly DriverWindow[];
  readonly candidates: readonly DriverWindow[];
}

function windowView(
  payload: unknown,
  ownPid: number,
  ownCoveringWindowIds: ReadonlySet<number> = new Set(),
  toDesktop?: (bounds: Electron.Rectangle) => Electron.Rectangle,
): WindowView {
  const all = readWindows(payload);
  return windowViewFromList(all, ownPid, ownCoveringWindowIds, toDesktop);
}

function windowViewFromList(
  all: readonly DriverWindow[],
  ownPid: number,
  ownCoveringWindowIds: ReadonlySet<number> = new Set(),
  toDesktop?: (bounds: Electron.Rectangle) => Electron.Rectangle,
): WindowView {
  const plain = visibleWindows(all, ownPid, ownCoveringWindowIds);
  const visible = toDesktop
    ? plain.map((window) => ({ ...window, bounds: toDesktop(window.bounds) }))
    : plain;
  return { all, plain, visible, candidates: workableWindows(visible, ownPid) };
}

const MOVE_ONLY_TOOLS = new Set(["move_cursor", "scroll"]);

export function pointerOnDesktop(
  pointer: ObservedPointer,
  windows: unknown,
): ComputerUseCursorPoint | null {
  return pointerIn(pointer, readWindows(windows));
}

function pointerIn(
  pointer: ObservedPointer,
  windows: readonly DriverWindow[],
): ComputerUseCursorPoint | null {
  const press = MOVE_ONLY_TOOLS.has(pointer.tool) ? {} : { pressedAt: pointer.at };
  if (pointer.windowId === null || pointer.screenshotWidth === null) {
    return { x: pointer.x, y: pointer.y, ...press };
  }
  const window = windows.find((entry) => entry.windowId === pointer.windowId);
  if (!window) return null;
  const scale = window.bounds.width / pointer.screenshotWidth;
  return {
    x: window.bounds.x + pointer.x * scale,
    y: window.bounds.y + pointer.y * scale,
    ...press,
  };
}

export function chooseTarget({
  windows,
  session,
  action,
  ownPid,
  ownCoveringWindowIds,
  previous,
  pointer,
  toDesktop,
}: TargetChoice): ComputerUseHighlightTarget | null {
  if (!session) return null;
  return targetIn(
    windowView(windows, ownPid, ownCoveringWindowIds, toDesktop),
    action,
    previous,
    pointer,
  );
}

export function chooseTargets({
  windows,
  sessions,
  ownPid,
  ownCoveringWindowIds,
  previous,
  toDesktop,
  now,
}: TargetsChoice): AgentHighlight[] {
  const recent = (at: number, maxAge: number) => now - at <= maxAge;
  const live = sessions
    .filter((session) => recent(session.lastCallAt, COMPUTER_USE_ACTION_MAX_AGE_MS))
    .toSorted((left, right) => right.lastCallAt - left.lastCallAt);
  if (live.length === 0) return [];
  const view = windowView(windows, ownPid, ownCoveringWindowIds, toDesktop);
  const highlights: AgentHighlight[] = [];
  for (const session of live) {
    if (highlights.length >= COMPUTER_USE_HIGHLIGHT_LIMIT) break;
    const action =
      session.action && recent(session.action.at, COMPUTER_USE_ACTION_MAX_AGE_MS)
        ? session.action
        : null;
    const pointer =
      session.pointer && recent(session.pointer.at, COMPUTER_USE_ACTION_MAX_AGE_MS)
        ? session.pointer
        : null;
    const target = targetIn(view, action, previous.get(session.agentId) ?? null, pointer);
    if (!target) continue;
    const cursor =
      pointer && recent(pointer.at, COMPUTER_USE_CURSOR_MAX_AGE_MS)
        ? pointerIn(pointer, view.all)
        : null;
    highlights.push({ agentId: session.agentId, target, pointer: cursor });
  }
  return highlights;
}

/**
 * Resolve a live target window for an app label, following the previously tracked
 * window as it moves/resizes and switching to the frontmost matching window when focus
 * moves to another window of the target app or the previous window closes.
 */
export function chooseAppTargetWindow(options: {
  readonly windows: readonly DriverWindow[];
  readonly targetApp: string;
  readonly ownPid: number;
  readonly ownCoveringWindowIds?: ReadonlySet<number>;
  readonly previous: ComputerUseHighlightTarget | null;
  readonly action?: ObservedAction | null;
  readonly pointer?: ObservedPointer | null;
  readonly toDesktop?: (bounds: Electron.Rectangle) => Electron.Rectangle;
}): ComputerUseHighlightTarget | null {
  const view = windowViewFromList(
    options.windows,
    options.ownPid,
    options.ownCoveringWindowIds,
    options.toDesktop,
  );

  // Prefer explicit action/pointer resolution when present.
  if (options.action || options.pointer) {
    const tracked = targetIn(view, options.action ?? null, options.previous, options.pointer);
    if (tracked) return tracked;
  }

  const lowerLabel = options.targetApp.trim().toLowerCase();
  if (!lowerLabel) {
    const held = options.previous
      ? view.candidates.find((window) => window.windowId === options.previous?.windowId)
      : undefined;
    return held ? asTarget(held, view.visible) : null;
  }

  const matching = view.candidates.filter(
    (window) =>
      window.appName.toLowerCase() === lowerLabel ||
      window.appName.toLowerCase().includes(lowerLabel) ||
      window.title.toLowerCase().includes(lowerLabel),
  );
  if (matching.length === 0) return null;

  const frontmostMatch = frontWindow(matching);
  const frontmostOverall = frontWindow(view.candidates);

  // If another window of the target app is now actively focused in front, follow focus to it.
  if (frontmostMatch && frontmostOverall && frontmostMatch.windowId === frontmostOverall.windowId) {
    return asTarget(frontmostMatch, view.visible);
  }

  // Otherwise keep following the previously tracked window across moves/resizes even if covered.
  const held = options.previous
    ? matching.find((window) => window.windowId === options.previous?.windowId)
    : undefined;
  if (held) return asTarget(held, view.visible);

  return frontmostMatch ? asTarget(frontmostMatch, view.visible) : null;
}

function targetIn(
  view: WindowView,
  action: ObservedAction | null,
  previous: ComputerUseHighlightTarget | null,
  pointer: ObservedPointer | null | undefined,
): ComputerUseHighlightTarget | null {
  const named = desktopPointAction(view.plain, pointer, action) ?? action;
  const acted = actedWindow(view.candidates, named, previous);
  if (acted) return asTarget(acted, view.visible);
  if (named) return null;
  const held = previous
    ? view.candidates.find((window) => window.windowId === previous.windowId)
    : undefined;
  return held ? asTarget(held, view.visible) : null;
}

function desktopPointAction(
  plain: readonly DriverWindow[],
  pointer: ObservedPointer | null | undefined,
  action: ObservedAction | null,
): ObservedAction | null {
  if (!pointer || pointer.windowId !== null || (action && action.at > pointer.at)) return null;
  const under = frontWindow(
    plain.filter((window) => contains(window.bounds, pointer.x, pointer.y)),
  );
  return {
    tool: pointer.tool,
    pid: under?.pid ?? null,
    windowId: under?.windowId ?? null,
    at: pointer.at,
  };
}

function contains(bounds: Electron.Rectangle, x: number, y: number): boolean {
  return (
    x >= bounds.x && y >= bounds.y && x < bounds.x + bounds.width && y < bounds.y + bounds.height
  );
}

function actedWindow(
  candidates: readonly DriverWindow[],
  action: ObservedAction | null,
  previous: ComputerUseHighlightTarget | null,
): DriverWindow | null {
  if (!action) return null;
  const exact = candidates.find((window) => window.windowId === action.windowId);
  if (exact) return exact;
  if (action.pid === null) return null;
  const owned = candidates.filter((window) => window.pid === action.pid);
  if (owned.length === 1) return owned[0] ?? null;
  return owned.find((window) => window.windowId === previous?.windowId) ?? null;
}

function asTarget(
  window: DriverWindow,
  visible: readonly DriverWindow[],
): ComputerUseHighlightTarget {
  return {
    windowId: window.windowId,
    title: window.title || window.appName,
    bounds: window.bounds,
    covered: coveredAreas(window, visible),
  };
}

export function coveredAreas(
  window: Pick<DriverWindow, "windowId" | "bounds" | "zIndex">,
  visible: readonly DriverWindow[],
): Electron.Rectangle[] {
  const covers: Electron.Rectangle[] = [];
  for (const other of visible) {
    if (other.windowId === window.windowId || other.zIndex <= window.zIndex) continue;
    const shared = intersection(other.bounds, window.bounds);
    if (shared) covers.push(shared);
  }
  return withoutOverlap(covers);
}

function intersection(
  left: Electron.Rectangle,
  right: Electron.Rectangle,
): Electron.Rectangle | null {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const width = Math.min(left.x + left.width, right.x + right.width) - x;
  const height = Math.min(left.y + left.height, right.y + right.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function withoutOverlap(rectangles: readonly Electron.Rectangle[]): Electron.Rectangle[] {
  if (rectangles.length < 2) return [...rectangles];
  const edges = [
    ...new Set(rectangles.flatMap((rectangle) => [rectangle.x, rectangle.x + rectangle.width])),
  ].toSorted((left, right) => left - right);
  const parts: Electron.Rectangle[] = [];
  for (let index = 0; index + 1 < edges.length; index += 1) {
    const left = edges[index];
    const right = edges[index + 1];
    if (left === undefined || right === undefined || right <= left) continue;
    const spans = rectangles
      .filter((rectangle) => rectangle.x <= left && rectangle.x + rectangle.width >= right)
      .map((rectangle) => ({ top: rectangle.y, bottom: rectangle.y + rectangle.height }))
      .toSorted((one, other) => one.top - other.top);
    let open: { top: number; bottom: number } | null = null;
    for (const span of spans) {
      if (open && span.top <= open.bottom) {
        open.bottom = Math.max(open.bottom, span.bottom);
        continue;
      }
      if (open) {
        parts.push({ x: left, y: open.top, width: right - left, height: open.bottom - open.top });
      }
      open = { ...span };
    }
    if (open) {
      parts.push({ x: left, y: open.top, width: right - left, height: open.bottom - open.top });
    }
  }
  return parts;
}

function frontWindow(candidates: readonly DriverWindow[]): DriverWindow | null {
  let best: DriverWindow | null = null;
  for (const window of candidates) {
    if (!best || window.zIndex > best.zIndex) best = window;
  }
  return best;
}

function visibleWindows(
  windows: readonly DriverWindow[],
  ownPid: number,
  ownCoveringWindowIds: ReadonlySet<number>,
): DriverWindow[] {
  return windows.filter(
    (window) =>
      (window.pid !== ownPid || ownCoveringWindowIds.has(window.windowId)) &&
      window.appName !== DRIVER_OVERLAY_APP &&
      window.onScreen,
  );
}

function workableWindows(visible: readonly DriverWindow[], ownPid: number): DriverWindow[] {
  return visible.filter(
    (window) =>
      window.pid !== ownPid &&
      window.onCurrentSpace &&
      window.bounds.width >= MINIMUM_TARGET_SIZE &&
      window.bounds.height >= MINIMUM_TARGET_SIZE,
  );
}

export function readWindows(payload: unknown): DriverWindow[] {
  if (!isRecord(payload) || !Array.isArray(payload.windows)) return [];
  const windows: DriverWindow[] = [];
  for (const entry of payload.windows) {
    if (!isRecord(entry)) continue;
    const bounds = readBounds(entry.bounds);
    const windowId = entry.window_id;
    const pid = entry.pid;
    const zIndex = entry.z_index;
    if (
      !bounds ||
      typeof windowId !== "number" ||
      typeof pid !== "number" ||
      typeof zIndex !== "number"
    ) {
      continue;
    }
    windows.push({
      windowId,
      pid,
      appName: typeof entry.app_name === "string" ? entry.app_name : "",
      title: typeof entry.title === "string" ? entry.title : "",
      bounds,
      zIndex,
      onScreen: entry.is_on_screen !== false,
      onCurrentSpace: entry.on_current_space !== false,
    });
  }
  return windows;
}

function readBounds(value: unknown): Electron.Rectangle | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    return null;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}
