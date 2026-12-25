import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { AuthClientSession } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  SandboxAuthSyncStatus,
  SandboxDockerHealth,
  SandboxId,
  SandboxStatus,
  SandboxSummary,
} from "@t3tools/contracts/sandbox";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatBytes } from "@t3tools/shared/formatBytes";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  Link2Icon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useAuth } from "../../cloud/accountAuth";
import { resolveRelayClerkTokenOptions } from "../../cloud/publicConfig";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { sandboxEnvironment } from "../../state/sandbox";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  ShareSessionDialog,
  ShareSessionDialogView,
  type ShareSessionDialogActions,
} from "../chat/ShareSessionDialog";
import { formatAccessTimestamp } from "./ConnectionsSettings.logic";
import {
  SandboxCollaboratorDialog,
  SandboxCollaboratorDialogView,
  type SandboxCollaboratorActions,
  type SandboxCollaboratorPermissions,
} from "./SandboxCollaboratorDialog";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useAccessEnvironment } from "./useAccessEnvironment";

const STATUS_BADGE_VARIANT = {
  running: "success",
  stopped: "secondary",
  starting: "info",
  missing: "warning",
  error: "error",
} as const satisfies Record<SandboxStatus, "success" | "secondary" | "info" | "warning" | "error">;

const AUTH_BADGE_VARIANT = {
  synced: "success",
  pending: "info",
  "host-signed-out": "warning",
  error: "error",
} as const satisfies Record<SandboxAuthSyncStatus, "success" | "info" | "warning" | "error">;

export interface SandboxSettingsPermissions {
  readonly canCreate?: boolean | undefined;
  readonly canCreateGrant?: boolean | undefined;
  readonly canRename: boolean;
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly canRestart: boolean;
  readonly canRecreate: boolean;
  readonly canDelete: boolean;
  readonly canReset: boolean;
  readonly canSync: boolean;
}

export interface SandboxSettingsActions {
  readonly checkHealth: () => Promise<void>;
  readonly rename: (sandboxId: SandboxId, name: string) => Promise<boolean>;
  readonly start: (sandboxId: SandboxId) => Promise<boolean>;
  readonly stop: (sandboxId: SandboxId) => Promise<boolean>;
  readonly restart: (sandboxId: SandboxId) => Promise<boolean>;
  readonly recreate: (sandboxId: SandboxId) => Promise<boolean>;
  readonly delete: (sandboxId: SandboxId) => Promise<boolean>;
  readonly resetWorkspaces: (sandboxId: SandboxId) => Promise<boolean>;
  readonly syncNow: (sandboxId: SandboxId) => Promise<boolean>;
}

export function SandboxSettingsPage() {
  const gt = useGT();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const { candidates, environment } = useAccessEnvironment(selectedEnvId);

  if (!environment) {
    return (
      <SettingsPageContainer>
        <SettingsSection title={gt`Shared sessions`}>
          <p className="text-muted-foreground text-sm">
            <T>Connect an environment to manage shared sessions.</T>
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  return (
    <SandboxSettingsPageConnected
      environmentId={environment.environmentId}
      environmentLabel={settingsScopeEnvironmentLabel(environment, candidates)}
      candidates={candidates.map((candidate) => ({
        environmentId: candidate.environmentId,
        label: settingsScopeEnvironmentLabel(candidate, candidates),
      }))}
      onSelectEnvironment={setSelectedEnvId}
    />
  );
}

function SandboxSettingsPageConnected(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly candidates: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const m = useMessages();
  const { isSignedIn, getToken } = useAuth();
  const { environmentId } = props;

  const healthResult = useAtomValue(sandboxEnvironment.health({ environmentId, input: {} }));
  const listResult = useAtomValue(sandboxEnvironment.list({ environmentId, input: {} }));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const health = healthResult._tag === "Success" ? healthResult.value : null;
  const sandboxes = listResult._tag === "Success" ? listResult.value : [];

  const permissions: SandboxSettingsPermissions = {
    canCreate: useAtomValue(sandboxEnvironment.create.permissionAtom(environmentId)),
    canCreateGrant: useAtomValue(
      sandboxEnvironment.createCollaboratorGrant.permissionAtom(environmentId),
    ),
    canRename: useAtomValue(sandboxEnvironment.rename.permissionAtom(environmentId)),
    canStart: useAtomValue(sandboxEnvironment.start.permissionAtom(environmentId)),
    canStop: useAtomValue(sandboxEnvironment.stop.permissionAtom(environmentId)),
    canRestart: useAtomValue(sandboxEnvironment.restart.permissionAtom(environmentId)),
    canRecreate: useAtomValue(sandboxEnvironment.recreate.permissionAtom(environmentId)),
    canDelete: useAtomValue(sandboxEnvironment.delete.permissionAtom(environmentId)),
    canReset: useAtomValue(sandboxEnvironment.resetWorkspaces.permissionAtom(environmentId)),
    canSync: useAtomValue(sandboxEnvironment.syncNow.permissionAtom(environmentId)),
  };

  const checkHealthCmd = useAtomCommand(sandboxEnvironment.checkHealth, { reportFailure: false });
  const renameCmd = useAtomCommand(sandboxEnvironment.rename, { reportFailure: false });
  const startCmd = useAtomCommand(sandboxEnvironment.start, { reportFailure: false });
  const stopCmd = useAtomCommand(sandboxEnvironment.stop, { reportFailure: false });
  const restartCmd = useAtomCommand(sandboxEnvironment.restart, { reportFailure: false });
  const recreateCmd = useAtomCommand(sandboxEnvironment.recreate, { reportFailure: false });
  const deleteCmd = useAtomCommand(sandboxEnvironment.delete, { reportFailure: false });
  const resetCmd = useAtomCommand(sandboxEnvironment.resetWorkspaces, { reportFailure: false });
  const syncCmd = useAtomCommand(sandboxEnvironment.syncNow, { reportFailure: false });

  const readRelayAccessToken = async (): Promise<string | undefined> => {
    if (!isSignedIn) return undefined;
    try {
      return (await getToken(resolveRelayClerkTokenOptions())) ?? undefined;
    } catch {
      return undefined;
    }
  };

  const runBoolean = async (
    errorTitle: string,
    call: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    const result = await call();
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return false;
      const err = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: errorTitle,
          description: thrownErrorMessage(err, m) ?? m("An error occurred."),
        }),
      );
      return false;
    }
    return true;
  };

  const actions: SandboxSettingsActions = {
    checkHealth: async () => {
      const result = await checkHealthCmd({ environmentId, input: {} });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const err = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m("Health check failed"),
            description: thrownErrorMessage(err, m) ?? m("An error occurred."),
          }),
        );
      }
    },
    rename: (sandboxId, name) =>
      runBoolean(m("Could not rename shared space"), () =>
        renameCmd({ environmentId, input: { sandboxId, name } }),
      ),
    start: async (sandboxId) => {
      const relayAccessToken = await readRelayAccessToken();
      return runBoolean(m("Could not start shared space"), () =>
        startCmd({
          environmentId,
          input: { sandboxId, ...(relayAccessToken ? { relayAccessToken } : {}) },
        }),
      );
    },
    stop: (sandboxId) =>
      runBoolean(m("Could not stop shared space"), () =>
        stopCmd({ environmentId, input: { sandboxId } }),
      ),
    restart: async (sandboxId) => {
      const relayAccessToken = await readRelayAccessToken();
      return runBoolean(m("Could not restart shared space"), () =>
        restartCmd({
          environmentId,
          input: { sandboxId, ...(relayAccessToken ? { relayAccessToken } : {}) },
        }),
      );
    },
    recreate: async (sandboxId) => {
      const relayAccessToken = await readRelayAccessToken();
      return runBoolean(m("Could not recreate shared space"), () =>
        recreateCmd({
          environmentId,
          input: { sandboxId, ...(relayAccessToken ? { relayAccessToken } : {}) },
        }),
      );
    },
    delete: async (sandboxId) => {
      const relayAccessToken = await readRelayAccessToken();
      return runBoolean(m("Could not delete shared space"), () =>
        deleteCmd({
          environmentId,
          input: { sandboxId, ...(relayAccessToken ? { relayAccessToken } : {}) },
        }),
      );
    },
    resetWorkspaces: (sandboxId) =>
      runBoolean(m("Could not reset workspaces"), () =>
        resetCmd({ environmentId, input: { sandboxId } }),
      ),
    syncNow: (sandboxId) =>
      runBoolean(m("Sync failed"), () => syncCmd({ environmentId, input: { sandboxId } })),
  };

  return (
    <SandboxSettingsView
      environmentId={environmentId}
      environmentLabel={props.environmentLabel}
      candidates={props.candidates}
      onSelectEnvironment={props.onSelectEnvironment}
      health={health}
      sandboxes={sandboxes}
      providers={providers}
      permissions={permissions}
      actions={actions}
    />
  );
}

export function SandboxSettingsView(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly candidates: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly health: SandboxDockerHealth | null;
  readonly sandboxes: ReadonlyArray<SandboxSummary>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly permissions: SandboxSettingsPermissions;
  readonly actions: SandboxSettingsActions;
  readonly collaboratorPreview?: {
    readonly sessions: ReadonlyArray<AuthClientSession>;
    readonly sharedUsageByLink: ReadonlyMap<string, number>;
    readonly permissions: SandboxCollaboratorPermissions;
    readonly actions: SandboxCollaboratorActions;
  };
  readonly createSharePreview?: {
    readonly isSignedIn: boolean;
    readonly getRelayAccessToken: () => Promise<string | undefined>;
    readonly actions: ShareSessionDialogActions;
  };
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { environmentId, health, sandboxes, permissions, actions } = props;

  const [rechecking, setRechecking] = useState(false);
  const [renamingId, setRenamingId] = useState<SandboxId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [busySandboxId, setBusySandboxId] = useState<SandboxId | null>(null);

  const [createShareOpen, setCreateShareOpen] = useState(false);
  const [createShareSpaceId, setCreateShareSpaceId] = useState<SandboxId | undefined>(undefined);
  const [collaboratorSandboxId, setCollaboratorSandboxId] = useState<SandboxId | null>(null);
  const collaboratorSandbox =
    collaboratorSandboxId !== null
      ? (sandboxes.find((item) => item.id === collaboratorSandboxId) ?? null)
      : null;
  const [confirmAction, setConfirmAction] = useState<{
    readonly kind: "delete" | "reset";
    readonly sandbox: SandboxSummary;
  } | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    onCopy: (key) => setCopiedKey(key),
  });

  const statusLabel = (status: SandboxStatus) => {
    switch (status) {
      case "running":
        return gt`Running`;
      case "stopped":
        return gt`Stopped`;
      case "starting":
        return gt`Starting`;
      case "missing":
        return gt`Missing`;
      case "error":
        return gt`Error`;
    }
  };

  const authSyncLabel = (status: SandboxAuthSyncStatus) => {
    switch (status) {
      case "synced":
        return gt`Synced`;
      case "pending":
        return gt`Pending`;
      case "host-signed-out":
        return gt`Host signed out`;
      case "error":
        return gt`Error`;
    }
  };

  const runSandboxAction = async (
    sandboxId: SandboxId,
    successTitle: string,
    call: () => Promise<boolean>,
  ): Promise<boolean> => {
    setBusySandboxId(sandboxId);
    const ok = await call();
    setBusySandboxId(null);
    if (ok) {
      toastManager.add(stackedThreadToast({ type: "success", title: successTitle }));
    }
    return ok;
  };

  const handleRecheck = async () => {
    setRechecking(true);
    await actions.checkHealth();
    setRechecking(false);
  };

  const handleSaveRename = async (sandboxId: SandboxId) => {
    const trimmed = renameDraft.trim();
    if (!permissions.canRename || trimmed.length === 0) return;
    const ok = await runSandboxAction(sandboxId, gt`Shared space renamed`, () =>
      actions.rename(sandboxId, trimmed),
    );
    if (ok) setRenamingId(null);
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    const { kind, sandbox } = confirmAction;
    setConfirmAction(null);
    if (kind === "delete") {
      await runSandboxAction(sandbox.id, gt`Shared space deleted`, () =>
        actions.delete(sandbox.id),
      );
      return;
    }
    await runSandboxAction(sandbox.id, gt`Workspaces reset`, () =>
      actions.resetWorkspaces(sandbox.id),
    );
  };

  const dockerUnavailable = health !== null && !health.available;
  const canOpenCreateShare =
    (permissions.canCreateGrant ?? true) &&
    (sandboxes.length > 0 || (permissions.canCreate ?? true));

  return (
    <SettingsPageContainer>
      {dockerUnavailable ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-sm">
                <T>Docker or OrbStack unavailable</T>
              </span>
              <span className="text-muted-foreground text-xs">
                {health.detail ?? gt`Start Docker or OrbStack and recheck to use shared sessions.`}
              </span>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={rechecking}
            onClick={() => void handleRecheck()}
          >
            <RefreshCwIcon />
            {rechecking ? gt`Checking…` : gt`Recheck`}
          </Button>
        </div>
      ) : null}

      <SettingsSection
        title={gt`Shared sessions`}
        description={gt`Create isolated shared containers on ${{ machine: props.environmentLabel }} and generate share links. Collaborators work inside the container and cannot read local files on this computer.`}
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            {props.candidates.length > 1 ? (
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value) props.onSelectEnvironment(EnvironmentId.make(value));
                }}
                items={props.candidates.map((candidate) => ({
                  value: candidate.environmentId,
                  label: candidate.label,
                }))}
              >
                <SelectTrigger size="sm" aria-label={gt`Host environment`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {props.candidates.map((candidate) => (
                    <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                      {candidate.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <Button
              type="button"
              size="sm"
              disabled={!canOpenCreateShare || dockerUnavailable}
              onClick={() => {
                setCreateShareSpaceId(undefined);
                setCreateShareOpen(true);
              }}
            >
              <Link2Icon />
              <T>Create share link</T>
            </Button>
          </div>
        }
      >
        {sandboxes.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border p-8 text-center">
            <p className="max-w-md text-muted-foreground text-sm">
              <T>
                No shared spaces yet. Create a share link to spin up an isolated container on your
                domain, or right-click any thread to share it with its conversation history.
              </T>
            </p>
            <Button
              type="button"
              size="sm"
              disabled={!canOpenCreateShare || dockerUnavailable}
              onClick={() => {
                setCreateShareSpaceId(undefined);
                setCreateShareOpen(true);
              }}
            >
              <Link2Icon />
              <T>Create share link</T>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {sandboxes.map((sandbox) => {
              const isBusy = busySandboxId === sandbox.id;
              const isRenaming = renamingId === sandbox.id;
              return (
                <div
                  key={sandbox.id}
                  data-testid={`sandbox-card-${sandbox.id}`}
                  className="flex flex-col gap-3 rounded-xl border bg-card p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      {isRenaming ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            aria-label={gt`Shared space name`}
                            value={renameDraft}
                            onChange={(event) => setRenameDraft(event.currentTarget.value)}
                          />
                          <Button
                            type="button"
                            size="xs"
                            disabled={
                              !permissions.canRename || renameDraft.trim().length === 0 || isBusy
                            }
                            onClick={() => void handleSaveRename(sandbox.id)}
                          >
                            <T>Save</T>
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => setRenamingId(null)}
                          >
                            <T>Cancel</T>
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-base">{sandbox.name}</span>
                          <Badge variant={STATUS_BADGE_VARIANT[sandbox.status]}>
                            {statusLabel(sandbox.status)}
                          </Badge>
                          <Badge variant={AUTH_BADGE_VARIANT[sandbox.authSyncStatus]}>
                            {authSyncLabel(sandbox.authSyncStatus)}
                          </Badge>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            aria-label={gt`Rename ${{ name: sandbox.name }}`}
                            disabled={!permissions.canRename || isBusy}
                            onClick={() => {
                              setRenamingId(sandbox.id);
                              setRenameDraft(sandbox.name);
                            }}
                          >
                            <PencilIcon />
                            <T>Rename</T>
                          </Button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground text-xs">
                        <span>
                          <T>
                            Auth synced:{" "}
                            <Var>
                              {sandbox.authSyncedAt
                                ? formatAccessTimestamp(sandbox.authSyncedAt, timestampFormat)
                                : gt`Never`}
                            </Var>
                          </T>
                        </span>
                        <span>
                          <T>
                            CLI synced:{" "}
                            <Var>
                              {sandbox.cliSyncedAt
                                ? formatAccessTimestamp(sandbox.cliSyncedAt, timestampFormat)
                                : gt`Never`}
                            </Var>
                          </T>
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setCollaboratorSandboxId(sandbox.id)}
                      >
                        <UsersIcon />
                        <T>
                          Collaborators (<Var>{sandbox.activeCollaboratorSessions}</Var>)
                        </T>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!permissions.canSync || isBusy}
                        onClick={() =>
                          void runSandboxAction(sandbox.id, gt`Shared space synced`, () =>
                            actions.syncNow(sandbox.id),
                          )
                        }
                      >
                        <RefreshCwIcon />
                        <T>Sync Now</T>
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-2 text-muted-foreground text-xs sm:grid-cols-2 lg:grid-cols-4">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-medium text-foreground">
                        <T>Container</T>
                      </span>
                      <code dir="ltr" className="truncate font-mono">
                        {sandbox.containerName}
                      </code>
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-medium text-foreground">
                        <T>Share link</T>
                      </span>
                      {sandbox.activeShareLinks && sandbox.activeShareLinks.length > 0 ? (
                        <>
                          <code dir="ltr" className="truncate font-mono">
                            {sandbox.activeShareLinks[0]!.pairingUrl}
                          </code>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Copy share link`}
                            onClick={() =>
                              void copyToClipboard(
                                sandbox.activeShareLinks![0]!.pairingUrl,
                                sandbox.id,
                              )
                            }
                          >
                            {isCopied && copiedKey === sandbox.id ? <CheckIcon /> : <CopyIcon />}
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={!canOpenCreateShare || dockerUnavailable}
                          onClick={() => {
                            setCreateShareSpaceId(sandbox.id);
                            setCreateShareOpen(true);
                          }}
                        >
                          <Link2Icon />
                          <T>New link</T>
                        </Button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">
                        <T>CLI</T>
                      </span>
                      <span className="font-mono">{sandbox.cliVersion ?? gt`None`}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">
                        <T>Disk</T>
                      </span>
                      <span className="tabular-nums">
                        {sandbox.diskUsageBytes !== null
                          ? formatBytes(sandbox.diskUsageBytes)
                          : gt`Unknown`}
                      </span>
                    </div>
                  </div>

                  {sandbox.lastError ? (
                    <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive-foreground text-xs">
                      {sandbox.lastError}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5 border-t pt-3">
                    {sandbox.status === "missing" ? null : sandbox.status === "running" ||
                      sandbox.status === "starting" ? (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={!permissions.canStop || isBusy}
                          onClick={() =>
                            void runSandboxAction(sandbox.id, gt`Shared space stopped`, () =>
                              actions.stop(sandbox.id),
                            )
                          }
                        >
                          <SquareIcon />
                          <T>Stop</T>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={!permissions.canRestart || isBusy}
                          onClick={() =>
                            void runSandboxAction(sandbox.id, gt`Shared space restarted`, () =>
                              actions.restart(sandbox.id),
                            )
                          }
                        >
                          <RotateCcwIcon />
                          <T>Restart</T>
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={!permissions.canStart || isBusy}
                        onClick={() =>
                          void runSandboxAction(sandbox.id, gt`Shared space started`, () =>
                            actions.start(sandbox.id),
                          )
                        }
                      >
                        <PlayIcon />
                        <T>Start</T>
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!permissions.canRecreate || isBusy}
                      onClick={() =>
                        void runSandboxAction(sandbox.id, gt`Shared space recreated`, () =>
                          actions.recreate(sandbox.id),
                        )
                      }
                    >
                      <RotateCcwIcon />
                      <T>Recreate</T>
                    </Button>

                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!permissions.canReset || isBusy}
                      onClick={() => setConfirmAction({ kind: "reset", sandbox })}
                    >
                      <RotateCcwIcon />
                      <T>Reset Workspaces</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!permissions.canDelete || isBusy}
                      onClick={() => setConfirmAction({ kind: "delete", sandbox })}
                    >
                      <Trash2Icon />
                      <T>Delete</T>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      {createShareOpen ? (
        props.createSharePreview ? (
          <ShareSessionDialogView
            open
            onOpenChange={(open) => {
              if (!open) {
                setCreateShareOpen(false);
                setCreateShareSpaceId(undefined);
              }
            }}
            initialSpaceId={createShareSpaceId}
            isSignedIn={props.createSharePreview.isSignedIn}
            getRelayAccessToken={props.createSharePreview.getRelayAccessToken}
            health={health}
            spaces={sandboxes}
            providers={props.providers}
            canCreateSpace={permissions.canCreate ?? true}
            canCreateGrant={permissions.canCreateGrant ?? true}
            actions={props.createSharePreview.actions}
          />
        ) : (
          <ShareSessionDialog
            environmentId={environmentId}
            initialSpaceId={createShareSpaceId}
            onClose={() => {
              setCreateShareOpen(false);
              setCreateShareSpaceId(undefined);
            }}
          />
        )
      ) : null}

      {collaboratorSandbox ? (
        props.collaboratorPreview ? (
          <SandboxCollaboratorDialogView
            open
            onOpenChange={(open) => {
              if (!open) setCollaboratorSandboxId(null);
            }}
            sandbox={collaboratorSandbox}
            providers={props.providers}
            sessions={props.collaboratorPreview.sessions}
            sharedUsageByLink={props.collaboratorPreview.sharedUsageByLink}
            permissions={props.collaboratorPreview.permissions}
            actions={props.collaboratorPreview.actions}
            onCreateShareLink={() => {
              const targetId = collaboratorSandbox.id;
              setCollaboratorSandboxId(null);
              setCreateShareSpaceId(targetId);
              setCreateShareOpen(true);
            }}
          />
        ) : (
          <SandboxCollaboratorDialog
            key={`${environmentId}:${collaboratorSandbox.id}`}
            open
            onOpenChange={(open) => {
              if (!open) setCollaboratorSandboxId(null);
            }}
            environmentId={environmentId}
            sandbox={collaboratorSandbox}
            providers={props.providers}
            onCreateShareLink={() => {
              const targetId = collaboratorSandbox.id;
              setCollaboratorSandboxId(null);
              setCreateShareSpaceId(targetId);
              setCreateShareOpen(true);
            }}
          />
        )
      ) : null}

      <AlertDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAction?.kind === "delete" ? (
                <T>
                  Delete <Var>{confirmAction.sandbox.name}</Var>?
                </T>
              ) : (
                <T>
                  Reset workspaces in <Var>{confirmAction?.sandbox.name}</Var>?
                </T>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction?.kind === "delete" ? (
                <T>
                  This stops and removes the shared space, revokes collaborator sessions, and clears
                  its state.
                </T>
              ) : (
                <T>
                  This deletes all workspace files inside this shared space while keeping its
                  pairing links intact.
                </T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" onClick={() => void handleConfirmAction()}>
              {confirmAction?.kind === "delete" ? gt`Delete` : gt`Reset Workspaces`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}
