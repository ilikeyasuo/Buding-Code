import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { buildModelPolicyFromKeys, deriveModelOptions } from "@t3tools/client-runtime/sandbox";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  SandboxCollaboratorGrantInput,
  SandboxCollaboratorGrantResult,
  SandboxDockerHealth,
  SandboxId,
  SandboxStatus,
  SandboxSummary,
} from "@t3tools/contracts/sandbox";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { AlertTriangleIcon, CheckIcon, CopyIcon, Link2Icon, RefreshCwIcon } from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { useAuth } from "../../cloud/accountAuth";
import { resolveRelayClerkTokenOptions } from "../../cloud/publicConfig";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { sandboxEnvironment } from "../../state/sandbox";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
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
import { stackedThreadToast, toastManager } from "../ui/toast";
import { shareSessionDialog } from "./shareSessionDialogState";

const NEW_SHARED_SPACE_TARGET = "__new__";

const EXPIRY_OPTIONS = [
  { value: "4", hours: 4 },
  { value: "24", hours: 24 },
  { value: "168", hours: 168 },
  { value: "never", hours: null },
] as const;

const selectThreadTitle = (thread: EnvironmentThreadStructure | null) =>
  thread?.projection.thread.title ?? null;

function formatGrantExpiry(value: DateTime.Utc): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(DateTime.toDate(value));
}

function defaultSpaceTarget(spaces: ReadonlyArray<SandboxSummary>): string {
  const running = spaces.find((space) => space.status === "running");
  return running?.id ?? spaces[0]?.id ?? NEW_SHARED_SPACE_TARGET;
}

export interface ShareSessionDialogActions {
  readonly checkHealth: () => Promise<void>;
  readonly createSpace: (input: {
    readonly name: string;
    readonly relayAccessToken?: string;
  }) => Promise<
    | { readonly _tag: "Success"; readonly value: SandboxSummary }
    | { readonly _tag: "Failure"; readonly error: string | null }
  >;
  readonly startSpace: (sandboxId: SandboxId, relayAccessToken?: string) => Promise<boolean>;
  readonly recreateSpace: (sandboxId: SandboxId, relayAccessToken?: string) => Promise<boolean>;
  readonly createGrant: (
    input: SandboxCollaboratorGrantInput,
  ) => Promise<
    | { readonly _tag: "Success"; readonly value: SandboxCollaboratorGrantResult }
    | { readonly _tag: "Failure"; readonly error: string | null }
  >;
}

export function ShareSessionDialogHost() {
  const request = useAtomValue(shareSessionDialog.atom);
  if (request === null) return null;
  const close = () => shareSessionDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ShareSessionDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function ShareSessionDialog(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const { isSignedIn, getToken } = useAuth();
  const { environmentId, threadId } = props.threadRef;

  const threadTitle = useAtomValue(
    environmentThreadDetails.quietThreadAtom(props.threadRef),
    selectThreadTitle,
  );
  const healthResult = useAtomValue(sandboxEnvironment.health({ environmentId, input: {} }));
  const listResult = useAtomValue(sandboxEnvironment.list({ environmentId, input: {} }));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const health = healthResult._tag === "Success" ? healthResult.value : null;
  const spaces = listResult._tag === "Success" ? listResult.value : [];

  const canCreateSpace = useAtomValue(sandboxEnvironment.create.permissionAtom(environmentId));
  const canCreateGrant = useAtomValue(
    sandboxEnvironment.createCollaboratorGrant.permissionAtom(environmentId),
  );

  const checkHealthCmd = useAtomCommand(sandboxEnvironment.checkHealth, { reportFailure: false });
  const createCmd = useAtomCommand(sandboxEnvironment.create, { reportFailure: false });
  const startCmd = useAtomCommand(sandboxEnvironment.start, { reportFailure: false });
  const recreateCmd = useAtomCommand(sandboxEnvironment.recreate, { reportFailure: false });
  const createGrantCmd = useAtomCommand(sandboxEnvironment.createCollaboratorGrant, {
    reportFailure: false,
  });

  const readRelayAccessToken = async (): Promise<string | undefined> => {
    if (!isSignedIn) return undefined;
    try {
      return (await getToken(resolveRelayClerkTokenOptions())) ?? undefined;
    } catch {
      return undefined;
    }
  };

  const actions: ShareSessionDialogActions = {
    checkHealth: async () => {
      await checkHealthCmd({ environmentId, input: {} });
    },
    createSpace: async (input) => {
      const result = await createCmd({ environmentId, input });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return { _tag: "Failure", error: null };
        const err = squashAtomCommandFailure(result);
        return { _tag: "Failure", error: thrownErrorMessage(err, m) ?? "" };
      }
      return { _tag: "Success", value: result.value };
    },
    startSpace: async (sandboxId, relayAccessToken) => {
      const result = await startCmd({
        environmentId,
        input: { sandboxId, ...(relayAccessToken ? { relayAccessToken } : {}) },
      });
      return result._tag === "Success";
    },
    recreateSpace: async (sandboxId, relayAccessToken) => {
      const result = await recreateCmd({
        environmentId,
        input: { sandboxId, ...(relayAccessToken ? { relayAccessToken } : {}) },
      });
      return result._tag === "Success";
    },
    createGrant: async (input) => {
      const result = await createGrantCmd({ environmentId, input });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return { _tag: "Failure", error: null };
        const err = squashAtomCommandFailure(result);
        return { _tag: "Failure", error: thrownErrorMessage(err, m) ?? "" };
      }
      return { _tag: "Success", value: result.value };
    },
  };

  return (
    <ShareSessionDialogView
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      threadId={threadId}
      threadTitle={threadTitle}
      isSignedIn={Boolean(isSignedIn)}
      getRelayAccessToken={readRelayAccessToken}
      health={health}
      spaces={spaces}
      providers={providers}
      canCreateSpace={canCreateSpace}
      canCreateGrant={canCreateGrant}
      actions={actions}
    />
  );
}

export function ShareSessionDialogView(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly threadId: ScopedThreadRef["threadId"];
  readonly threadTitle: string | null;
  readonly isSignedIn: boolean;
  readonly getRelayAccessToken: () => Promise<string | undefined>;
  readonly health: SandboxDockerHealth | null;
  readonly spaces: ReadonlyArray<SandboxSummary>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canCreateSpace: boolean;
  readonly canCreateGrant: boolean;
  readonly actions: ShareSessionDialogActions;
}) {
  const gt = useGT();
  const idPrefix = useId();
  const modelOptions = deriveModelOptions(props.providers);

  const [rechecking, setRechecking] = useState(false);
  const [spaceTarget, setSpaceTarget] = useState<string>(() => defaultSpaceTarget(props.spaces));
  const [newSpaceName, setNewSpaceName] = useState("");
  const [label, setLabel] = useState("");
  const [expiryValue, setExpiryValue] = useState("24");
  const [selectedModelKeysOverride, setSelectedModelKeysOverride] = useState<Set<string> | null>(
    null,
  );
  const selectedModelKeys =
    selectedModelKeysOverride ?? new Set(modelOptions.map((option) => option.key));
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdGrant, setCreatedGrant] = useState<SandboxCollaboratorGrantResult | null>(null);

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

  const expiryLabel = (value: string) =>
    value === "4"
      ? gt`4 hours`
      : value === "168"
        ? gt`7 days`
        : value === "never"
          ? gt`Never`
          : gt`24 hours`;

  const toggleModelKey = (target: Set<string>, key: string, checked: boolean) => {
    const next = new Set(target);
    if (checked) next.add(key);
    else next.delete(key);
    return next;
  };

  const effectiveTarget =
    spaceTarget === NEW_SHARED_SPACE_TARGET ||
    props.spaces.some((space) => space.id === spaceTarget)
      ? spaceTarget
      : defaultSpaceTarget(props.spaces);
  const creatingNewSpace = effectiveTarget === NEW_SHARED_SPACE_TARGET;
  const selectedExistingSpace = creatingNewSpace
    ? null
    : (props.spaces.find((space) => space.id === effectiveTarget) ?? null);

  const dockerUnavailable = props.health !== null && !props.health.available;
  const needsSignInForLink =
    !props.isSignedIn && (creatingNewSpace || !selectedExistingSpace?.publicUrl);

  const handleRecheck = async () => {
    setRechecking(true);
    await props.actions.checkHealth();
    setRechecking(false);
  };

  const handleSubmit = async () => {
    if (!props.canCreateGrant || creating || dockerUnavailable || selectedModelKeys.size === 0) {
      return;
    }
    if (creatingNewSpace && !props.canCreateSpace) return;
    setCreating(true);
    setFormError(null);

    const relayAccessToken = await props.getRelayAccessToken();
    let targetSandboxId: SandboxId;

    if (creatingNewSpace) {
      if (!relayAccessToken) {
        setCreating(false);
        setFormError(
          gt`Sign in to your Bud Code account first so the shared link can use your domain.`,
        );
        return;
      }
      const created = await props.actions.createSpace({
        name: newSpaceName.trim() || gt`Shared Sessions`,
        relayAccessToken,
      });
      if (created._tag === "Failure") {
        setCreating(false);
        if (created.error !== null) {
          setFormError(created.error || gt`Could not create shared space.`);
        }
        return;
      }
      targetSandboxId = created.value.id;
      setSpaceTarget(targetSandboxId);
      setNewSpaceName("");
    } else if (selectedExistingSpace) {
      targetSandboxId = selectedExistingSpace.id;
      if (selectedExistingSpace.status === "missing") {
        const recreated = await props.actions.recreateSpace(
          selectedExistingSpace.id,
          relayAccessToken,
        );
        if (!recreated) {
          setCreating(false);
          setFormError(gt`Could not restore the shared space before creating a link.`);
          return;
        }
      } else if (selectedExistingSpace.status !== "running") {
        const started = await props.actions.startSpace(selectedExistingSpace.id, relayAccessToken);
        if (!started) {
          setCreating(false);
          setFormError(gt`Could not start the shared space before creating a link.`);
          return;
        }
      }
    } else {
      setCreating(false);
      return;
    }

    const trimmedLabel = label.trim();
    const matchedOption = EXPIRY_OPTIONS.find((option) => option.value === expiryValue);
    const hours = matchedOption ? matchedOption.hours : 24;
    const grantResult = await props.actions.createGrant({
      sandboxId: targetSandboxId,
      ...(trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
      modelPolicy: buildModelPolicyFromKeys(selectedModelKeys, modelOptions),
      expiresInHours: hours,
      sourceThreadId: props.threadId,
    });
    setCreating(false);
    if (grantResult._tag === "Failure") {
      if (grantResult.error !== null) {
        setFormError(grantResult.error || gt`Could not create share link.`);
      }
      return;
    }
    setCreatedGrant(grantResult.value);
    setLabel("");
    toastManager.add(stackedThreadToast({ type: "success", title: gt`Share link created` }));
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Share session</T>
          </DialogTitle>
          <DialogDescription>
            {props.threadTitle ? (
              <T>
                Copies messages from <Var>{props.threadTitle}</Var> into an isolated shared space on
                your domain. Local files on this computer are never exposed.
              </T>
            ) : (
              <T>
                Copies this conversation into an isolated shared space on your domain. Local files
                on this computer are never exposed.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {dockerUnavailable ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3"
              >
                <div className="flex min-w-0 items-start gap-2">
                  <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium text-xs">
                      <T>Docker or OrbStack unavailable</T>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {props.health?.detail ??
                        gt`Start Docker or OrbStack and recheck to share sessions.`}
                    </span>
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={rechecking}
                  onClick={() => void handleRecheck()}
                >
                  <RefreshCwIcon />
                  {rechecking ? gt`Checking…` : gt`Recheck`}
                </Button>
              </div>
            ) : null}

            {needsSignInForLink ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs"
              >
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                <span>
                  <T>
                    Sign in to your Bud Code account first so this shared session can be linked to
                    your domain.
                  </T>
                </span>
              </div>
            ) : null}

            {props.spaces.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${idPrefix}-space`}>
                  <T>Shared space</T>
                </Label>
                <Select
                  value={effectiveTarget}
                  onValueChange={(value) => {
                    if (value) setSpaceTarget(value);
                  }}
                  items={[
                    ...props.spaces.map((space) => ({
                      value: space.id,
                      label: `${space.name} (${statusLabel(space.status)})`,
                    })),
                    ...(props.canCreateSpace
                      ? [{ value: NEW_SHARED_SPACE_TARGET, label: gt`New shared space…` }]
                      : []),
                  ]}
                >
                  <SelectTrigger id={`${idPrefix}-space`} aria-label={gt`Shared space`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {props.spaces.map((space) => (
                      <SelectItem key={space.id} value={space.id}>
                        {space.name} ({statusLabel(space.status)})
                      </SelectItem>
                    ))}
                    {props.canCreateSpace ? (
                      <SelectItem value={NEW_SHARED_SPACE_TARGET}>
                        <T>New shared space…</T>
                      </SelectItem>
                    ) : null}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            {creatingNewSpace && props.spaces.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${idPrefix}-space-name`}>
                  <T>Shared space name</T>
                </Label>
                <Input
                  id={`${idPrefix}-space-name`}
                  value={newSpaceName}
                  onChange={(event) => setNewSpaceName(event.currentTarget.value)}
                  placeholder={gt`Shared Sessions`}
                  disabled={creating}
                />
              </div>
            ) : null}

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
                  disabled={creating}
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
                      disabled={creating}
                      onClick={() =>
                        setSelectedModelKeysOverride(
                          new Set(modelOptions.map((option) => option.key)),
                        )
                      }
                    >
                      <T>All</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={creating}
                      onClick={() => setSelectedModelKeysOverride(new Set())}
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
                    const checkboxId = `${idPrefix}-model-${encodeURIComponent(option.key)}`;
                    return (
                      <label
                        key={option.key}
                        htmlFor={checkboxId}
                        className="flex cursor-pointer items-center gap-2 text-sm"
                      >
                        <Checkbox
                          id={checkboxId}
                          checked={checked}
                          disabled={creating}
                          onCheckedChange={(value) =>
                            setSelectedModelKeysOverride((current) =>
                              toggleModelKey(
                                current ?? new Set(modelOptions.map((item) => item.key)),
                                option.key,
                                Boolean(value),
                              ),
                            )
                          }
                        />
                        <span className="truncate">{option.label}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              {modelOptions.length > 0 && selectedModelKeys.size === 0 ? (
                <p role="alert" className="text-warning-foreground text-xs">
                  <T>Select at least one model to avoid denying all models.</T>
                </p>
              ) : null}
            </div>

            {formError ? <p className="text-destructive-foreground text-xs">{formError}</p> : null}

            {createdGrant ? (
              <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-xs">
                      <T>Share this pairing link</T>
                    </span>
                    {createdGrant.importedThreadId ? (
                      <Badge size="sm" variant="success">
                        <T>Conversation copied</T>
                      </Badge>
                    ) : null}
                  </div>
                  <span className="text-muted-foreground text-xs">
                    {createdGrant.maxSessionExpiresAt === null ? (
                      <T>Access never expires</T>
                    ) : (
                      <T>
                        Access expires{" "}
                        <Var>{formatGrantExpiry(createdGrant.maxSessionExpiresAt)}</Var>
                      </T>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <code
                    dir="ltr"
                    className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-background px-2 py-1 font-mono text-xs"
                  >
                    {createdGrant.pairingUrl}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void copyToClipboard(createdGrant.pairingUrl, "share-link")}
                  >
                    {isCopied && copiedKey === "share-link" ? <CheckIcon /> : <CopyIcon />}
                    {isCopied && copiedKey === "share-link" ? gt`Copied` : gt`Copy`}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            {createdGrant ? <T>Done</T> : <T>Cancel</T>}
          </Button>
          <Button
            type="button"
            disabled={
              creating ||
              dockerUnavailable ||
              needsSignInForLink ||
              selectedModelKeys.size === 0 ||
              !props.canCreateGrant ||
              (creatingNewSpace && !props.canCreateSpace)
            }
            onClick={() => void handleSubmit()}
          >
            <Link2Icon />
            {creating ? gt`Creating…` : gt`Create share link`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
