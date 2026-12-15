import {
  DashboardRefresher,
  DashboardService,
  DashboardStore,
  dashboardCommandEnvironment,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import type { BotRegistry } from "./BotRegistry.ts";

export const makeBotDashboard = Effect.fn("OpenBot.dashboard")(function* (
  file: string,
  bots: BotRegistry,
  fullAccessAllowed: () => boolean,
  changed: () => void,
) {
  const store = new DashboardStore(file);
  yield* store.initialize();
  yield* store.reconcileAgents(new Set(bots.all().map((bot) => bot.id)));
  store.onChanged(changed);

  // The upstream refresher launches a host shell without a provider's sandbox or approval prompt.
  const workspace = (id: string) => {
    const bot = bots.profile(id);
    if (
      !fullAccessAllowed() ||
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
        const cwd = workspace(id);
        if (!cwd) throw new Error("Dashboard refresh permission was revoked.");
        return { cwd, env: dashboardCommandEnvironment(null) };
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
