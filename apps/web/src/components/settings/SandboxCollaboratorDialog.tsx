import { useAtomValue } from "@effect/atom-react";
import {
  buildModelPolicyFromKeys,
  countAllowedModels,
  deriveModelOptions,
  keysFromModelPolicy,
} from "@t3tools/client-runtime/sandbox";
import { mergeSharedLinkUsage } from "@t3tools/client-runtime/usage/shared-link-usage";
import { resolveUsageWindow } from "@t3tools/client-runtime/usage/usage-window-presets";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AuthClientSession, AuthModelPolicy } from "@t3tools/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SandboxSummary } from "@t3tools/contracts/sandbox";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatTokens } from "@t3tools/shared/usageFormat";
import * as DateTime from "effect/DateTime";
import { CheckIcon, CopyIcon, Link2Icon, PencilIcon, Trash2Icon } from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useUsage } from "../../state/usage";
import { sandboxEnvironment } from "../../state/sandbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SandboxModelPicker } from "./SandboxModelPicker";

function formatGrantExpiry(value: DateTime.Utc): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(DateTime.toDate(value));
}

function formatSessionDevice(
  metadata: AuthClientSession["client"],
  subject: string,
): { readonly label: string; readonly os: string | null } {
  return {
    label: metadata.label ?? subject,
    os: metadata.os ?? null,
  };
}

export interface SandboxCollaboratorDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly sandbox: SandboxSummary;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onCreateShareLink?: () => void;
}

export interface SandboxCollaboratorActions {
  readonly updateModelPolicy: (input: {
    readonly sessionId: AuthSessionId;
    readonly modelPolicy: AuthModelPolicy | null;
  }) => Promise<boolean>;
  readonly revokeSession: (sessionId: AuthSessionId) => Promise<boolean>;
  readonly revokeShareLink?: (pairingLinkId: string) => Promise<boolean>;
}

export interface SandboxCollaboratorPermissions {
  readonly canCreateGrant?: boolean;
  readonly canUpdatePolicy: boolean;
  readonly canRevoke: boolean;
}

export function SandboxCollaboratorDialog(props: SandboxCollaboratorDialogProps) {
  const m = useMessages();
  const canCreateGrant = useAtomValue(
    sandboxEnvironment.createCollaboratorGrant.permissionAtom(props.environmentId),
  );
  const canUpdatePolicy = useAtomValue(
    sandboxEnvironment.updateCollaboratorModelPolicy.permissionAtom(props.environmentId),
  );
  const canRevoke = useAtomValue(
    sandboxEnvironment.revokeCollaboratorSession.permissionAtom(props.environmentId),
  );

  const sessionsResult = useAtomValue(
    sandboxEnvironment.listCollaboratorSessions({
      environmentId: props.environmentId,
      input: { sandboxId: props.sandbox.id },
    }),
  );
  const sessions: readonly AuthClientSession[] =
    sessionsResult._tag === "Success" ? sessionsResult.value : [];

  const [usageWindow] = useState(() => resolveUsageWindow("90d"));
  const selectedEnvironmentIds: ReadonlySet<EnvironmentId> = new Set([props.environmentId]);
  const usage = useUsage(usageWindow, selectedEnvironmentIds);
  const sharedUsageByLink = new Map(
    mergeSharedLinkUsage(
      usage.selectedEnvironments
        .filter((env) => env.environmentId === props.environmentId)
        .map((env) => ({
          environmentId: env.environmentId,
          summary: env.summary,
        })),
    )
      .filter((entry) => entry.sandboxId === props.sandbox.id)
      .map((entry) => [entry.pairingLinkId, entry.totalTokens] as const),
  );

  const updateModelPolicyCmd = useAtomCommand(sandboxEnvironment.updateCollaboratorModelPolicy, {
    reportFailure: false,
  });
  const revokeSessionCmd = useAtomCommand(sandboxEnvironment.revokeCollaboratorSession, {
    reportFailure: false,
  });
  const revokeShareLinkCmd = useAtomCommand(sandboxEnvironment.revokeShareLink, {
    reportFailure: false,
  });

  const actions: SandboxCollaboratorActions = {
    updateModelPolicy: async ({ sessionId, modelPolicy }) => {
      const result = await updateModelPolicyCmd({
        environmentId: props.environmentId,
        input: { sandboxId: props.sandbox.id, sessionId, modelPolicy },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return false;
        const err = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m("Could not update allowed models"),
            description: thrownErrorMessage(err, m) ?? m("An error occurred."),
          }),
        );
        return false;
      }
      return true;
    },
    revokeSession: async (sessionId) => {
      const result = await revokeSessionCmd({
        environmentId: props.environmentId,
        input: { sandboxId: props.sandbox.id, sessionId },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return false;
        const err = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m("Could not revoke session"),
            description: thrownErrorMessage(err, m) ?? m("An error occurred."),
          }),
        );
        return false;
      }
      return true;
    },
    revokeShareLink: async (pairingLinkId) => {
      const result = await revokeShareLinkCmd({
        environmentId: props.environmentId,
        input: { sandboxId: props.sandbox.id, pairingLinkId },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return false;
        const err = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m("Could not revoke share link"),
            description: thrownErrorMessage(err, m) ?? m("An error occurred."),
          }),
        );
        return false;
      }
      return true;
    },
  };

  return (
    <SandboxCollaboratorDialogView
      open={props.open}
      onOpenChange={props.onOpenChange}
      sandbox={props.sandbox}
      providers={props.providers}
      sessions={sessions}
      sharedUsageByLink={sharedUsageByLink}
      permissions={{ canCreateGrant, canUpdatePolicy, canRevoke }}
      actions={actions}
      {...(props.onCreateShareLink ? { onCreateShareLink: props.onCreateShareLink } : {})}
    />
  );
}

export function SandboxCollaboratorDialogView(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sandbox: SandboxSummary;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sessions: ReadonlyArray<AuthClientSession>;
  readonly sharedUsageByLink: ReadonlyMap<string, number>;
  readonly permissions: SandboxCollaboratorPermissions;
  readonly actions: SandboxCollaboratorActions;
  readonly onCreateShareLink?: () => void;
}) {
  const gt = useGT();
  const modelOptions = deriveModelOptions(props.providers);
  const { canCreateGrant = true, canUpdatePolicy, canRevoke } = props.permissions;

  const [editingSessionId, setEditingSessionId] = useState<AuthSessionId | null>(null);
  const [editingKeys, setEditingKeys] = useState<Set<string>>(new Set());
  const [busySessionId, setBusySessionId] = useState<AuthSessionId | null>(null);
  const [busyShareLinkId, setBusyShareLinkId] = useState<string | null>(null);
  const activeShareLinks = props.sandbox.activeShareLinks ?? [];

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    onCopy: (key) => setCopiedKey(key),
  });

  const startEditingSession = (session: AuthClientSession) => {
    setEditingSessionId(session.sessionId);
    setEditingKeys(keysFromModelPolicy(session.modelPolicy, modelOptions));
  };

  const handleSaveSessionPolicy = async (sessionId: AuthSessionId) => {
    if (!canUpdatePolicy || busySessionId !== null || editingKeys.size === 0) return;
    setBusySessionId(sessionId);
    const ok = await props.actions.updateModelPolicy({
      sessionId,
      modelPolicy: buildModelPolicyFromKeys(editingKeys, modelOptions),
    });
    setBusySessionId(null);
    if (!ok) return;
    setEditingSessionId(null);
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Allowed models updated`,
      }),
    );
  };

  const handleRevokeSession = async (sessionId: AuthSessionId) => {
    if (!canRevoke || busySessionId !== null) return;
    setBusySessionId(sessionId);
    const ok = await props.actions.revokeSession(sessionId);
    setBusySessionId(null);
    if (!ok) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Session revoked`,
      }),
    );
  };

  const handleRevokeShareLink = async (pairingLinkId: string) => {
    if (!canRevoke || !props.actions.revokeShareLink || busyShareLinkId !== null) return;
    setBusyShareLinkId(pairingLinkId);
    const ok = await props.actions.revokeShareLink(pairingLinkId);
    setBusyShareLinkId(null);
    if (!ok) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Share link revoked`,
      }),
    );
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              Collaborators for <Var>{props.sandbox.name}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Copy or revoke active share links, edit collaborator model access live, or revoke
              sessions.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6">
            <section className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium text-sm">
                  <T>Active share links</T>
                </h3>
                <span className="text-muted-foreground text-xs">
                  <T>Reusable until expired or revoked, copy anytime.</T>
                </span>
              </div>
              {activeShareLinks.length === 0 ? (
                <div className="flex flex-col items-center gap-2 rounded-lg border p-4 text-center">
                  <p className="text-muted-foreground text-sm">
                    <T>No active share links yet.</T>
                  </p>
                  {props.onCreateShareLink && canCreateGrant ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => props.onCreateShareLink?.()}
                    >
                      <Link2Icon />
                      <T>New link</T>
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-col divide-y rounded-lg border">
                  {activeShareLinks.map((link) => {
                    const modelCount = countAllowedModels(link.modelPolicy);
                    const isBusyLink = busyShareLinkId === link.pairingLinkId;
                    return (
                      <div key={link.pairingLinkId} className="flex flex-col gap-2 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate font-medium text-sm">
                              {link.label ?? gt`Unnamed share link`}
                            </span>
                            <span className="text-muted-foreground text-xs">
                              {link.maxSessionExpiresAt === null ? (
                                <T>Access never expires</T>
                              ) : (
                                <T>
                                  Access expires{" "}
                                  <Var>{formatGrantExpiry(link.maxSessionExpiresAt)}</Var>
                                </T>
                              )}
                              {" · "}
                              <T>
                                <Var>{modelCount === null ? gt`All` : String(modelCount)}</Var>{" "}
                                models
                              </T>
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                void copyToClipboard(link.pairingUrl, `link-${link.pairingLinkId}`)
                              }
                            >
                              {isCopied && copiedKey === `link-${link.pairingLinkId}` ? (
                                <CheckIcon />
                              ) : (
                                <CopyIcon />
                              )}
                              {isCopied && copiedKey === `link-${link.pairingLinkId}`
                                ? gt`Copied`
                                : gt`Copy link`}
                            </Button>
                            {props.actions.revokeShareLink ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={!canRevoke || isBusyLink}
                                onClick={() => void handleRevokeShareLink(link.pairingLinkId)}
                              >
                                <Trash2Icon />
                                <T>Revoke</T>
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        <code
                          dir="ltr"
                          className="overflow-x-auto whitespace-nowrap rounded bg-muted/40 px-2 py-1 font-mono text-2xs text-muted-foreground"
                        >
                          {link.pairingUrl}
                        </code>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-3">
              <h3 className="font-medium text-sm">
                <T>Active collaborator sessions</T>
              </h3>
              {props.sessions.length === 0 ? (
                <p className="rounded-lg border p-4 text-center text-muted-foreground text-sm">
                  <T>No active collaborator sessions yet.</T>
                </p>
              ) : (
                <div className="flex flex-col divide-y rounded-lg border">
                  {props.sessions.map((session) => {
                    const tokens = session.pairingLinkId
                      ? (props.sharedUsageByLink.get(session.pairingLinkId) ?? 0)
                      : 0;
                    const modelCount = countAllowedModels(session.modelPolicy);
                    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- AuthClientSession metadata field, not an RPC client
                    const device = formatSessionDevice(session["client"], session.subject);
                    const isEditing = editingSessionId === session.sessionId;
                    const isBusy = busySessionId === session.sessionId;
                    return (
                      <div key={session.sessionId} className="flex flex-col gap-3 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-medium text-sm">{device.label}</span>
                              <Badge
                                size="sm"
                                variant={session.connected ? "success" : "secondary"}
                              >
                                {session.connected ? gt`Connected` : gt`Offline`}
                              </Badge>
                            </div>
                            <span className="text-muted-foreground text-xs">
                              {device.os ? `${device.os} · ` : ""}
                              <T>
                                <Var>{formatTokens(tokens)}</Var> tokens
                              </T>
                              {" · "}
                              <T>
                                <Var>{modelCount === null ? gt`All` : String(modelCount)}</Var>{" "}
                                models
                              </T>
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={!canUpdatePolicy || isBusy}
                              onClick={() =>
                                isEditing ? setEditingSessionId(null) : startEditingSession(session)
                              }
                            >
                              <PencilIcon />
                              {isEditing ? gt`Close` : gt`Edit models`}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={!canRevoke || isBusy}
                              onClick={() => void handleRevokeSession(session.sessionId)}
                            >
                              <Trash2Icon />
                              <T>Revoke</T>
                            </Button>
                          </div>
                        </div>
                        {isEditing ? (
                          <div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3">
                            <SandboxModelPicker
                              options={modelOptions}
                              selectedKeys={editingKeys}
                              onChange={setEditingKeys}
                              disabled={!canUpdatePolicy || isBusy}
                              compact
                              showReasoningHint={false}
                              scopeKey={`edit-${session.sessionId}`}
                            />
                            <div className="flex justify-end gap-2">
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                onClick={() => setEditingSessionId(null)}
                              >
                                <T>Cancel</T>
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                disabled={!canUpdatePolicy || isBusy || editingKeys.size === 0}
                                onClick={() => void handleSaveSessionPolicy(session.sessionId)}
                              >
                                <T>Save models</T>
                              </Button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
