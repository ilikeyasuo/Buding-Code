import {
  DashboardRefresher,
  DashboardService,
  DashboardStore,
  dashboardCommandEnvironment,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type { BotRegistry } from "./BotRegistry.ts";

export interface BotDashboardOptions {
  readonly safeModeActive?: () => boolean;
}

export const makeBotDashboard = Effect.fn("OpenBot.dashboard")(function* (
  file: string,
  bots: BotRegistry,
  fullAccessAllowed: () => boolean,
  changed: () => void,
  codeWorkspace?: string,
  options?: BotDashboardOptions,
) {
  const isSafeModeActive = options?.safeModeActive ?? (() => false);
  const envOpt = yield* Effect.serviceOption(HostProcess.Environment);
  const launchPath = envOpt._tag === "Some" ? (envOpt.value.PATH ?? null) : null;
  const store = new DashboardStore(file);
  yield* store.initialize();
  yield* store.reconcileAgents(new Set(["code", ...bots.all().map((bot) => bot.id)]));
  store.onChanged(changed);

  // The upstream refresher launches a host shell without a provider's sandbox or approval prompt.
  const workspace = (id: string) => {
    if (isSafeModeActive() || !fullAccessAllowed()) return;
    if (id === "code") return codeWorkspace || undefined;
    const bot = bots.profile(id);
    if (
      bot?.runtimeMode != "full-access" ||
      bot.access == "workspace" ||
      bot.excludedFolders?.length ||
      !bot.workspacePath
    )
      return;
    return bot.workspacePath;
  };
  let sync: (() => void) | undefined;
  const refresher = new DashboardRefresher({
    store: {
      getSnapshot() {
        const snapshot = store.getSnapshot();
        snapshot.cards = snapshot.cards.filter(
          (card) => card.refresh && workspace(card.agentId) != null,
        );
        return snapshot;
      },
      onChanged(listener) {
        sync = listener;
        return store.onChanged(listener);
      },
      refresh: (change) => store.refresh(change),
      flush: () => store.flush(),
    },
    context: (id) =>
      Effect.sync(() => {
        if (isSafeModeActive()) {
          throw new Error("Dashboard refresh is disabled while server safe mode is active.");
        }
        const cwd = workspace(id);
        if (!cwd) throw new Error("Dashboard refresh permission was revoked.");
        return { cwd, env: dashboardCommandEnvironment(launchPath) };
      }),
  });
  yield* Effect.acquireRelease(
    Effect.sync(() => refresher.start()),
    () => refresher.dispose(),
  );
  return {
    service: new DashboardService({ store, refresher }),
    canRefresh: (id: string) => workspace(id) != null,
    permissionsChanged: () => sync?.(),
  };
});
