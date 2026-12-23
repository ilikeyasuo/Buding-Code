import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { APP_VERSION } from "../../branding";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ensureLocalApi } from "../../localApi";
import { toastManager } from "../ui/toast";
import { WhatsNewDialog } from "./WhatsNewDialog";
import {
  claimWhatsNewVersion,
  compareReleaseVersions,
  loadWhatsNewReleases,
  readWhatsNewVersion,
  releaseVersion,
  selectWhatsNewReleases,
  summarizeWhatsNew,
  WHATS_NEW_CHANGELOG_URL,
  WHATS_NEW_RELEASES,
  type WhatsNewNotes,
  type WhatsNewRelease,
} from "./WhatsNewReleases";

type OpenRequestListener = () => void;
const openRequestListeners = new Set<OpenRequestListener>();
let mountedOverlayCount = 0;

/**
 * Opens the mounted app-wide What's New overlay if present.
 * Returns false when no `<WhatsNewOverlay />` is currently mounted so callers can open a local fallback.
 */
export function openWhatsNewOverlay(): boolean {
  if (mountedOverlayCount === 0) return false;
  for (const listener of openRequestListeners) listener();
  return true;
}

export interface WhatsNewOverlayProps {
  readonly ready?: boolean;
  readonly currentVersion?: string;
  readonly loadReleases?: (signal?: AbortSignal) => Promise<readonly WhatsNewRelease[]>;
}

interface OverlayState {
  readonly open: boolean;
  readonly version: string;
  readonly previousVersion: string | null;
  readonly notes: WhatsNewNotes;
}

function resolveManualReleaseSelection(
  releases: readonly WhatsNewRelease[],
  version: string,
): { readonly version: string; readonly releases: readonly WhatsNewRelease[] } {
  const exact = selectWhatsNewReleases(releases, version, null);
  if (exact.length > 0) return { version, releases: exact };
  const latest = releases[0];
  if (!latest) return { version, releases: [] };
  return { version: latest.version, releases: [latest] };
}

export function WhatsNewOverlay({
  ready = true,
  currentVersion = APP_VERSION,
  loadReleases = loadWhatsNewReleases,
}: WhatsNewOverlayProps) {
  const gt = useGT();
  const normalizedCurrent = releaseVersion(currentVersion) ?? WHATS_NEW_RELEASES[0]?.version ?? "";
  const [state, setState] = useState<OverlayState>({
    open: false,
    version: normalizedCurrent,
    previousVersion: null,
    notes: { status: "loading" },
  });
  const requestIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const startedRef = useRef(false);

  const load = useStableCallback(
    async (automatic: boolean, version: string, previous: string | null) => {
      const requestId = ++requestIdRef.current;
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setState({
        open: !automatic,
        version,
        previousVersion: previous,
        notes: { status: "loading" },
      });
      const result = await loadReleases(controller.signal)
        .then((releases) => ({ ok: true as const, releases }))
        .catch(() => ({ ok: false as const }));
      if (requestId !== requestIdRef.current) return;
      if (!result.ok) {
        if (automatic && typeof window !== "undefined") {
          if (!claimWhatsNewVersion(window.localStorage, version)) return;
        }
        setState({
          open: true,
          version,
          previousVersion: previous,
          notes: { status: "failed" },
        });
        return;
      }
      if (automatic) {
        const selected = selectWhatsNewReleases(result.releases, version, previous);
        if (typeof window !== "undefined" && !claimWhatsNewVersion(window.localStorage, version)) {
          return;
        }
        const summary = summarizeWhatsNew(selected);
        const hasNotes = summary.notices.length > 0 || summary.groups.length > 0;
        setState({
          open: hasNotes,
          version,
          previousVersion: previous,
          notes: { status: "ready", releases: selected },
        });
        return;
      }
      const selection = resolveManualReleaseSelection(result.releases, version);
      setState({
        open: true,
        version: selection.version,
        previousVersion: null,
        notes: { status: "ready", releases: selection.releases },
      });
    },
  );

  const reopen = useStableCallback(() => {
    if (!normalizedCurrent) return;
    if (typeof window !== "undefined") {
      claimWhatsNewVersion(window.localStorage, normalizedCurrent);
    }
    startedRef.current = true;
    void load(false, normalizedCurrent, null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers the app-wide overlay handle and triggers one-time automatic release notes after an app upgrade.
  useEffect(() => {
    mountedOverlayCount += 1;
    openRequestListeners.add(reopen);
    return () => {
      mountedOverlayCount = Math.max(0, mountedOverlayCount - 1);
      openRequestListeners.delete(reopen);
      requestIdRef.current += 1;
      controllerRef.current?.abort();
    };
  }, [reopen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opens release notes once automatically when the persisted app version is older than the running release.
  useEffect(() => {
    if (!ready || startedRef.current || !normalizedCurrent || typeof window === "undefined") return;
    startedRef.current = true;
    const previous = readWhatsNewVersion(window.localStorage);
    if (previous === null) {
      claimWhatsNewVersion(window.localStorage, normalizedCurrent);
      return;
    }
    if (compareReleaseVersions(normalizedCurrent, previous) > 0) {
      void load(true, normalizedCurrent, previous);
    }
  }, [ready, normalizedCurrent, load]);

  const handleClose = () => {
    requestIdRef.current += 1;
    controllerRef.current?.abort();
    setState((current) => ({ ...current, open: false }));
  };

  const handleOpenChangelog = () => {
    void ensureLocalApi()
      .shell.openExternal(WHATS_NEW_CHANGELOG_URL)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: gt`Could not open the changelog.`,
        });
      });
  };

  return (
    <WhatsNewDialog
      open={ready && state.open}
      version={state.version}
      previousVersion={state.previousVersion}
      notes={state.notes}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
      onRetry={() => void load(false, state.version, state.previousVersion)}
      onOpenChangelog={handleOpenChangelog}
    />
  );
}

/**
 * Inline fallback What's New dialog for settings pages when `<WhatsNewOverlay />` is not yet mounted at app root.
 */
export function WhatsNewInlineDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const normalizedCurrent = releaseVersion(APP_VERSION) ?? WHATS_NEW_RELEASES[0]?.version ?? "";
  const selection = resolveManualReleaseSelection(WHATS_NEW_RELEASES, normalizedCurrent);
  const handleOpenChangelog = () => {
    void ensureLocalApi()
      .shell.openExternal(WHATS_NEW_CHANGELOG_URL)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: gt`Could not open the changelog.`,
        });
      });
  };

  return (
    <WhatsNewDialog
      open={open}
      version={selection.version}
      previousVersion={null}
      notes={{ status: "ready", releases: selection.releases }}
      onOpenChange={onOpenChange}
      onRetry={() => onOpenChange(true)}
      onOpenChangelog={handleOpenChangelog}
    />
  );
}
