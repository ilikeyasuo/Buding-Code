import { useAtomValue } from "@effect/atom-react";
import { mergeSharedLinkUsage } from "@t3tools/client-runtime/usage/shared-link-usage";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AuthClientSession,
  AuthModelAllowlistEntry,
  AuthModelPolicy,
} from "@t3tools/contracts/auth";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  SandboxCollaboratorGrantInput,
  SandboxCollaboratorGrantResult,
  SandboxSummary,
} from "@t3tools/contracts/sandbox";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageDay } from "@t3tools/contracts/usage";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { CheckIcon, CopyIcon, Link2Icon, PencilIcon, Trash2Icon } from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useUsage } from "../../state/usage";
import { sandboxEnvironment } from "../../state/sandbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";

interface ModelOption {
  readonly key: string;
  readonly providerKind: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly slug: string;
  readonly label: string;
}

const EXPIRY_OPTIONS = [
  { value: "4", hours: 4 },
  { value: "24", hours: 24 },
  { value: "168", hours: 168 },
] as const;

function buildUsageQueryWindow() {
  const now = new Date();
  const since = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const toDay = (date: Date) => UsageDay.make(date.toISOString().slice(0, 10));
  return {
    sinceDay: toDay(since),
    untilDay: toDay(now),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    resolution: "day" as const,
  };
}

function deriveModelOptions(providers: ReadonlyArray<ServerProvider>): readonly ModelOption[] {
  const antigravity = providers.filter((provider) => provider.driver === "antigravity");
  const source = antigravity.length > 0 ? antigravity : providers;
  const options: ModelOption[] = [];
  for (const provider of source) {
    for (const model of provider.models) {
      options.push({
        key: `${provider.driver}\u0000${provider.instanceId}\u0000${model.slug}`,
        providerKind: provider.driver,
        instanceId: provider.instanceId,
        slug: model.slug,
        label: model.name || model.slug,
      });
    }
  }
  return options;
}

function buildModelPolicyFromKeys(
  selectedKeys: ReadonlySet<string>,
  options: ReadonlyArray<ModelOption>,
): AuthModelPolicy {
  const byProvider = new Map<
    string,
    { providerKind: ProviderDriverKind; instanceId: ProviderInstanceId; models: string[] }
  >();
  for (const option of options) {
    if (!selectedKeys.has(option.key)) continue;
    const groupKey = `${option.providerKind}\u0000${option.instanceId}`;
    let group = byProvider.get(groupKey);
    if (!group) {
      group = {
        providerKind: option.providerKind,
        instanceId: option.instanceId,
        models: [],
      };
      byProvider.set(groupKey, group);
    }
    group.models.push(option.slug);
  }
  const allowedModels: AuthModelAllowlistEntry[] = [...byProvider.values()].map((entry) => ({
    providerKind: entry.providerKind,
    instanceId: entry.instanceId,
    models: entry.models,
  }));
  return { allowedModels };
}

function keysFromModelPolicy(
  policy: AuthModelPolicy | undefined,
  options: ReadonlyArray<ModelOption>,
): Set<string> {
  if (!policy) return new Set(options.map((option) => option.key));
  const selected = new Set<string>();
  for (const option of options) {
    const matched = policy.allowedModels.some(
      (entry) =>
        entry.providerKind === option.providerKind &&
        (entry.instanceId === undefined || entry.instanceId === option.instanceId) &&
        entry.models.includes(option.slug),
    );
    if (matched) selected.add(option.key);
  }
  return selected;
}

function countAllowedModels(policy: AuthModelPolicy | undefined): number | null {
  if (!policy) return null;
  return policy.allowedModels.reduce((sum, entry) => sum + entry.models.length, 0);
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
}

export interface SandboxCollaboratorActions {
  readonly createGrant: (
    input: SandboxCollaboratorGrantInput,
  ) => Promise<
    | { readonly _tag: "Success"; readonly value: SandboxCollaboratorGrantResult }
    | { readonly _tag: "Failure"; readonly error: string | null }
  >;
  readonly updateModelPolicy: (input: {
    readonly sessionId: AuthSessionId;
    readonly modelPolicy: AuthModelPolicy | null;
  }) => Promise<boolean>;
  readonly revokeSession: (sessionId: AuthSessionId) => Promise<boolean>;
}

export interface SandboxCollaboratorPermissions {
  readonly canCreateGrant: boolean;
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

  const usage = useUsage(buildUsageQueryWindow());
  const sharedUsageByLink = new Map(
    mergeSharedLinkUsage(
      usage.selectedEnvironments.map((env) => ({
        environmentId: env.environmentId,
        summary: env.summary,
      })),
    ).map((entry) => [entry.pairingLinkId, entry.totalTokens] as const),
  );

  const createGrantCmd = useAtomCommand(sandboxEnvironment.createCollaboratorGrant, {
    reportFailure: false,
  });
  const updateModelPolicyCmd = useAtomCommand(sandboxEnvironment.updateCollaboratorModelPolicy, {
    reportFailure: false,
  });
  const revokeSessionCmd = useAtomCommand(sandboxEnvironment.revokeCollaboratorSession, {
    reportFailure: false,
  });

  const actions: SandboxCollaboratorActions = {
    createGrant: async (input) => {
      const result = await createGrantCmd({ environmentId: props.environmentId, input });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return { _tag: "Failure", error: null };
        const err = squashAtomCommandFailure(result);
        return { _tag: "Failure", error: thrownErrorMessage(err, m) ?? "" };
      }
      return { _tag: "Success", value: result.value };
    },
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
}) {
  const gt = useGT();
  const idPrefix = useId();
  const modelOptions = deriveModelOptions(props.providers);
  const { canCreateGrant, canUpdatePolicy, canRevoke } = props.permissions;

  const [label, setLabel] = useState("");
  const [expiryValue, setExpiryValue] = useState("24");
  const [includeTerminal, setIncludeTerminal] = useState(false);
  const [selectedModelKeys, setSelectedModelKeys] = useState<Set<string>>(
    () => new Set(modelOptions.map((option) => option.key)),
  );
  const [creating, setCreating] = useState(false);
  const [createdGrant, setCreatedGrant] = useState<SandboxCollaboratorGrantResult | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<AuthSessionId | null>(null);
  const [editingKeys, setEditingKeys] = useState<Set<string>>(new Set());
  const [busySessionId, setBusySessionId] = useState<AuthSessionId | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    onCopy: (key) => setCopiedKey(key),
  });

  const expiryLabel = (value: string) =>
    value === "4" ? gt`4 hours` : value === "168" ? gt`7 days` : gt`24 hours`;

  const toggleModelKey = (target: Set<string>, key: string, checked: boolean) => {
    const next = new Set(target);
    if (checked) next.add(key);
    else next.delete(key);
    return next;
  };

  const handleCreateGrant = async () => {
    if (!canCreateGrant || creating) return;
    setCreating(true);
    setFormError(null);
    const trimmedLabel = label.trim();
    const hours = EXPIRY_OPTIONS.find((option) => option.value === expiryValue)?.hours ?? 24;
    const result = await props.actions.createGrant({
      sandboxId: props.sandbox.id,
      ...(trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
      modelPolicy: buildModelPolicyFromKeys(selectedModelKeys, modelOptions),
      expiresInHours: hours,
      includeTerminal,
    });
    setCreating(false);
    if (result._tag === "Failure") {
      if (result.error !== null) {
        setFormError(result.error || gt`Could not create pairing link.`);
      }
      return;
    }
    setCreatedGrant(result.value);
    setLabel("");
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Pairing link created`,
      }),
    );
  };

  const startEditingSession = (session: AuthClientSession) => {
    setEditingSessionId(session.sessionId);
    setEditingKeys(keysFromModelPolicy(session.modelPolicy, modelOptions));
  };

  const handleSaveSessionPolicy = async (sessionId: AuthSessionId) => {
    if (!canUpdatePolicy || busySessionId !== null) return;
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
              Create pairing links with allowed models, edit active session access live, or revoke
              sessions.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6">
            <section className="flex flex-col gap-3 rounded-lg border p-4">
              <h3 className="font-medium text-sm">
                <T>New pairing link</T>
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idPrefix}-label`}>
                    <T>Label</T>
                  </Label>
                  <Input
                    id={`${idPrefix}-label`}
                    value={label}
                    onChange={(event) => setLabel(event.currentTarget.value)}
                    placeholder={gt`Optional collaborator name`}
                    disabled={!canCreateGrant || creating}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idPrefix}-expiry`}>
                    <T>Expires after</T>
                  </Label>
                  <Select
                    value={expiryValue}
                    onValueChange={(value) => {
                      if (value) setExpiryValue(value);
                    }}
                    items={EXPIRY_OPTIONS.map((option) => ({
                      value: option.value,
                      label: expiryLabel(option.value),
                    }))}
                  >
                    <SelectTrigger id={`${idPrefix}-expiry`} aria-label={gt`Expires after`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {EXPIRY_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {expiryLabel(option.value)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>
                    <T>Allowed models</T>
                  </Label>
                  {modelOptions.length > 0 ? (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={!canCreateGrant}
                        onClick={() =>
                          setSelectedModelKeys(new Set(modelOptions.map((option) => option.key)))
                        }
                      >
                        <T>All</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={!canCreateGrant}
                        onClick={() => setSelectedModelKeys(new Set())}
                      >
                        <T>None</T>
                      </Button>
                    </div>
                  ) : null}
                </div>
                {modelOptions.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    <T>No Antigravity models are currently reported on this environment.</T>
                  </p>
                ) : (
                  <div className="grid max-h-40 gap-2 overflow-y-auto rounded-md border p-2.5 sm:grid-cols-2">
                    {modelOptions.map((option) => {
                      const checked = selectedModelKeys.has(option.key);
                      const checkboxId = `${idPrefix}-model-${option.slug}`;
                      return (
                        <label
                          key={option.key}
                          htmlFor={checkboxId}
                          className="flex cursor-pointer items-center gap-2 text-sm"
                        >
                          <Checkbox
                            id={checkboxId}
                            checked={checked}
                            disabled={!canCreateGrant}
                            onCheckedChange={(value) =>
                              setSelectedModelKeys((current) =>
                                toggleModelKey(current, option.key, Boolean(value)),
                              )
                            }
                          />
                          <span className="truncate">{option.label}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <label
                htmlFor={`${idPrefix}-terminal`}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="flex flex-col">
                  <span className="font-medium">
                    <T>Allow terminal access</T>
                  </span>
                  <span className="text-muted-foreground text-xs">
                    <T>
                      Off by default. Lets this collaborator open shell terminals in the sandbox.
                    </T>
                  </span>
                </span>
                <Switch
                  id={`${idPrefix}-terminal`}
                  checked={includeTerminal}
                  disabled={!canCreateGrant}
                  onCheckedChange={setIncludeTerminal}
                />
              </label>

              {formError ? (
                <p className="text-destructive-foreground text-xs">{formError}</p>
              ) : null}

              <div className="flex justify-end">
                <Button
                  type="button"
                  disabled={!canCreateGrant || creating}
                  onClick={() => void handleCreateGrant()}
                >
                  <Link2Icon />
                  {creating ? gt`Creating…` : gt`Create pairing link`}
                </Button>
              </div>

              {createdGrant ? (
                <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
                  <span className="font-medium text-xs">
                    <T>Share this pairing link</T>
                  </span>
                  <div className="flex items-center gap-2">
                    <code
                      dir="ltr"
                      className="min-w-0 flex-1 break-all rounded bg-background px-2 py-1 font-mono text-xs"
                    >
                      {createdGrant.pairingUrl}
                    </code>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void copyToClipboard(createdGrant.pairingUrl, "grant-url")}
                    >
                      {isCopied && copiedKey === "grant-url" ? <CheckIcon /> : <CopyIcon />}
                      {isCopied && copiedKey === "grant-url" ? gt`Copied` : gt`Copy`}
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>

            <section className="flex flex-col gap-3">
              <h3 className="font-medium text-sm">
                <T>Active collaborator sessions</T>
              </h3>
              {props.sessions.length === 0 ? (
                <p className="rounded-lg border p-4 text-center text-muted-foreground text-sm">
                  <T>No active collaborator sessions for this sandbox.</T>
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
                          <div className="flex flex-col gap-2 rounded-md border bg-muted/20 p-3">
                            <div className="grid max-h-36 gap-2 overflow-y-auto sm:grid-cols-2">
                              {modelOptions.map((option) => {
                                const checked = editingKeys.has(option.key);
                                const editId = `${idPrefix}-edit-${session.sessionId}-${option.slug}`;
                                return (
                                  <label
                                    key={option.key}
                                    htmlFor={editId}
                                    className="flex cursor-pointer items-center gap-2 text-xs"
                                  >
                                    <Checkbox
                                      id={editId}
                                      checked={checked}
                                      onCheckedChange={(value) =>
                                        setEditingKeys((current) =>
                                          toggleModelKey(current, option.key, Boolean(value)),
                                        )
                                      }
                                    />
                                    <span className="truncate">{option.label}</span>
                                  </label>
                                );
                              })}
                            </div>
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
                                disabled={!canUpdatePolicy || isBusy}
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
