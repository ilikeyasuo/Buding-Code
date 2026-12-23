import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { DownloadIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../../branding";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { toastManager } from "../ui/toast";

const DOWNLOAD_PAGE_URL = "https://t3.codes";

export interface UpdateRequiredScreenProps {
  readonly currentVersion?: string | undefined;
  readonly requiredVersion?: string | null | undefined;
  readonly downloadProgress?: number | null | undefined;
  readonly busy?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onUpdate?: (() => Promise<void> | void) | undefined;
  readonly onOpenDownloadPage?: (() => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
}

export function UpdateRequiredScreen({
  currentVersion = APP_VERSION,
  requiredVersion = null,
  downloadProgress = null,
  busy = false,
  errorMessage = null,
  onUpdate,
  onOpenDownloadPage,
  onDismiss,
}: UpdateRequiredScreenProps) {
  const gt = useGT();
  const [updating, setUpdating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const effectiveError = localError ?? errorMessage;
  const working = busy || updating;

  const handleUpdate = async () => {
    if (working) return;
    setLocalError(null);
    if (onUpdate) {
      setUpdating(true);
      const outcome = await Promise.resolve(onUpdate())
        .then(() => ({ ok: true as const }))
        .catch((cause: unknown) => ({
          ok: false as const,
          message: cause instanceof Error ? cause.message : gt`Could not start update.`,
        }));
      setUpdating(false);
      if (!outcome.ok) setLocalError(outcome.message);
      return;
    }
    const bridge = window.desktopBridge;
    if (bridge?.checkForUpdate) {
      setUpdating(true);
      await bridge.checkForUpdate().catch(() => undefined);
      setUpdating(false);
      toastManager.add({ type: "info", title: gt`Checked for updates` });
      return;
    }
    handleOpenDownload();
  };

  const handleOpenDownload = () => {
    if (onOpenDownloadPage) {
      onOpenDownloadPage();
      return;
    }
    void ensureLocalApi()
      .shell.openExternal(DOWNLOAD_PAGE_URL)
      .catch(() => {
        window.open(DOWNLOAD_PAGE_URL, "_blank", "noopener,noreferrer");
      });
  };

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Update required`}
        description={
          requiredVersion
            ? gt`${{ app: APP_DISPLAY_NAME }} ${{ current: currentVersion }} is older than the minimum required version (${{ required: requiredVersion }}). Update to continue.`
            : gt`A newer version of ${{ app: APP_DISPLAY_NAME }} is required to connect cleanly with your server (current version: ${{ current: currentVersion }}).`
        }
      />

      <div className="mt-6 space-y-4 rounded-xl border border-border bg-card p-6">
        {effectiveError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{effectiveError}</span>
          </div>
        ) : null}

        {downloadProgress !== null && downloadProgress >= 0 ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
              <T>Downloading update…</T>
              <span>{Math.min(100, Math.round(downloadProgress))}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${Math.min(100, Math.max(4, Math.round(downloadProgress)))}%` }}
              />
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={working}
            onClick={() => void handleUpdate()}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            {working ? <T>Checking for update…</T> : <T>Update now</T>}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={handleOpenDownload}>
            <DownloadIcon className="size-3.5" aria-hidden />
            <T>Download latest release</T>
          </Button>
          {onDismiss ? (
            <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
              <T>Continue anyway</T>
            </Button>
          ) : (
            <Button size="sm" variant="ghost" render={<Link to="/" />}>
              <T>Return to workspace</T>
            </Button>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          <T>
            Installed version: <Var>{currentVersion}</Var>
          </T>
        </p>
      </div>
    </StandalonePage>
  );
}
