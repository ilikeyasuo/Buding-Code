// oxlint-disable effecttsgo/node-builtin-import -- Hyprland IPC communicates over local Unix domain sockets.
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { BrowserWindow, Display, Rectangle, Screen } from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logWarning } = makeComponentLogger("linux-hyprland-overlay");

const REQUEST_TIMEOUT = "2 seconds";
const SIZE_TOLERANCE = 2;
const OPEN_WINDOW_EVENT = "openwindow>>";
const HYPRLAND_ADDRESS = /^0x[0-9a-f]+$/;
const CLASSIC_CONFIG_ANSWER = "Invalid dispatcher";
const RESERVED_AREA_EVENTS = [
  "openlayer>>",
  "closelayer>>",
  "monitoradded",
  "monitorremoved",
  "configreloaded>>",
];
const ASPECT_RATIO_TOLERANCE = 0.02;
const oneAtATime = Semaphore.makeUnsafe(1);

class HyprlandRequestFailure extends Schema.TaggedError<HyprlandRequestFailure>()(
  "HyprlandRequestFailure",
  { cause: Schema.Defect() },
) {}

const HyprlandClient = Schema.Struct({
  address: Schema.String,
  pid: Schema.Number,
  xwayland: Schema.Boolean,
  pinned: Schema.Boolean,
  size: Schema.Tuple([Schema.Number, Schema.Number]),
});
type HyprlandClient = typeof HyprlandClient.Type;

const decodeClients = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(HyprlandClient)),
);

const HyprlandMonitor = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  scale: Schema.Number,
  transform: Schema.Number,
  reserved: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
});
export type HyprlandMonitor = typeof HyprlandMonitor.Type;

const decodeMonitors = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(HyprlandMonitor)),
);

export type OverlayScreen = Pick<
  Screen,
  "getAllDisplays" | "getPrimaryDisplay" | "getDisplayMatching" | "getCursorScreenPoint"
>;

export function hyprlandDirectory(environment: NodeJS.ProcessEnv): string | null {
  const signature = environment.HYPRLAND_INSTANCE_SIGNATURE?.trim();
  const runtimeDirectory = environment.XDG_RUNTIME_DIR?.trim();
  if (!signature || !runtimeDirectory || signature.includes("/")) return null;
  return NodePath.join(runtimeDirectory, "hypr", signature);
}

function request(
  directory: string,
  command: string,
): Effect.Effect<string, HyprlandRequestFailure> {
  return Effect.callback<string, HyprlandRequestFailure>((resume) => {
    const chunks: Buffer[] = [];
    let finished = false;
    const finish = (result: Effect.Effect<string, HyprlandRequestFailure>) => {
      if (finished) return;
      finished = true;
      resume(result);
    };
    const socket = NodeNet.createConnection(NodePath.join(directory, ".socket.sock"), () =>
      socket.end(command),
    );
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", (cause) => finish(Effect.fail(new HyprlandRequestFailure({ cause }))));
    socket.on("close", () => finish(Effect.succeed(Buffer.concat(chunks).toString("utf8"))));
    return Effect.sync(() => {
      finished = true;
      socket.destroy();
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_TIMEOUT,
      orElse: () =>
        Effect.fail(new HyprlandRequestFailure({ cause: new Error("Hyprland did not answer.") })),
    }),
  );
}

function sameSize(client: HyprlandClient, window: BrowserWindow): boolean {
  const bounds = window.getBounds();
  return (
    Math.abs(client.size[0] - bounds.width) <= SIZE_TOLERANCE &&
    Math.abs(client.size[1] - bounds.height) <= SIZE_TOLERANCE
  );
}

function luaPropCommand(target: string, prop: string): string {
  return `dispatch hl.dsp.window.set_prop({ prop = "${prop}", value = "1", window = "${target}" })`;
}

function classicCommands(client: HyprlandClient, target: string): string[] {
  return [
    ...(client.pinned ? [] : [`dispatch pin ${target}`]),
    `dispatch setprop ${target} no_blur 1`,
    `dispatch setprop ${target} no_shadow 1`,
  ];
}

function accepted(answer: string): boolean {
  return answer.startsWith("ok");
}

const keepOverlayClient = Effect.fn("LinuxHyprlandOverlay.keepOverlayClient")(function* (
  directory: string,
  address: string,
  window: BrowserWindow,
) {
  const clients = decodeClients(yield* request(directory, "j/clients"));
  if (Option.isNone(clients) || window.isDestroyed()) return;
  const client = clients.value.find(
    (candidate) =>
      candidate.address === address &&
      candidate.pid === process.pid &&
      candidate.xwayland &&
      sameSize(candidate, window),
  );
  if (!client || !HYPRLAND_ADDRESS.test(client.address)) return;
  const target = `address:${client.address}`;
  const luaPin = `dispatch hl.dsp.window.pin({ action = "on", window = "${target}" })`;
  const luaPinAnswer = (yield* request(directory, luaPin)).trim();
  const classicConfig = luaPinAnswer === CLASSIC_CONFIG_ANSWER;
  if (!classicConfig && !accepted(luaPinAnswer)) {
    yield* logWarning(`Hyprland refused "${luaPin}"`, { answer: luaPinAnswer });
  }
  const commands = classicConfig
    ? classicCommands(client, target)
    : [luaPropCommand(target, "no_blur"), luaPropCommand(target, "no_shadow")];
  for (const command of commands) {
    const answer = (yield* request(directory, command)).trim();
    if (!accepted(answer)) {
      yield* logWarning(`Hyprland refused "${command}"`, { answer });
    }
  }
});

function listenToHyprlandEvents(
  directory: string,
  onEvent: (line: string) => void,
): NodeNet.Socket {
  let pending = "";
  const events = NodeNet.createConnection(NodePath.join(directory, ".socket2.sock"));
  events.on("error", (error) => {
    Effect.runFork(
      logWarning("Could not read Hyprland window events", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  });
  events.on("data", (chunk: Buffer) => {
    const lines = (pending + chunk.toString("utf8")).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) onEvent(line);
  });
  return events;
}

export function keepOverlayOnAllHyprlandWorkspaces(
  window: BrowserWindow,
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  const directory = hyprlandDirectory(environment);
  if (platform !== "linux" || !directory) return;
  const events = listenToHyprlandEvents(directory, (line) => {
    if (!line.startsWith(OPEN_WINDOW_EVENT)) return;
    const address = `0x${line.slice(OPEN_WINDOW_EVENT.length).split(",", 1)[0]}`;
    Effect.runFork(
      keepOverlayClient(directory, address, window).pipe(
        oneAtATime.withPermits(1),
        Effect.catch((error) =>
          logWarning("Could not keep overlay on all Hyprland workspaces", {
            cause: String(error.cause),
          }),
        ),
      ),
    );
  });
  window.once("closed", () => events.destroy());
}

function logicalSize(monitor: HyprlandMonitor): {
  readonly width: number;
  readonly height: number;
} {
  const rotated = monitor.transform % 2 === 1;
  return {
    width: (rotated ? monitor.height : monitor.width) / monitor.scale,
    height: (rotated ? monitor.width : monitor.height) / monitor.scale,
  };
}

export function reservedWorkArea(
  display: Pick<Display, "bounds">,
  monitor: HyprlandMonitor,
): Rectangle | null {
  const size = logicalSize(monitor);
  const { bounds } = display;
  if (size.width <= 0 || size.height <= 0 || bounds.width <= 0 || bounds.height <= 0) return null;
  if (Math.abs(bounds.width / bounds.height - size.width / size.height) > ASPECT_RATIO_TOLERANCE) {
    return null;
  }
  const xScale = bounds.width / size.width;
  const yScale = bounds.height / size.height;
  const [left, top, right, bottom] = monitor.reserved;
  const x = Math.round(bounds.x + left * xScale);
  const y = Math.round(bounds.y + top * yScale);
  const endX = Math.round(bounds.x + bounds.width - right * xScale);
  const endY = Math.round(bounds.y + bounds.height - bottom * yScale);
  return endX > x && endY > y ? { x, y, width: endX - x, height: endY - y } : null;
}

function byPosition(
  first: { readonly x: number; readonly y: number },
  second: { readonly x: number; readonly y: number },
): number {
  return first.x - second.x || first.y - second.y;
}

export class HyprlandWorkAreas {
  readonly #directory: string;
  readonly #listeners = new Set<() => void>();
  readonly #oneRead = Semaphore.makeUnsafe(1);
  #monitors: readonly HyprlandMonitor[] = [];
  #events: NodeNet.Socket | null = null;

  constructor(directory: string) {
    this.#directory = directory;
  }

  start(): void {
    if (this.#events) return;
    this.#events = listenToHyprlandEvents(this.#directory, (line) => {
      if (RESERVED_AREA_EVENTS.some((event) => line.startsWith(event))) this.refresh();
    });
    this.refresh();
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
    if (this.#monitors.length > 0) listener();
  }

  screen(screen: OverlayScreen): OverlayScreen {
    const displays = () => this.#withReservedAreas(screen.getAllDisplays());
    const current = (display: Display) =>
      displays().find((candidate) => candidate.id === display.id) ?? display;
    return {
      getAllDisplays: displays,
      getPrimaryDisplay: () => current(screen.getPrimaryDisplay()),
      getDisplayMatching: (rectangle) => current(screen.getDisplayMatching(rectangle)),
      getCursorScreenPoint: () => screen.getCursorScreenPoint(),
    };
  }

  applyMonitors(monitors: readonly HyprlandMonitor[]): void {
    if (NodeUtil.isDeepStrictEqual(monitors, this.#monitors)) return;
    this.#monitors = monitors;
    for (const listener of this.#listeners) listener();
  }

  dispose(): void {
    this.#listeners.clear();
    this.#events?.destroy();
    this.#events = null;
  }

  #withReservedAreas(displays: Display[]): Display[] {
    if (this.#monitors.length !== displays.length) return displays;
    const monitors = [...this.#monitors].toSorted(byPosition);
    const ordered = [...displays].toSorted((first, second) =>
      byPosition(first.bounds, second.bounds),
    );
    const workAreas = new Map(
      ordered.map((display, index) => {
        const monitor = monitors[index];
        return [display.id, monitor ? reservedWorkArea(display, monitor) : null];
      }),
    );
    return displays.map((display) => {
      const workArea = workAreas.get(display.id);
      return workArea && !NodeUtil.isDeepStrictEqual(workArea, display.workArea)
        ? { ...display, workArea }
        : display;
    });
  }

  #keep(answer: string): void {
    const monitors = decodeMonitors(answer);
    if (Option.isNone(monitors)) return;
    this.applyMonitors(monitors.value);
  }

  refresh(): void {
    Effect.runFork(
      request(this.#directory, "j/monitors").pipe(
        Effect.map((answer) => this.#keep(answer)),
        this.#oneRead.withPermits(1),
        Effect.catch((error) =>
          logWarning("Could not read Hyprland monitors", { cause: String(error.cause) }),
        ),
      ),
    );
  }
}

export function watchHyprlandWorkAreas(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): HyprlandWorkAreas | null {
  const directory = hyprlandDirectory(environment);
  if (platform !== "linux" || !directory) return null;
  const workAreas = new HyprlandWorkAreas(directory);
  workAreas.start();
  return workAreas;
}
