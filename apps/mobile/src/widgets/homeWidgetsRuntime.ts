import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, HomeWidgetId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react-native";
import { Platform } from "react-native";

import type { MessageResolver } from "../i18n/messages";
import { appScheme } from "../lib/appScheme";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import {
  applyLocalHomeWidgetEdits,
  HomeWidgetCache,
  HomeWidgetEdits,
  homeWidgetPayloadWidgets,
  homeWidgetText,
  mergeHomeWidgetCache,
  unsyncedHomeWidgetEdits,
  type EnvironmentHomeWidgets,
  type HomeWidgetEntry,
  type HomeWidgetSnapshotProps,
} from "./homeWidgets";
import type { WidgetTheme } from "./widgetTheme";

const CACHE_FILENAME = "home-widgets.json";
const EDITS_FILENAME = "home-widget-edits.json";
const SELECTION_FILENAME = "home-widget-selection.json";
const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(HomeWidgetCache));
const encodeCache = Schema.encodeSync(Schema.fromJsonString(HomeWidgetCache));
const decodeEdits = Schema.decodeUnknownOption(Schema.fromJsonString(HomeWidgetEdits));
const encodeEdits = Schema.encodeSync(Schema.fromJsonString(HomeWidgetEdits));

export interface HomeWidgetSources {
  readonly catalog: ReadonlySet<EnvironmentId>;
  readonly environments: ReadonlyArray<EnvironmentHomeWidgets>;
}

export function isUnsupportedServer(cause: Cause.Cause<unknown>): boolean {
  return cause.reasons.some((reason) => {
    if (!Cause.isDieReason(reason)) return false;
    const defect = reason.defect;
    const message = Predicate.hasProperty(defect, "message") ? defect.message : defect;
    return typeof message === "string" && message.startsWith("Unknown request tag");
  });
}

export const homeWidgetSourcesAtom = Atom.make((get): HomeWidgetSources => {
  const catalog = new Set<EnvironmentId>();
  const environments: EnvironmentHomeWidgets[] = [];
  if (!environmentPresentations.presentationsAtom) {
    return { catalog, environments };
  }
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    catalog.add(environmentId);
    if (presentation.connection.phase !== "connected") continue;
    const result = get(serverEnvironment.homeWidgetsLive({ environmentId, input: {} }));
    const widgets = AsyncResult.isSuccess(result)
      ? result.value.widgets
      : AsyncResult.isFailure(result) && isUnsupportedServer(result.cause)
        ? []
        : null;
    const obWidgetsResult = get(serverEnvironment.openbotWidgets({ environmentId, input: {} }));
    const openbotWidgets = AsyncResult.isSuccess(obWidgetsResult)
      ? obWidgetsResult.value.widgets
      : AsyncResult.isFailure(obWidgetsResult) && isUnsupportedServer(obWidgetsResult.cause)
        ? []
        : null;
    const obChannelsResult = get(
      serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
    );
    const openbotChannels = AsyncResult.isSuccess(obChannelsResult)
      ? obChannelsResult.value.channels
      : null;
    const obBotsResult = get(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
    const openbotBots = AsyncResult.isSuccess(obBotsResult) ? obBotsResult.value.bots : null;
    environments.push({
      environmentId,
      label: presentation.entry.target.label,
      widgets,
      openbotWidgets,
      openbotChannels,
      openbotBots,
    });
  }
  return { catalog, environments };
}).pipe(
  Atom.withEquality(
    (a: HomeWidgetSources, b: HomeWidgetSources) =>
      a.catalog.size === b.catalog.size &&
      [...a.catalog].every((id) => b.catalog.has(id)) &&
      JSON.stringify(a.environments) === JSON.stringify(b.environments),
  ),
  Atom.withLabel("mobile:home-widget-sources"),
);

let cache: HomeWidgetCache | undefined;
let lastCacheJson: string | undefined;
let editsCache: HomeWidgetEdits | undefined;
let selectedWidgetIdCache: string | null | undefined;
let liveEnvironments: ReadonlySet<string> = new Set();
let lastPublishedTheme: WidgetTheme | undefined;
let lastPublishedResolve: MessageResolver | undefined;
let interactionListening = false;

async function readJsonFile(filename: string): Promise<string | undefined> {
  try {
    const { File, Paths } = await import("expo-file-system");
    const file = new File(Paths.cache, filename);
    if (!file.exists) return undefined;
    return await file.text();
  } catch {
    return undefined;
  }
}

async function writeJsonFile(filename: string, contents: string): Promise<void> {
  try {
    const { File, Paths } = await import("expo-file-system");
    const file = new File(Paths.cache, filename);
    file.write(contents);
  } catch {
    // Ignore cache persistence errors on restricted filesystems.
  }
}

async function loadCache(): Promise<HomeWidgetCache> {
  if (cache !== undefined) return cache;
  const raw = await readJsonFile(CACHE_FILENAME);
  const decoded = raw === undefined ? undefined : decodeCache(raw);
  cache = decoded?._tag === "Some" ? decoded.value : {};
  lastCacheJson = raw;
  return cache;
}

async function loadEdits(): Promise<HomeWidgetEdits> {
  if (editsCache !== undefined) return editsCache;
  const raw = await readJsonFile(EDITS_FILENAME);
  const decoded = raw === undefined ? undefined : decodeEdits(raw);
  editsCache = decoded?._tag === "Some" ? decoded.value : {};
  return editsCache;
}

function saveEdits(next: HomeWidgetEdits): void {
  editsCache = next;
  void writeJsonFile(EDITS_FILENAME, encodeEdits(next));
}

async function loadSelectedWidgetId(): Promise<string | null> {
  if (selectedWidgetIdCache !== undefined) return selectedWidgetIdCache;
  const raw = await readJsonFile(SELECTION_FILENAME);
  if (!raw) {
    selectedWidgetIdCache = null;
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    selectedWidgetIdCache = typeof parsed === "string" && parsed.length > 0 ? parsed : null;
  } catch {
    selectedWidgetIdCache = null;
  }
  return selectedWidgetIdCache;
}

/** Persists the user's selected Home Screen widget id and refreshes the native widget snapshot. */
export async function setSelectedHomeWidgetId(widgetId: string | null): Promise<void> {
  const normalized = widgetId && widgetId.trim().length > 0 ? widgetId.trim() : null;
  selectedWidgetIdCache = normalized;
  await writeJsonFile(SELECTION_FILENAME, JSON.stringify(normalized));
  await pushCurrentSnapshotToNative();
}

export function deleteHomeWidget(environmentId: EnvironmentId, id: HomeWidgetId) {
  return runAtomCommand(appAtomRegistry, serverEnvironment.deleteHomeWidget, {
    environmentId,
    input: { id },
  });
}

export function applyHomeWidgetEdits(
  environmentId: EnvironmentId,
  input: {
    readonly id: HomeWidgetId;
    readonly items: ReadonlyArray<{
      readonly element: number;
      readonly item: number;
      readonly text: string;
      readonly done: boolean;
    }>;
    readonly counters: ReadonlyArray<{
      readonly element: number;
      readonly label: string;
      readonly value: number;
    }>;
  },
) {
  return runAtomCommand(
    appAtomRegistry,
    serverEnvironment.applyHomeWidgetEdits,
    { environmentId, input },
    { reportFailure: false },
  );
}

/** Records a checklist toggle from a widget interaction and syncs it to the server. */
export async function recordHomeWidgetChecklistToggle(
  key: string,
  elementIndex: number,
  itemIndex: number,
  text: string,
  done: boolean,
): Promise<void> {
  const current = await loadEdits();
  const prev = current[key];
  const next: HomeWidgetEdits = {
    ...current,
    [key]: {
      rev: (prev?.rev ?? 0) + 1,
      items: {
        ...prev?.items,
        [`${elementIndex}.${itemIndex}`]: { text, done },
      },
      ...(prev?.counters ? { counters: prev.counters } : {}),
    },
  };
  saveEdits(next);
  await pushCurrentSnapshotToNative();
  void syncHomeWidgetEdits();
}

/** Records a counter step from a widget interaction and syncs it to the server. */
export async function recordHomeWidgetCounterStep(
  key: string,
  elementIndex: number,
  label: string,
  value: number,
): Promise<void> {
  const current = await loadEdits();
  const prev = current[key];
  const next: HomeWidgetEdits = {
    ...current,
    [key]: {
      rev: (prev?.rev ?? 0) + 1,
      ...(prev?.items ? { items: prev.items } : {}),
      counters: {
        ...prev?.counters,
        [String(elementIndex)]: { label, value },
      },
    },
  };
  saveEdits(next);
  await pushCurrentSnapshotToNative();
  void syncHomeWidgetEdits();
}

function handleWidgetInteractionTarget(target: string): void {
  if (!target) return;
  const scheme = appScheme();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(target) as Record<string, unknown>;
  } catch {
    if (
      target.startsWith("/") ||
      /^https?:\/\//i.test(target) ||
      /^(?:budingcode|budcode|t3code)(?:-dev|-preview)?:\/\//i.test(target) ||
      target.startsWith(`${scheme}://`)
    ) {
      void tryOpenExternalUrl(target.startsWith("/") ? `${scheme}://${target.slice(1)}` : target);
    }
    return;
  }
  const type = typeof parsed.type === "string" ? parsed.type : "";
  const key = typeof parsed.key === "string" ? parsed.key : "";
  if (
    type === "toggle" &&
    key &&
    typeof parsed.element === "number" &&
    typeof parsed.item === "number" &&
    typeof parsed.text === "string" &&
    typeof parsed.done === "boolean"
  ) {
    void recordHomeWidgetChecklistToggle(
      key,
      parsed.element,
      parsed.item,
      parsed.text,
      parsed.done,
    );
    return;
  }
  if (
    type === "counter" &&
    key &&
    typeof parsed.element === "number" &&
    typeof parsed.label === "string" &&
    typeof parsed.value === "number"
  ) {
    void recordHomeWidgetCounterStep(key, parsed.element, parsed.label, parsed.value);
    return;
  }
  if (type === "url" && typeof parsed.url === "string") {
    void tryOpenExternalUrl(parsed.url);
    return;
  }
  if (type === "link" && typeof parsed.link === "string") {
    const link = parsed.link.startsWith("/") ? `${scheme}://${parsed.link.slice(1)}` : parsed.link;
    void tryOpenExternalUrl(link);
  }
}

async function pushCurrentSnapshotToNative(): Promise<void> {
  if (!lastPublishedResolve) return;
  let requireOptionalNativeModule: ((name: string) => unknown) | undefined;
  try {
    ({ requireOptionalNativeModule } = await import("expo"));
  } catch {
    return;
  }
  if (!requireOptionalNativeModule("ExpoWidgets")) return;
  const [currentCache, edits, selectedWidgetId] = await Promise.all([
    loadCache(),
    loadEdits(),
    loadSelectedWidgetId(),
  ]);
  const widgets: ReadonlyArray<HomeWidgetEntry> = homeWidgetPayloadWidgets(currentCache).map(
    (entry) => applyLocalHomeWidgetEdits(entry, edits[entry.key]),
  );
  const payload: HomeWidgetSnapshotProps = {
    ...(lastPublishedTheme ? { theme: lastPublishedTheme } : {}),
    ...(selectedWidgetId ? { selectedWidgetId } : {}),
    text: homeWidgetText(lastPublishedResolve),
    widgets,
  };
  const [{ default: widget }, expoWidgets] = await Promise.all([
    import("./HomeWidget"),
    import("expo-widgets"),
  ]);
  const addUserInteractionListener = expoWidgets?.addUserInteractionListener;
  if (!interactionListening && typeof addUserInteractionListener === "function") {
    interactionListening = true;
    addUserInteractionListener((event) => {
      if (event.source === "HomeWidget") {
        handleWidgetInteractionTarget(event.target);
      }
    });
  }
  if (Platform.OS === "ios" && typeof widget?.setConfigurationParameterEnum === "function") {
    widget.setConfigurationParameterEnum("widgetId", [
      { name: lastPublishedResolve(msg("Automatic (Latest)")), value: "auto" },
      ...widgets.map((entry) => ({
        name: entry.title,
        value: entry.key,
        subtitle: entry.environmentLabel,
      })),
    ]);
  }
  if (typeof widget?.updateSnapshot === "function") {
    widget.updateSnapshot(payload);
  }
}

export async function publishHomeWidgets(
  sources: HomeWidgetSources,
  theme: WidgetTheme,
  resolve: MessageResolver,
): Promise<void> {
  cache = mergeHomeWidgetCache(await loadCache(), sources.catalog, sources.environments, resolve);
  liveEnvironments = new Set(
    sources.environments.flatMap(({ environmentId, widgets }) =>
      widgets === null ? [] : [environmentId],
    ),
  );
  lastPublishedTheme = theme;
  lastPublishedResolve = resolve;
  const cacheJson = encodeCache(cache);
  if (cacheJson !== lastCacheJson) {
    lastCacheJson = cacheJson;
    await writeJsonFile(CACHE_FILENAME, cacheJson);
  }
  await pushCurrentSnapshotToNative();
  void syncHomeWidgetEdits();
}

let syncing = false;
let syncAgain = false;
const confirmFrom = new Map<string, string | null>();

export async function syncHomeWidgetEdits(): Promise<void> {
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  try {
    do {
      syncAgain = false;
      await syncHomeWidgetEditsOnce();
    } while (syncAgain);
  } finally {
    syncing = false;
  }
}

async function syncHomeWidgetEditsOnce(): Promise<void> {
  if (cache === undefined) return;
  const edits = await loadEdits();
  const entries = new Map(homeWidgetPayloadWidgets(cache).map((entry) => [entry.key, entry]));
  const live = liveEnvironments;
  const done = new Map<string, number>();

  for (const [key, edit] of Object.entries(edits)) {
    const entry = entries.get(key);
    if (entry === undefined) {
      if (live.has(key.slice(0, key.lastIndexOf("/")))) done.set(key, edit.rev);
      continue;
    }
    const from = confirmFrom.get(key);
    const caughtUp = from === undefined || (from !== null && entry.updatedAt >= from);
    if (caughtUp) confirmFrom.delete(key);
    const fresh = caughtUp && entry.environmentId !== undefined && live.has(entry.environmentId);
    const unsynced = unsyncedHomeWidgetEdits(entry.elements, edit, fresh);
    if (unsynced.items.length === 0 && unsynced.counters.length === 0) {
      if (fresh) done.set(key, edit.rev);
      continue;
    }
    if (entry.widgetId === undefined || entry.environmentId === undefined) continue;
    const outcome = await applyHomeWidgetEdits(entry.environmentId, {
      id: entry.widgetId,
      ...unsynced,
    });
    if (outcome._tag === "Failure") confirmFrom.set(key, null);
    else if (outcome.value.updatedAt !== undefined) confirmFrom.set(key, outcome.value.updatedAt);
    else confirmFrom.delete(key);
  }

  if (done.size > 0) {
    const current = await loadEdits();
    const remaining: Record<string, HomeWidgetEdits[string]> = {};
    for (const [key, value] of Object.entries(current)) {
      const completedRev = done.get(key);
      if (completedRev === undefined || value.rev > completedRev) {
        remaining[key] = value;
      }
    }
    saveEdits(remaining);
  }
}
