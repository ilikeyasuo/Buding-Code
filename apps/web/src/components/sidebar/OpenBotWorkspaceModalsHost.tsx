import { AsyncResult } from "effect/reactivity";
import { T } from "gt-react";
import { lazy, Suspense } from "react";
import { create } from "zustand";

import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

export type OpenBotWorkspaceModal =
  | "tasks"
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

export interface OpenBotWorkspaceModalOptions {
  readonly tab?: "live" | "agent-threads";
  readonly taskId?: string | null;
}

interface OpenBotWorkspaceModalRequest {
  readonly modal: OpenBotWorkspaceModal | null;
  readonly options: OpenBotWorkspaceModalOptions | null;
  readonly session: number;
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

function closeOpenBotWorkspaceModal() {
  useOpenBotWorkspaceModalStore.setState((state) => ({ ...state, modal: null, options: null }));
}

const BotTasksPage = lazy(() => import("./BotTasksPage.tsx"));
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

export function OpenBotWorkspaceModalsHost() {
  const { modal, options, session } = useOpenBotWorkspaceModalStore();
  const environments = useOpenBotEnvironments();

  if (!modal || environments.length === 0) return null;

  return (
    <Suspense fallback={null}>
      {modal === "tasks" ? (
        <BotTasksPage
          key={session}
          environments={environments}
          close={closeOpenBotWorkspaceModal}
          initialTab={options?.tab}
          focusTaskId={options?.taskId ?? null}
        />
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
