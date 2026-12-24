import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotSpreadsheetFile } from "@t3tools/contracts/openbotSpreadsheet";
import { openBotMarketLink, type OpenBotMarketLink } from "@t3tools/shared/openbotLinks";
import { useNavigate, useRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T } from "gt-react";
import { type ComponentType, lazy, Suspense, useEffect, useState } from "react";
import { create } from "zustand";

import { subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import type { BotIntegrationsTab } from "./BotIntegrations";
import { BotMarketplace } from "../settings/BotMarketplace";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

export type BotDashboardTab = "cards" | "widgets" | "pages";

export type OpenBotWorkspaceModal =
  | "dashboard"
  | "tasks"
  | "followUps"
  | "archivedThreads"
  | "spreadsheet"
  | "meet"
  | "search"
  | "schedule"
  | "workflows"
  | "email"
  | "crm"
  | "vault"
  | "integrations"
  | "tables"
  | "routineFeed"
  | "marketplace"
  | "library"
  | "wrapped";

const VALID_WORKSPACE_MODALS = new Set<OpenBotWorkspaceModal>([
  "dashboard",
  "tasks",
  "followUps",
  "archivedThreads",
  "spreadsheet",
  "meet",
  "search",
  "schedule",
  "workflows",
  "email",
  "crm",
  "vault",
  "integrations",
  "tables",
  "routineFeed",
  "marketplace",
  "library",
  "wrapped",
]);

const WORKSPACE_TOOL_QUERY_PARAM = "tool";
const WORKSPACE_ITEM_QUERY_PARAM = "item";

export interface OpenBotWorkspaceModalOptions {
  readonly tab?: "live" | "agent-threads";
  readonly dashboardTab?: BotDashboardTab;
  readonly taskId?: string | null;
  readonly itemId?: string | null;
  readonly integrationsTab?: BotIntegrationsTab;
  readonly spreadsheetFile?: OpenBotSpreadsheetFile | null;
  readonly environmentId?: EnvironmentId | null;
}

interface OpenBotWorkspaceModalRequest {
  readonly modal: OpenBotWorkspaceModal | null;
  readonly options: OpenBotWorkspaceModalOptions | null;
  readonly session: number;
}

function parseWorkspaceLocation(search: string): {
  readonly modal: OpenBotWorkspaceModal | null;
  readonly itemId: string | null;
} {
  const params = new URLSearchParams(search);
  const raw = params.get(WORKSPACE_TOOL_QUERY_PARAM)?.trim();
  if (!raw || !VALID_WORKSPACE_MODALS.has(raw as OpenBotWorkspaceModal)) {
    return { modal: null, itemId: null };
  }
  const rawItem = params.get(WORKSPACE_ITEM_QUERY_PARAM)?.trim();
  return {
    modal: raw as OpenBotWorkspaceModal,
    itemId: rawItem && rawItem.length > 0 ? rawItem : null,
  };
}

export function useActiveOpenBotWorkspaceModal(): OpenBotWorkspaceModal | null {
  return useOpenBotWorkspaceModalStore((state) => state.modal);
}

export function useActiveOpenBotWorkspaceModalItemId(): string | null {
  return useOpenBotWorkspaceModalStore((state) => resolveModalItemId(state.options));
}

const useOpenBotWorkspaceModalStore = create<OpenBotWorkspaceModalRequest>(() => ({
  modal: null,
  options: null,
  session: 0,
}));

export function openOpenBotWorkspaceModal(
  modal: OpenBotWorkspaceModal,
  options?: OpenBotWorkspaceModalOptions,
) {
  useOpenBotWorkspaceModalStore.setState((state) => ({
    modal,
    options: options ?? null,
    session: state.session + 1,
  }));
}

export function openBotDashboard(tab: BotDashboardTab = "cards") {
  openOpenBotWorkspaceModal("dashboard", { dashboardTab: tab });
}

export function closeOpenBotWorkspaceModal() {
  useOpenBotWorkspaceModalStore.setState((state) => ({ ...state, modal: null, options: null }));
}

const BotDashboard = lazy(() => import("./BotDashboard.tsx"));
const BotTasksPage = lazy(() => import("./BotTasksPage.tsx"));
const BotFollowUps = lazy(() => import("./BotFollowUps.tsx"));
const BotArchivedThreads = lazy(() => import("./BotArchivedThreads.tsx"));
const BotSpreadsheetEditor = lazy(() => import("./BotSpreadsheetEditor.tsx"));
const BotMeet = lazy(() => import("./BotMeetPanel.tsx"));
const OpenBotGlobalSearchModal = lazy(() => import("../channels/OpenBotGlobalSearchModal.tsx"));
type ModalWithActiveItem = ComponentType<{
  readonly environments: readonly OpenBotEnvironment[];
  readonly activeItemId?: string | null | undefined;
  readonly close: () => void;
}>;
const BotSchedule = lazy<ModalWithActiveItem>(() =>
  import("./BotSchedule.tsx").then((mod) => ({ default: mod.default as ModalWithActiveItem })),
);
const BotWorkflows = lazy(() => import("./BotWorkflows.tsx"));
const BotEmail = lazy(() => import("./BotEmail.tsx"));
const BotCrm = lazy(() => import("./BotCrm.tsx"));
const BotVault = lazy(() => import("./BotVault.tsx"));
const BotIntegrations = lazy(() => import("./BotIntegrations.tsx"));
const BotSharedTables = lazy(() =>
  import("../settings/BotSharedTables.tsx").then((mod) => ({ default: mod.BotSharedTables })),
);
const BotRoutineFeed = lazy(() =>
  import("../settings/BotRoutineFeed.tsx").then((mod) => ({ default: mod.BotRoutineFeed })),
);
const BotLibrary = lazy<ModalWithActiveItem>(() =>
  import("./BotLibrary.tsx").then((mod) => ({ default: mod.default as ModalWithActiveItem })),
);
const WrappedDialog = lazy(() => import("./WrappedDialog.tsx"));

function SharedTablesModal({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Shared tables</T>
          </DialogTitle>
          <DialogDescription>
            <T>Inspect and manage shared SQLite tables accessible across bots.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <section key={environment.environmentId} className="space-y-2">
                {environments.length > 1 ? (
                  <h3 className="text-sm font-medium">{environment.label}</h3>
                ) : null}
                <BotSharedTables environmentId={environment.environmentId} defaultExpanded />
              </section>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function RoutineFeedModal({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Routine calendar feed (iCal)</T>
          </DialogTitle>
          <DialogDescription>
            <T>Subscribe to scheduled bot routines from any external calendar app.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <section key={environment.environmentId} className="space-y-2">
                {environments.length > 1 ? (
                  <h3 className="text-sm font-medium">{environment.label}</h3>
                ) : null}
                <BotRoutineFeed environmentId={environment.environmentId} />
              </section>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function MarketplaceModal({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  const navigate = useNavigate();
  const [queuedPreview, setQueuedPreview] = useState<OpenBotMarketLink | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume queued marketplace/agent-template/plugin deep links opened from chat cards or OS links while MarketplaceModal is active.
  useEffect(() => {
    const handleMarketUrl = (url: string) => {
      const parsed = openBotMarketLink(url);
      if (parsed) setQueuedPreview(parsed);
    };
    const unsubMarketplace = subscribeOpenBotDeepLink("marketplace", (entry) =>
      handleMarketUrl(entry.url),
    );
    const unsubTemplate = subscribeOpenBotDeepLink("agent-template", (entry) =>
      handleMarketUrl(entry.url),
    );
    const unsubPlugin = subscribeOpenBotDeepLink(
      "plugin",
      () => {
        close();
        void navigate({ to: "/settings/tools", hash: "openbot-plugins" });
      },
      { consume: false },
    );
    return () => {
      unsubMarketplace();
      unsubTemplate();
      unsubPlugin();
    };
  }, [close, navigate]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <T>OpenBot marketplace</T>
          </DialogTitle>
          <DialogDescription>
            <T>Browse public bots and skills or paste a marketplace link to import.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => {
              const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
              return (
                <section key={environment.environmentId} className="space-y-2">
                  {environments.length > 1 ? (
                    <h3 className="text-sm font-medium">{environment.label}</h3>
                  ) : null}
                  <BotMarketplace
                    key={
                      queuedPreview
                        ? `${environment.environmentId}:${queuedPreview.link}`
                        : environment.environmentId
                    }
                    environmentId={environment.environmentId}
                    botId={null}
                    modelSelection={null}
                    bots={bots}
                    {...(queuedPreview
                      ? { incoming: { preview: queuedPreview, bots, autoOpen: true } }
                      : {})}
                    defaultOpen={!queuedPreview}
                    onInstall={close}
                  />
                </section>
              );
            })}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function buildLocationWithTool(
  location: { readonly pathname: string; readonly search: string; readonly hash: string },
  tool: OpenBotWorkspaceModal | null,
  itemId: string | null,
): string {
  const params = new URLSearchParams(location.search);
  if (tool) {
    params.set(WORKSPACE_TOOL_QUERY_PARAM, tool);
    if (itemId) {
      params.set(WORKSPACE_ITEM_QUERY_PARAM, itemId);
    } else {
      params.delete(WORKSPACE_ITEM_QUERY_PARAM);
    }
  } else {
    params.delete(WORKSPACE_TOOL_QUERY_PARAM);
    params.delete(WORKSPACE_ITEM_QUERY_PARAM);
  }
  const nextSearch = params.toString();
  return `${location.pathname}${nextSearch ? `?${nextSearch}` : ""}${location.hash}`;
}

function resolveModalItemId(options: OpenBotWorkspaceModalOptions | null): string | null {
  const raw = options?.itemId ?? options?.taskId ?? null;
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

export function OpenBotWorkspaceModalsHost() {
  const router = useRouter();
  const { modal, options, session } = useOpenBotWorkspaceModalStore();
  const environments = useOpenBotEnvironments();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize ?tool=<modal>&item=<id> URL query params into the workspace modal store on mount and browser history navigation.
  useEffect(() => {
    const syncFromHistory = () => {
      const fromUrl = parseWorkspaceLocation(router.history.location.search);
      const state = useOpenBotWorkspaceModalStore.getState();
      const currentItemId = resolveModalItemId(state.options);
      if (fromUrl.modal !== state.modal || fromUrl.itemId !== currentItemId) {
        useOpenBotWorkspaceModalStore.setState((prev) => ({
          modal: fromUrl.modal,
          options: fromUrl.modal
            ? {
                ...(fromUrl.modal === prev.modal ? prev.options : {}),
                ...(fromUrl.itemId ? { itemId: fromUrl.itemId } : {}),
              }
            : null,
          session: fromUrl.modal ? prev.session + 1 : prev.session,
        }));
      }
    };
    const initialFromUrl = parseWorkspaceLocation(router.history.location.search);
    if (initialFromUrl.modal !== null) {
      syncFromHistory();
    }
    return router.history.subscribe(syncFromHistory);
  }, [router]);

  const activeItemId = resolveModalItemId(options);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reflect active workspace modal and sub-item in ?tool=<modal>&item=<id> URL query params so refresh and Back/Forward preserve state.
  useEffect(() => {
    // Guard against stale render closures before Effect 1's initial URL hydration or history sync commits to React state.
    const live = useOpenBotWorkspaceModalStore.getState();
    const liveItemId = resolveModalItemId(live.options);
    if (live.modal !== modal || liveItemId !== activeItemId) return;

    const currentUrl = parseWorkspaceLocation(router.history.location.search);
    if (currentUrl.modal === modal && currentUrl.itemId === (modal ? activeItemId : null)) return;
    const nextHref = buildLocationWithTool(router.history.location, modal, activeItemId);
    if (modal !== null && currentUrl.modal === null) {
      router.history.push(nextHref, router.history.location.state);
    } else {
      router.history.replace(nextHref, router.history.location.state);
    }
  }, [activeItemId, modal, router]);

  if (!modal || environments.length === 0) return null;

  return (
    <Suspense fallback={null}>
      {modal === "dashboard" ? (
        <BotDashboard
          key={session}
          environments={environments}
          initialTab={options?.dashboardTab ?? "cards"}
          initialPageId={activeItemId}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "tasks" ? (
        <BotTasksPage
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
          initialTab={options?.tab}
          focusTaskId={options?.taskId ?? activeItemId}
        />
      ) : modal === "followUps" ? (
        <BotFollowUps
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "archivedThreads" ? (
        <BotArchivedThreads
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "spreadsheet" ? (
        <BotSpreadsheetEditor
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
          initialFile={options?.spreadsheetFile ?? null}
          initialEnvironmentId={options?.environmentId ?? null}
        />
      ) : modal === "meet" ? (
        <BotMeet
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
          initialCallId={activeItemId}
        />
      ) : modal === "search" ? (
        <OpenBotGlobalSearchModal
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "schedule" ? (
        <BotSchedule
          key={session}
          environments={environments}
          activeItemId={activeItemId}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "workflows" ? (
        <BotWorkflows
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "email" ? (
        <BotEmail key={session} environments={environments} close={closeOpenBotWorkspaceModal} />
      ) : modal === "crm" ? (
        <BotCrm key={session} environments={environments} close={closeOpenBotWorkspaceModal} />
      ) : modal === "vault" ? (
        <BotVault key={session} environments={environments} close={closeOpenBotWorkspaceModal} />
      ) : modal === "integrations" ? (
        <BotIntegrations
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
          defaultTab={options?.integrationsTab ?? "messaging"}
        />
      ) : modal === "tables" ? (
        <SharedTablesModal
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "routineFeed" ? (
        <RoutineFeedModal
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "library" ? (
        <BotLibrary
          key={session}
          environments={environments}
          activeItemId={activeItemId}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "wrapped" ? (
        <WrappedDialog
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : (
        <MarketplaceModal
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      )}
    </Suspense>
  );
}
