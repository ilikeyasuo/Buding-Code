import type { EnvironmentId, OpenBotSpreadsheetFile } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T } from "gt-react";
import { lazy, Suspense, useEffect } from "react";
import { create } from "zustand";

import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import type { BotIntegrationsTab } from "./BotIntegrations";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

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
  | "library";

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
]);

const WORKSPACE_TOOL_QUERY_PARAM = "tool";

export interface OpenBotWorkspaceModalOptions {
  readonly tab?: "live" | "agent-threads";
  readonly taskId?: string | null;
  readonly integrationsTab?: BotIntegrationsTab;
  readonly spreadsheetFile?: OpenBotSpreadsheetFile | null;
  readonly environmentId?: EnvironmentId | null;
}

interface OpenBotWorkspaceModalRequest {
  readonly modal: OpenBotWorkspaceModal | null;
  readonly options: OpenBotWorkspaceModalOptions | null;
  readonly session: number;
}

function parseWorkspaceToolParam(search: string): OpenBotWorkspaceModal | null {
  const raw = new URLSearchParams(search).get(WORKSPACE_TOOL_QUERY_PARAM)?.trim();
  if (!raw) return null;
  return VALID_WORKSPACE_MODALS.has(raw as OpenBotWorkspaceModal)
    ? (raw as OpenBotWorkspaceModal)
    : null;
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
const BotSchedule = lazy(() => import("./BotSchedule.tsx"));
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
const BotMarketplace = lazy(() =>
  import("../settings/BotMarketplace.tsx").then((mod) => ({ default: mod.BotMarketplace })),
);
const BotLibrary = lazy(() => import("./BotLibrary.tsx"));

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
            {environments.map((environment) => (
              <section key={environment.environmentId} className="space-y-2">
                {environments.length > 1 ? (
                  <h3 className="text-sm font-medium">{environment.label}</h3>
                ) : null}
                <BotMarketplace
                  environmentId={environment.environmentId}
                  botId={null}
                  modelSelection={null}
                  bots={AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? []}
                  defaultOpen
                  onInstall={close}
                />
              </section>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function buildLocationWithTool(
  location: { readonly pathname: string; readonly search: string; readonly hash: string },
  tool: OpenBotWorkspaceModal | null,
): string {
  const params = new URLSearchParams(location.search);
  if (tool) {
    params.set(WORKSPACE_TOOL_QUERY_PARAM, tool);
  } else {
    params.delete(WORKSPACE_TOOL_QUERY_PARAM);
  }
  const nextSearch = params.toString();
  return `${location.pathname}${nextSearch ? `?${nextSearch}` : ""}${location.hash}`;
}

export function OpenBotWorkspaceModalsHost() {
  const router = useRouter();
  const { modal, options, session } = useOpenBotWorkspaceModalStore();
  const environments = useOpenBotEnvironments();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize ?tool=<modal> URL query param into the workspace modal store on mount and browser history navigation.
  useEffect(() => {
    const syncFromHistory = () => {
      const fromUrl = parseWorkspaceToolParam(router.history.location.search);
      const current = useOpenBotWorkspaceModalStore.getState().modal;
      if (fromUrl !== current) {
        useOpenBotWorkspaceModalStore.setState((state) => ({
          modal: fromUrl,
          options: fromUrl === current ? state.options : null,
          session: fromUrl ? state.session + 1 : state.session,
        }));
      }
    };
    const initialFromUrl = parseWorkspaceToolParam(router.history.location.search);
    if (initialFromUrl !== null) {
      syncFromHistory();
    }
    return router.history.subscribe(syncFromHistory);
  }, [router]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reflect active workspace modal in ?tool=<modal> URL query param so refresh and Back/Forward preserve state.
  useEffect(() => {
    const currentUrlTool = parseWorkspaceToolParam(router.history.location.search);
    if (currentUrlTool === modal) return;
    const nextHref = buildLocationWithTool(router.history.location, modal);
    if (modal !== null && currentUrlTool === null) {
      router.history.push(nextHref, router.history.location.state);
    } else {
      router.history.replace(nextHref, router.history.location.state);
    }
  }, [modal, router]);

  if (!modal || environments.length === 0) return null;

  return (
    <Suspense fallback={null}>
      {modal === "dashboard" ? (
        <BotDashboard
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "tasks" ? (
        <BotTasksPage
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
          initialTab={options?.tab}
          focusTaskId={options?.taskId ?? null}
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
        <BotMeet key={session} environments={environments} close={closeOpenBotWorkspaceModal} />
      ) : modal === "search" ? (
        <OpenBotGlobalSearchModal
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
        />
      ) : modal === "schedule" ? (
        <BotSchedule key={session} environments={environments} close={closeOpenBotWorkspaceModal} />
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
        <BotLibrary key={session} environments={environments} close={closeOpenBotWorkspaceModal} />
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
