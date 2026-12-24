import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { T3ImportResult, T3ImportStatus } from "@t3tools/contracts/t3Import";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { CheckCircle2Icon, DownloadIcon, FolderInputIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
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
import { SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

interface T3ImportSelection {
  readonly includeSettings: boolean;
  readonly includeHistory: boolean;
  readonly includeBots: boolean;
}

function defaultSelectionForStatus(status: T3ImportStatus): T3ImportSelection {
  return {
    includeSettings: status.categories.settings.available,
    includeHistory: status.categories.history.available,
    includeBots: status.categories.bots.available,
  };
}

function formatImportError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  return fallback;
}

function T3ImportCategoryList({
  status,
  selection,
  disabled,
  onChange,
}: {
  readonly status: T3ImportStatus;
  readonly selection: T3ImportSelection;
  readonly disabled: boolean;
  readonly onChange: (next: T3ImportSelection) => void;
}) {
  const gt = useGT();
  const categories = [
    {
      key: "includeSettings" as const,
      checked: selection.includeSettings,
      available: status.categories.settings.available,
      count: status.categories.settings.itemCount,
      title: gt`Settings, keybindings & secrets`,
      description: gt`Preferences, themes, custom keybindings, saved providers, and local credentials.`,
    },
    {
      key: "includeHistory" as const,
      checked: selection.includeHistory,
      available: status.categories.history.available,
      count: status.categories.history.itemCount,
      title: gt`Projects & chat history`,
      description: gt`Workspaces, threads, checkpoints, and message attachments.`,
    },
    {
      key: "includeBots" as const,
      checked: selection.includeBots,
      available: status.categories.bots.available,
      count: status.categories.bots.itemCount,
      title: gt`Bots, channels & workflows`,
      description: gt`Configured bots, channel conversations, extensions, and local skills.`,
    },
  ];

  return (
    <div className="flex flex-col gap-2">
      {categories.map((category) => {
        const isDisabled = disabled || !category.available;
        return (
          <label
            key={category.key}
            className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5 transition-colors hover:bg-muted/40 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60"
          >
            <Checkbox
              checked={category.available && category.checked}
              disabled={isDisabled}
              onCheckedChange={(checked) =>
                onChange({
                  ...selection,
                  [category.key]: Boolean(checked),
                })
              }
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-foreground">{category.title}</span>
                <Badge variant="outline" size="sm">
                  {category.available ? gt`${{ count: category.count }} items` : gt`Not found`}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">{category.description}</p>
            </div>
          </label>
        );
      })}
    </div>
  );
}

function T3ImportResultNotice({ result }: { readonly result: T3ImportResult }) {
  const gt = useGT();
  return (
    <div className="rounded-lg border border-border bg-muted/35 p-3 text-xs text-foreground">
      <div className="flex items-center gap-2 font-medium">
        <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
        <span>{gt`Imported ${{ count: result.importedItems.length }} items from T3 Code.`}</span>
      </div>
      {result.backupDir ? (
        <p className="mt-1.5 text-muted-foreground">
          {gt`Previous Bud Code files were backed up to ${{ path: result.backupDir }}.`}
        </p>
      ) : null}
      {result.autoRestarting ? (
        <p className="mt-1.5 text-muted-foreground">
          <T>
            Reloading the local Bud Code service automatically. Your imported projects, history, and
            bots will appear in a moment.
          </T>
        </p>
      ) : result.requiresRestart ? (
        <p className="mt-1.5 text-muted-foreground">
          <T>
            Restart Bud Code (or restart the Bud Code server) so imported settings, history, and
            bots take effect.
          </T>
        </p>
      ) : null}
    </div>
  );
}

function T3CodeImportSectionBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const statusAtom = serverEnvironment.t3ImportStatus({ environmentId, input: {} });
  const statusResult = useAtomValue(statusAtom);
  const refreshStatus = useAtomRefresh(statusAtom);
  const canImport = useAtomValue(serverEnvironment.importFromT3.permissionAtom(environmentId));
  const runImport = useAtomCommand(serverEnvironment.importFromT3, { reportFailure: false });

  const status = AsyncResult.getOrElse(statusResult, () => null);
  const [customSelection, setCustomSelection] = useState<T3ImportSelection | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<T3ImportResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selection =
    customSelection ??
    (status
      ? defaultSelectionForStatus(status)
      : { includeSettings: true, includeHistory: true, includeBots: true });

  const hasSelection =
    (status?.categories.settings.available && selection.includeSettings) ||
    (status?.categories.history.available && selection.includeHistory) ||
    (status?.categories.bots.available && selection.includeBots);

  const handleImport = async () => {
    if (!status || !hasSelection || importing) return;
    setImporting(true);
    setErrorMessage(null);
    setResult(null);
    const outcome = await runImport({
      environmentId,
      input: {
        includeSettings: status.categories.settings.available && selection.includeSettings,
        includeHistory: status.categories.history.available && selection.includeHistory,
        includeBots: status.categories.bots.available && selection.includeBots,
      },
    });
    if (outcome._tag === "Success") {
      setResult(outcome.value);
      refreshStatus();
    } else {
      setErrorMessage(
        formatImportError(
          squashAtomCommandFailure(outcome),
          gt`Failed to import data from T3 Code.`,
        ),
      );
    }
    setImporting(false);
  };

  return (
    <SettingsSection
      id="t3-code-import"
      title={gt`Import from T3 Code`}
      description={gt`Copy settings, projects, chat history, bots, and channels from an existing T3 Code installation on this machine. Your T3 Code data is never modified.`}
    >
      <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card/50 p-4">
        {AsyncResult.isInitial(statusResult) ? (
          <p className="text-xs text-muted-foreground">
            <T>Checking for local T3 Code data…</T>
          </p>
        ) : !status || !status.available ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">
                <T>No local T3 Code data detected</T>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {status
                  ? gt`Looked for existing T3 Code data in ${{ path: status.sourceDir }}.`
                  : gt`Could not inspect the local T3 Code data directory on this environment.`}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => refreshStatus()}>
              <RefreshCwIcon className="size-3.5" />
              <T>Re-check</T>
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <FolderInputIcon className="size-3.5 shrink-0" />
                <span className="truncate font-mono">{status.sourceDir}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" size="sm">
                  <T>Read-only copy</T>
                </Badge>
                {status.alreadyImported ? (
                  <Badge variant="secondary" size="sm">
                    <T>Imported</T>
                  </Badge>
                ) : null}
              </div>
            </div>

            <T3ImportCategoryList
              status={status}
              selection={selection}
              disabled={importing || !canImport}
              onChange={setCustomSelection}
            />

            {result ? <T3ImportResultNotice result={result} /> : null}
            {errorMessage ? (
              <p className="text-xs text-destructive" role="alert">
                {errorMessage}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-xs text-muted-foreground">
                <T>Existing Bud Code files are backed up automatically before overwriting.</T>
              </p>
              <Button
                size="sm"
                disabled={!canImport || !hasSelection || importing}
                onClick={() => void handleImport()}
              >
                <DownloadIcon className="size-3.5" />
                {importing ? <T>Importing…</T> : <T>Import from T3 Code</T>}
              </Button>
            </div>
          </>
        )}
      </div>
    </SettingsSection>
  );
}

export function T3CodeImportSection() {
  const { environment, connectedEnvironments } = useSettingsScope();
  const environmentId =
    environment?.environmentId ?? connectedEnvironments[0]?.environmentId ?? null;
  if (environmentId === null) return null;
  return <T3CodeImportSectionBody environmentId={environmentId} />;
}

function T3CodeFirstLaunchImportDialogInner({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const statusAtom = serverEnvironment.t3ImportStatus({ environmentId, input: {} });
  const statusResult = useAtomValue(statusAtom);
  const refreshStatus = useAtomRefresh(statusAtom);
  const canImport = useAtomValue(serverEnvironment.importFromT3.permissionAtom(environmentId));
  const runImport = useAtomCommand(serverEnvironment.importFromT3, { reportFailure: false });
  const runDismiss = useAtomCommand(serverEnvironment.dismissT3Import, { reportFailure: false });

  const status = AsyncResult.getOrElse(statusResult, () => null);
  const [closedLocally, setClosedLocally] = useState(false);
  const [customSelection, setCustomSelection] = useState<T3ImportSelection | null>(null);
  const [importing, setImporting] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [result, setResult] = useState<T3ImportResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const shouldPrompt =
    status !== null &&
    status.available &&
    status.targetIsFresh &&
    !status.alreadyImported &&
    !status.dismissed &&
    canImport;

  const open = !closedLocally && (shouldPrompt || result !== null);
  if (!open || status === null) return null;

  const selection = customSelection ?? defaultSelectionForStatus(status);
  const hasSelection =
    (status.categories.settings.available && selection.includeSettings) ||
    (status.categories.history.available && selection.includeHistory) ||
    (status.categories.bots.available && selection.includeBots);

  const handleDismiss = async () => {
    if (dismissing || importing) return;
    setDismissing(true);
    const outcome = await runDismiss({ environmentId, input: {} });
    if (outcome._tag === "Success") {
      refreshStatus();
    }
    setDismissing(false);
    setClosedLocally(true);
  };

  const handleImport = async () => {
    if (!hasSelection || importing) return;
    setImporting(true);
    setErrorMessage(null);
    const outcome = await runImport({
      environmentId,
      input: {
        includeSettings: status.categories.settings.available && selection.includeSettings,
        includeHistory: status.categories.history.available && selection.includeHistory,
        includeBots: status.categories.bots.available && selection.includeBots,
      },
    });
    if (outcome._tag === "Success") {
      setResult(outcome.value);
      refreshStatus();
    } else {
      setErrorMessage(
        formatImportError(
          squashAtomCommandFailure(outcome),
          gt`Failed to import data from T3 Code.`,
        ),
      );
    }
    setImporting(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (result !== null) {
            setClosedLocally(true);
          } else {
            void handleDismiss();
          }
        }
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Import from T3 Code</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Found existing T3 Code data on this computer. Bring your settings, projects, chat
              history, bots, and channels into Bud Code without changing T3 Code.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <FolderInputIcon className="size-3.5 shrink-0" />
              <span className="truncate font-mono">{status.sourceDir}</span>
            </div>

            {result ? (
              <T3ImportResultNotice result={result} />
            ) : (
              <T3ImportCategoryList
                status={status}
                selection={selection}
                disabled={importing}
                onChange={setCustomSelection}
              />
            )}

            {errorMessage ? (
              <p className="text-xs text-destructive" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          {result ? (
            <Button onClick={() => setClosedLocally(true)}>
              <T>Done</T>
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={importing || dismissing}
                onClick={() => void handleDismiss()}
              >
                <T>Not now</T>
              </Button>
              <Button
                disabled={!hasSelection || importing || dismissing}
                onClick={() => void handleImport()}
              >
                <DownloadIcon className="size-3.5" />
                {importing ? <T>Importing…</T> : <T>Import from T3 Code</T>}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function T3CodeFirstLaunchImportDialog({
  disabled = false,
}: {
  readonly disabled?: boolean;
}) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  if (disabled || primaryEnvironmentId === null) return null;
  return <T3CodeFirstLaunchImportDialogInner environmentId={primaryEnvironmentId} />;
}

export function T3CodeWelcomeImportBanner({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const statusAtom = serverEnvironment.t3ImportStatus({ environmentId, input: {} });
  const statusResult = useAtomValue(statusAtom);
  const refreshStatus = useAtomRefresh(statusAtom);
  const canImport = useAtomValue(serverEnvironment.importFromT3.permissionAtom(environmentId));
  const runImport = useAtomCommand(serverEnvironment.importFromT3, { reportFailure: false });
  const runDismiss = useAtomCommand(serverEnvironment.dismissT3Import, { reportFailure: false });

  const status = AsyncResult.getOrElse(statusResult, () => null);
  const [hiddenLocally, setHiddenLocally] = useState(false);
  const [customSelection, setCustomSelection] = useState<T3ImportSelection | null>(null);
  const [importing, setImporting] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [result, setResult] = useState<T3ImportResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (
    hiddenLocally ||
    status === null ||
    !status.available ||
    !canImport ||
    (result === null && (status.alreadyImported || status.dismissed))
  ) {
    return null;
  }

  const selection = customSelection ?? defaultSelectionForStatus(status);
  const hasSelection =
    (status.categories.settings.available && selection.includeSettings) ||
    (status.categories.history.available && selection.includeHistory) ||
    (status.categories.bots.available && selection.includeBots);

  const handleDismiss = async () => {
    if (dismissing || importing) return;
    setDismissing(true);
    const outcome = await runDismiss({ environmentId, input: {} });
    if (outcome._tag === "Success") {
      refreshStatus();
    }
    setDismissing(false);
    setHiddenLocally(true);
  };

  const handleImport = async () => {
    if (!hasSelection || importing) return;
    setImporting(true);
    setErrorMessage(null);
    const outcome = await runImport({
      environmentId,
      input: {
        includeSettings: status.categories.settings.available && selection.includeSettings,
        includeHistory: status.categories.history.available && selection.includeHistory,
        includeBots: status.categories.bots.available && selection.includeBots,
      },
    });
    if (outcome._tag === "Success") {
      setResult(outcome.value);
      refreshStatus();
    } else {
      setErrorMessage(
        formatImportError(
          squashAtomCommandFailure(outcome),
          gt`Failed to import data from T3 Code.`,
        ),
      );
    }
    setImporting(false);
  };

  return (
    <section className="mb-8 flex flex-col gap-3 rounded-xl border border-border bg-card/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              <T>Import from T3 Code</T>
            </h2>
            <Badge variant="outline" size="sm">
              <T>Read-only copy</T>
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            <T>
              Found existing T3 Code data on this computer. Bring your settings, projects, chat
              history, bots, and channels into Bud Code without changing T3 Code.
            </T>
          </p>
        </div>
      </div>

      {result ? (
        <T3ImportResultNotice result={result} />
      ) : (
        <T3ImportCategoryList
          status={status}
          selection={selection}
          disabled={importing}
          onChange={setCustomSelection}
        />
      )}

      {errorMessage ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="truncate font-mono text-xs text-muted-foreground">{status.sourceDir}</span>
        <div className="flex items-center gap-2">
          {result ? (
            <Button size="sm" variant="outline" onClick={() => setHiddenLocally(true)}>
              <T>Done</T>
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={importing || dismissing}
                onClick={() => void handleDismiss()}
              >
                <T>Not now</T>
              </Button>
              <Button
                size="sm"
                disabled={!hasSelection || importing || dismissing}
                onClick={() => void handleImport()}
              >
                <DownloadIcon className="size-3.5" />
                {importing ? <T>Importing…</T> : <T>Import from T3 Code</T>}
              </Button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
