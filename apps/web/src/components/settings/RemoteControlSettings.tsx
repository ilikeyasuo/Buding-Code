import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  formatRemoteDesktopCode,
  normalizeRemoteDesktopCode,
  type RemoteDesktopAction,
  type RemoteDesktopAuthMode,
  type RemoteDesktopConnectionKind,
  type RemoteDesktopHostState,
  type RemoteDesktopSnapshot,
  type RemoteDesktopStatus,
  type RemoteDesktopTempCodeRotation,
  type RemoteDesktopTransportPreference,
  type RemoteDeviceSummary,
} from "@t3tools/contracts/remoteDesktop";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LaptopIcon,
  LockIcon,
  MonitorIcon,
  PlugZapIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  openRemoteCliDrawer,
  openRemoteDesktopWorkspace,
} from "../remoteDesktop/RemoteDesktopWorkspace";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { BotComputerUsePanel } from "./BotComputerUse";
import { OpenBotClientComputerSettings } from "./OpenBotClientComputerSettings";
import { isMacPlatform } from "../../lib/utils";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import type { MacAutomationResult, MacAutomationTarget } from "@t3tools/contracts/ipc";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function isAuthMode(value: string): value is RemoteDesktopAuthMode {
  return value === "temp_only" || value === "permanent_only" || value === "temp_or_permanent";
}

function isTempCodeRotation(value: string): value is RemoteDesktopTempCodeRotation {
  return (
    value === "after_each_connection" ||
    value === "hourly" ||
    value === "daily" ||
    value === "manual"
  );
}

function isTransportPreference(value: string): value is RemoteDesktopTransportPreference {
  return value === "prefer_p2p" || value === "force_relay";
}

function formatPlatformLabel(platform: string, gt: ReturnType<typeof useGT>): string {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return platform || gt`Unknown`;
  }
}

function formatAuthModeLabel(mode: RemoteDesktopAuthMode, gt: ReturnType<typeof useGT>): string {
  switch (mode) {
    case "temp_only":
      return gt`Temporary code only`;
    case "permanent_only":
      return gt`Permanent password only`;
    case "temp_or_permanent":
      return gt`Temporary or permanent`;
  }
}

function formatRotationLabel(
  rotation: RemoteDesktopTempCodeRotation,
  gt: ReturnType<typeof useGT>,
): string {
  switch (rotation) {
    case "after_each_connection":
      return gt`After each connection`;
    case "hourly":
      return gt`Hourly`;
    case "daily":
      return gt`Daily`;
    case "manual":
      return gt`Manual`;
  }
}

function formatRotationCaption(
  rotation: RemoteDesktopTempCodeRotation,
  gt: ReturnType<typeof useGT>,
): string {
  switch (rotation) {
    case "after_each_connection":
      return gt`Rotates automatically after each guest connection.`;
    case "hourly":
      return gt`Rotates automatically every hour.`;
    case "daily":
      return gt`Rotates automatically once per day.`;
    case "manual":
      return gt`Stays the same until you refresh it manually.`;
  }
}

function formatConnectionKindLabel(
  kind: RemoteDesktopConnectionKind,
  gt: ReturnType<typeof useGT>,
): string {
  switch (kind) {
    case "local":
      return gt`Local direct`;
    case "tailscale":
      return gt`Tailscale direct`;
    case "p2p":
      return gt`P2P direct`;
    case "relay":
      return gt`Relay`;
  }
}

function formatDesktopStatus(
  status: RemoteDesktopStatus,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly variant: "success" | "warning" | "secondary" } {
  switch (status) {
    case "ready":
      return { label: gt`Remote Desktop: Ready`, variant: "success" };
    case "no_display":
      return { label: gt`Remote Desktop: No display`, variant: "warning" };
    case "disabled":
      return { label: gt`Remote Desktop: Disabled`, variant: "secondary" };
  }
}

function extractFailureMessage(
  result: { readonly _tag: "Failure"; readonly cause: unknown },
  fallback: string,
): string {
  const error = squashAtomCommandFailure(result as never);
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  return navigator.clipboard
    .writeText(text)
    .then(() => true)
    .catch(() => false);
}

function LockoutCountdownBanner({ lockoutUntil }: { readonly lockoutUntil: string }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const targetMs = Date.parse(lockoutUntil);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tick every second to display an accurate anti-bruteforce lockout countdown.
  useEffect(() => {
    if (Number.isNaN(targetMs) || targetMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [targetMs]);

  if (Number.isNaN(targetMs)) return null;
  const remainingSeconds = Math.ceil((targetMs - nowMs) / 1_000);
  if (remainingSeconds <= 0) return null;

  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
    >
      <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        <T>
          Too many wrong password attempts. Remote code sign-in is locked for{" "}
          <Var>{remainingSeconds}</Var>s.
        </T>
      </span>
    </div>
  );
}

function HostRemoteCodeCard({
  host,
  busy,
  canManage,
  onAction,
}: {
  readonly host: RemoteDesktopHostState;
  readonly busy: boolean;
  readonly canManage: boolean;
  readonly onAction: (action: RemoteDesktopAction) => Promise<void>;
}) {
  const gt = useGT();
  const [showTempCode, setShowTempCode] = useState(false);
  const [editingPermanentPassword, setEditingPermanentPassword] = useState(false);
  const [permanentPasswordDraft, setPermanentPasswordDraft] = useState("");
  const [showPermanentDraft, setShowPermanentDraft] = useState(false);

  const controlsDisabled = busy || !canManage;

  const handleCopyCode = async () => {
    const copied = await copyToClipboard(host.remoteCode);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt`Remote code copied` : gt`Could not copy remote code`,
    });
  };

  const handleCopyTempCode = async () => {
    const copied = await copyToClipboard(host.tempCode);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt`Temporary code copied` : gt`Could not copy temporary code`,
    });
  };

  const handleCopyCodeAndPassword = async () => {
    const payload = gt`Remote code: ${{ code: host.remoteCode }} | Temporary password: ${{ password: host.tempCode }}`;
    const copied = await copyToClipboard(payload);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied
        ? gt`Remote code and temporary password copied`
        : gt`Could not copy credentials`,
    });
  };

  const handleSavePermanentPassword = async () => {
    const trimmed = permanentPasswordDraft.trim();
    if (trimmed.length < 4) {
      toastManager.add({
        type: "error",
        title: gt`Password too short`,
        description: gt`Permanent password must be at least 4 characters long.`,
      });
      return;
    }
    await onAction({ _tag: "setPermanentPassword", password: trimmed });
    setPermanentPasswordDraft("");
    setEditingPermanentPassword(false);
  };

  return (
    <div className="flex flex-col justify-between gap-4 rounded-xl border border-border/80 bg-card/60 p-4">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <MonitorIcon className="size-4 shrink-0 text-primary" aria-hidden />
              <h3 className="text-sm font-semibold text-foreground">
                <T>This computer&apos;s remote code</T>
              </h3>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Share this code for guest or unattended remote desktop access. Prefers P2P direct
                connections and falls back to the default relay automatically.
              </T>
            </p>
          </div>
          <Switch
            aria-label={gt`Enable remote desktop access on this computer`}
            checked={host.enabled}
            disabled={controlsDisabled}
            onCheckedChange={(checked) => {
              void onAction({ _tag: "setEnabled", enabled: Boolean(checked) });
            }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span
              aria-hidden
              className={cn(
                "size-2 rounded-full",
                host.enabled ? "bg-success" : "bg-muted-foreground/45",
              )}
            />
            {host.enabled ? <T>Enabled</T> : <T>Disabled</T>}
          </span>
          <Badge
            variant="secondary"
            size="sm"
            title={host.p2pEndpoints.length > 0 ? host.p2pEndpoints.join(", ") : undefined}
          >
            <T>
              P2P direct endpoints: <Var>{host.p2pEndpoints.length}</Var>
            </T>
          </Badge>
          {host.activeGuestSessions.length > 0 ? (
            <Badge variant="info" size="sm">
              <T>
                Active guests: <Var>{host.activeGuestSessions.length}</Var>
              </T>
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/35 px-3.5 py-3">
          <div className="min-w-0 space-y-0.5">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>9-digit remote code</T>
            </div>
            <div className="font-mono text-xl font-bold tracking-wider text-foreground tabular-nums">
              {host.remoteCode}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="xs" variant="outline" onClick={() => void handleCopyCode()}>
              <CopyIcon className="size-3" aria-hidden />
              <T>Copy</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={controlsDisabled}
              onClick={() => void onAction({ _tag: "rotateRemoteCode" })}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Rotate code</T>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">
              <T>Password verification mode</T>
            </div>
            <Select
              value={host.authMode}
              disabled={controlsDisabled}
              onValueChange={(value) => {
                if (typeof value === "string" && isAuthMode(value)) {
                  void onAction({ _tag: "setAuthMode", authMode: value });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Password verification mode`}>
                <SelectValue>
                  {(value: string) => (isAuthMode(value) ? formatAuthModeLabel(value, gt) : value)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="temp_only">
                  <T>Temporary code only</T>
                </SelectItem>
                <SelectItem value="permanent_only">
                  <T>Permanent password only</T>
                </SelectItem>
                <SelectItem value="temp_or_permanent">
                  <T>Temporary or permanent</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">
              <T>Temporary code rotation</T>
            </div>
            <Select
              value={host.tempCodeRotation}
              disabled={controlsDisabled}
              onValueChange={(value) => {
                if (typeof value === "string" && isTempCodeRotation(value)) {
                  void onAction({ _tag: "setTempCodeRotation", rotation: value });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Temporary code rotation`}>
                <SelectValue>
                  {(value: string) =>
                    isTempCodeRotation(value) ? formatRotationLabel(value, gt) : value
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="after_each_connection">
                  <T>After each connection</T>
                </SelectItem>
                <SelectItem value="hourly">
                  <T>Hourly</T>
                </SelectItem>
                <SelectItem value="daily">
                  <T>Daily</T>
                </SelectItem>
                <SelectItem value="manual">
                  <T>Manual</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/70 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Temporary code</T>
              </div>
              <div className="font-mono text-base font-semibold tracking-widest text-foreground tabular-nums">
                {showTempCode ? host.tempCode : "••••••"}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={showTempCode ? gt`Hide temporary code` : gt`Show temporary code`}
                onClick={() => setShowTempCode((prev) => !prev)}
              >
                {showTempCode ? (
                  <EyeOffIcon className="size-3.5" aria-hidden />
                ) : (
                  <EyeIcon className="size-3.5" aria-hidden />
                )}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => void handleCopyTempCode()}
              >
                <CopyIcon className="size-3" aria-hidden />
                <T>Copy</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={controlsDisabled}
                onClick={() => void onAction({ _tag: "refreshTempCode" })}
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Refresh</T>
              </Button>
            </div>
          </div>
          <p className="text-2xs text-muted-foreground">
            {formatRotationCaption(host.tempCodeRotation, gt)}
          </p>
        </div>

        <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <KeyRoundIcon className="size-3.5 shrink-0" aria-hidden />
              {host.hasPermanentPassword ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span>
                    <T>Permanent password configured for unattended access.</T>
                  </span>
                  <Badge variant="success" size="sm">
                    <T>Set</T>
                  </Badge>
                </span>
              ) : (
                <span>
                  <T>Need unattended access? Set a permanent password.</T>
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={controlsDisabled}
                onClick={() => {
                  setPermanentPasswordDraft("");
                  setEditingPermanentPassword((open) => !open);
                }}
              >
                {host.hasPermanentPassword ? <T>Change password</T> : <T>Set permanent password</T>}
              </Button>
              {host.hasPermanentPassword ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-destructive"
                  disabled={controlsDisabled}
                  onClick={() => void onAction({ _tag: "clearPermanentPassword" })}
                >
                  <Trash2Icon className="size-3" aria-hidden />
                  <T>Clear</T>
                </Button>
              ) : null}
            </div>
          </div>

          {editingPermanentPassword ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="min-w-0 flex-1">
                <Input
                  size="compact"
                  type={showPermanentDraft ? "text" : "password"}
                  value={permanentPasswordDraft}
                  disabled={controlsDisabled}
                  placeholder={gt`Enter permanent password (min 4 chars)`}
                  aria-label={gt`New permanent password`}
                  onChange={(event) => setPermanentPasswordDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleSavePermanentPassword();
                    }
                  }}
                />
              </div>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={showPermanentDraft ? gt`Hide password` : gt`Show password`}
                onClick={() => setShowPermanentDraft((prev) => !prev)}
              >
                {showPermanentDraft ? (
                  <EyeOffIcon className="size-3.5" aria-hidden />
                ) : (
                  <EyeIcon className="size-3.5" aria-hidden />
                )}
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={controlsDisabled || permanentPasswordDraft.trim().length < 4}
                onClick={() => void handleSavePermanentPassword()}
              >
                <CheckIcon className="size-3" aria-hidden />
                <T>Save</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setEditingPermanentPassword(false);
                  setPermanentPasswordDraft("");
                }}
              >
                <XIcon className="size-3" aria-hidden />
                <T>Cancel</T>
              </Button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleCopyCodeAndPassword()}
          >
            <CopyIcon className="size-3.5" aria-hidden />
            <T>Copy code &amp; password</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void onAction({ _tag: "refreshStatus" })}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            <T>Refresh status</T>
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        {host.lockoutUntil ? <LockoutCountdownBanner lockoutUntil={host.lockoutUntil} /> : null}
        <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground">
          <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
          <span>
            <T>
              5 wrong attempts in 1 minute locks for 60 seconds. Guests can only view/control the
              desktop and cannot access code, bots, or system settings.
            </T>
          </span>
        </div>
      </div>
    </div>
  );
}

function ControllerConnectCard({
  environmentId,
  canManage,
  onConnectByCode,
}: {
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly onConnectByCode: (remoteCode: string, password: string) => Promise<string | null>;
}) {
  const gt = useGT();
  const [remoteCodeInput, setRemoteCodeInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const normalized = normalizeRemoteDesktopCode(remoteCodeInput);
  const canSubmit = canManage && !submitting && normalized !== null && passwordInput.length > 0;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formatted = formatRemoteDesktopCode(remoteCodeInput);
    if (!formatted) {
      setConnectError(gt`Enter a valid 9-digit remote code.`);
      return;
    }
    if (passwordInput.length === 0) {
      setConnectError(gt`Enter the temporary code or permanent password.`);
      return;
    }
    setSubmitting(true);
    setConnectError(null);
    const error = await onConnectByCode(formatted, passwordInput);
    setSubmitting(false);
    if (error) {
      setConnectError(error);
    } else {
      setPasswordInput("");
    }
  };

  return (
    <form
      data-environment-id={environmentId}
      className="flex flex-col justify-between gap-4 rounded-xl border border-border/80 bg-card/60 p-4"
      onSubmit={(event) => void handleSubmit(event)}
    >
      <div className="space-y-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <PlugZapIcon className="size-4 shrink-0 text-primary" aria-hidden />
            <h3 className="text-sm font-semibold text-foreground">
              <T>Control another computer</T>
            </h3>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Connect as a guest without signing in. Enter the host&apos;s 9-digit remote code and
              password to open an interactive remote desktop session.
            </T>
          </p>
        </div>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor="remote-desktop-target-code"
              className="block text-xs font-medium text-foreground"
            >
              <T>9-digit remote code</T>
            </label>
            <Input
              id="remote-desktop-target-code"
              size="default"
              font="mono"
              value={remoteCodeInput}
              disabled={!canManage || submitting}
              placeholder={gt`e.g. 123 456 789`}
              autoComplete="off"
              onChange={(event) => {
                setRemoteCodeInput(event.target.value);
                if (connectError) setConnectError(null);
              }}
              onBlur={() => {
                const formatted = formatRemoteDesktopCode(remoteCodeInput);
                if (formatted) setRemoteCodeInput(formatted);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="remote-desktop-target-password"
              className="block text-xs font-medium text-foreground"
            >
              <T>Temporary code or permanent password</T>
            </label>
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  id="remote-desktop-target-password"
                  size="default"
                  type={showPassword ? "text" : "password"}
                  value={passwordInput}
                  disabled={!canManage || submitting}
                  placeholder={gt`Enter 6-digit temporary code or permanent password`}
                  autoComplete="off"
                  onChange={(event) => {
                    setPasswordInput(event.target.value);
                    if (connectError) setConnectError(null);
                  }}
                />
              </div>
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label={showPassword ? gt`Hide password` : gt`Show password`}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? (
                  <EyeOffIcon className="size-4" aria-hidden />
                ) : (
                  <EyeIcon className="size-4" aria-hidden />
                )}
              </Button>
            </div>
          </div>
        </div>

        {connectError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{connectError}</span>
          </div>
        ) : null}

        <div className="grid">
          <Button type="submit" size="default" variant="default" disabled={!canSubmit}>
            <MonitorIcon className="size-4" aria-hidden />
            {submitting ? <T>Connecting…</T> : <T>Connect now</T>}
          </Button>
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground">
        <LockIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          <T>
            Requires the exact 9-digit code and valid temporary or permanent password. Protected by
            anti-bruteforce lockout (5 wrong attempts locks for 60 seconds).
          </T>
        </span>
      </div>
    </form>
  );
}

function MultiDeviceRow({
  device,
  busy,
  canManage,
  onSetPreference,
  onOpenDesktop,
  onOpenCli,
}: {
  readonly device: RemoteDeviceSummary;
  readonly busy: boolean;
  readonly canManage: boolean;
  readonly onSetPreference: (
    deviceId: string,
    preference: RemoteDesktopTransportPreference,
  ) => Promise<void>;
  readonly onOpenDesktop: (device: RemoteDeviceSummary) => Promise<void>;
  readonly onOpenCli: (device: RemoteDeviceSummary) => Promise<void>;
}) {
  const gt = useGT();
  const desktopStatus = formatDesktopStatus(device.desktopStatus, gt);
  const desktopDisabled =
    busy || !canManage || !device.online || device.desktopStatus === "disabled";
  const cliDisabled = busy || !canManage || !device.online || device.cliStatus !== "ready";

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            aria-hidden
            className={cn(
              "size-2 shrink-0 rounded-full",
              device.online ? "bg-success" : "bg-muted-foreground/45",
            )}
          />
          <LaptopIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-sm font-medium text-foreground">{device.name}</span>
          <Badge variant={device.online ? "success" : "secondary"} size="sm">
            {device.online ? <T>Online</T> : <T>Offline</T>}
          </Badge>
          {device.isOwnDevice ? (
            <Badge variant="info" size="sm">
              <T>My device</T>
            </Badge>
          ) : null}
          <span className="text-xs text-muted-foreground">
            {formatPlatformLabel(device.platform, gt)}
            {device.roleTag ? ` · ${device.roleTag}` : ""}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={desktopStatus.variant} size="sm">
            {desktopStatus.label}
          </Badge>
          <Badge variant={device.cliStatus === "ready" ? "success" : "secondary"} size="sm">
            {device.cliStatus === "ready" ? (
              <T>Remote CLI: Ready</T>
            ) : (
              <T>Remote CLI: Unavailable</T>
            )}
          </Badge>
          <Badge variant="outline" size="sm">
            {formatConnectionKindLabel(device.connectionKind, gt)}
          </Badge>
          <ToggleGroup
            value={[device.transportPreference]}
            disabled={busy || !canManage}
            onValueChange={(values) => {
              const next = values[0];
              if (
                typeof next === "string" &&
                isTransportPreference(next) &&
                next !== device.transportPreference
              ) {
                void onSetPreference(device.deviceId, next);
              }
            }}
          >
            <ToggleGroupItem value="prefer_p2p">
              <T>Prefer P2P</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="force_relay">
              <T>Force relay</T>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
        <Button
          type="button"
          size="sm"
          variant="default"
          disabled={desktopDisabled}
          onClick={() => void onOpenDesktop(device)}
        >
          <MonitorIcon className="size-3.5" aria-hidden />
          <T>Open Remote Desktop</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={cliDisabled}
          onClick={() => void onOpenCli(device)}
        >
          <TerminalIcon className="size-3.5" aria-hidden />
          <T>Open Remote CLI</T>
        </Button>
      </div>
    </div>
  );
}

function NativeRemoteDesktopSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const live = useAtomValue(serverEnvironment.remoteDesktop({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.remoteDesktopAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.remoteDesktopAction, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);

  const snapshot: RemoteDesktopSnapshot | null = AsyncResult.getOrElse(live, () => null);
  const queryError = AsyncResult.isFailure(live)
    ? formatEnvironmentQueryError(live.cause, messages)
    : null;

  const handleHostAction = async (action: RemoteDesktopAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input: action });
    setBusy(false);
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add({
        type: "error",
        title: gt`Remote desktop update failed`,
        description: extractFailureMessage(res, gt`Could not complete remote desktop action.`),
      });
      return;
    }
    if (res._tag === "Success") {
      if (action._tag === "rotateRemoteCode") {
        toastManager.add({ type: "success", title: gt`Remote code rotated` });
      } else if (action._tag === "refreshTempCode") {
        toastManager.add({ type: "success", title: gt`Temporary code refreshed` });
      } else if (action._tag === "setPermanentPassword") {
        toastManager.add({ type: "success", title: gt`Permanent password saved` });
      } else if (action._tag === "clearPermanentPassword") {
        toastManager.add({ type: "info", title: gt`Permanent password cleared` });
      }
    }
  };

  const handleConnectByCode = async (
    remoteCode: string,
    password: string,
  ): Promise<string | null> => {
    const res = await runAction({
      environmentId,
      input: { _tag: "connectByCode", remoteCode, password },
    });
    if (res._tag === "Failure") {
      if (isAtomCommandInterrupted(res)) return null;
      return extractFailureMessage(res, gt`Could not connect with the provided remote code.`);
    }
    if (res.value._tag === "session") {
      openRemoteDesktopWorkspace(environmentId, {
        sessionId: res.value.session.sessionId,
        targetCode: res.value.session.targetCode ?? remoteCode,
        transport: res.value.session.transport,
        mode: res.value.session.mode,
        guestSandbox: res.value.session.guestSandbox,
        p2pEndpoints: res.value.p2pEndpoints,
      });
      return null;
    }
    return gt`Unexpected response when starting remote session.`;
  };

  const handleSetDevicePreference = async (
    deviceId: string,
    preference: RemoteDesktopTransportPreference,
  ) => {
    await handleHostAction({
      _tag: "setDeviceTransportPreference",
      deviceId,
      preference,
    });
  };

  const handleOpenDeviceDesktop = async (device: RemoteDeviceSummary) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "connectToDevice",
        deviceId: device.deviceId,
        transportPreference: device.transportPreference,
      },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({
          type: "error",
          title: gt`Could not open Remote Desktop`,
          description: extractFailureMessage(
            res,
            gt`Failed to start remote desktop session on ${{ device: device.name }}.`,
          ),
        });
      }
      return;
    }
    if (res.value._tag === "session") {
      openRemoteDesktopWorkspace(environmentId, {
        sessionId: res.value.session.sessionId,
        targetLabel: device.name,
        targetDeviceId: device.deviceId,
        transport: res.value.session.transport,
        mode: res.value.session.mode,
        guestSandbox: res.value.session.guestSandbox,
        p2pEndpoints: res.value.p2pEndpoints,
      });
    }
  };

  const handleOpenDeviceCli = async (device: RemoteDeviceSummary) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "openRemoteCli", deviceId: device.deviceId },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({
          type: "error",
          title: gt`Could not open Remote CLI`,
          description: extractFailureMessage(
            res,
            gt`Remote CLI is unavailable on ${{ device: device.name }}.`,
          ),
        });
      }
      return;
    }
    if (res.value._tag === "remoteCli") {
      openRemoteCliDrawer({
        environmentId,
        deviceId: res.value.deviceId,
        deviceName: device.name,
        platform: device.platform,
        connectionKind: res.value.connectionKind,
        transport: res.value.transport,
        launchHint: res.value.launchHint,
        ...(res.value.environmentId
          ? { targetEnvironmentId: res.value.environmentId as EnvironmentId }
          : {}),
      });
    }
  };

  return (
    <>
      <SettingsSection
        {...setting("remote-control")}
        description={
          <T>
            Self-hosted Quick Remote Code access with P2P WebRTC direct streaming, automatic relay
            fallback, and guest sandboxing.
          </T>
        }
      >
        {queryError ? (
          <div
            role="alert"
            className="mx-4 my-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {queryError}
          </div>
        ) : !snapshot ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            <T>Loading remote desktop status…</T>
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-2">
            <HostRemoteCodeCard
              host={snapshot.host}
              busy={busy}
              canManage={canManage}
              onAction={handleHostAction}
            />
            <ControllerConnectCard
              environmentId={environmentId}
              canManage={canManage}
              onConnectByCode={handleConnectByCode}
            />
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="remote-control-devices"
        title={<T>Multi-Device Status</T>}
        description={
          <T>
            Inspect online computers, toggle P2P vs. relay routing per device, and launch Remote
            Desktop or Remote CLI in one click.
          </T>
        }
        headerAction={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy || !snapshot}
            onClick={() => void handleHostAction({ _tag: "refreshStatus" })}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Refresh</T>
          </Button>
        }
      >
        {!snapshot ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            <T>Loading multi-device status…</T>
          </p>
        ) : snapshot.devices.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            <T>No devices detected yet.</T>
          </p>
        ) : (
          <div className="divide-y divide-border/60">
            {snapshot.devices.map((device) => (
              <MultiDeviceRow
                key={device.deviceId}
                device={device}
                busy={busy}
                canManage={canManage}
                onSetPreference={handleSetDevicePreference}
                onOpenDesktop={handleOpenDeviceDesktop}
                onOpenCli={handleOpenDeviceCli}
              />
            ))}
          </div>
        )}
      </SettingsSection>
    </>
  );
}

export function RemoteControlSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const [macAutomationResults, setMacAutomationResults] = useState<
    Readonly<Partial<Record<MacAutomationTarget, MacAutomationResult["status"]>>>
  >({});
  const [requestingAutomation, setRequestingAutomation] = useState<MacAutomationTarget | null>(
    null,
  );
  const macAutomationFn =
    readOpenBotDesktopBridge()?.requestMacAutomation ?? window.desktopBridge?.requestMacAutomation;
  const MAC_AUTOMATION_TARGETS: readonly MacAutomationTarget[] = [
    "calendar",
    "contacts",
    "mail",
    "notes",
    "reminders",
    "messages",
    "safari",
  ];
  const requestAutomationTarget = async (target: MacAutomationTarget) => {
    if (!macAutomationFn) return;
    setRequestingAutomation(target);
    const results = await macAutomationFn([target]).catch(() => []);
    setRequestingAutomation(null);
    if (results.length > 0) {
      setMacAutomationResults((prev) => {
        const next = { ...prev };
        for (const item of results) {
          next[item.target] = item.status;
        }
        return next;
      });
    }
  };

  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <NativeRemoteDesktopSections
            key={environment.environmentId}
            environmentId={environment.environmentId}
          />
          <SettingsSection
            title={gt`Host Computer Use`}
            description={
              <T>
                Optionally allow agents and bots to inspect host windows, capture screenshots, or
                automate desktop applications.
              </T>
            }
          >
            <div className="p-4">
              <BotComputerUsePanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <OpenBotClientComputerSettings
            key={`client-computer:${environment.environmentId}`}
            environmentId={environment.environmentId}
          />
        </>
      ) : (
        <SettingsSection {...setting("remote-control")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to configure remote desktop and host computer control.</T>
          </p>
        </SettingsSection>
      )}
      {macAutomationFn && isMacPlatform(navigator.platform) ? (
        <SettingsSection
          id="mac-automation-permissions"
          title={gt`macOS Automation permissions`}
          description={gt`Grant macOS Automation (TCC) access on this desktop app for native Apple app integrations.`}
        >
          <div className="flex flex-wrap items-center gap-1.5 p-4">
            {MAC_AUTOMATION_TARGETS.map((target) => {
              const status = macAutomationResults[target];
              return (
                <Button
                  key={target}
                  type="button"
                  size="xs"
                  variant={status === "granted" ? "secondary" : "outline"}
                  disabled={requestingAutomation === target}
                  onClick={() => void requestAutomationTarget(target)}
                >
                  <span className="capitalize">{target}</span>
                  {status ? (
                    <span className="ms-1 text-2xs text-muted-foreground">({status})</span>
                  ) : null}
                </Button>
              );
            })}
          </div>
        </SettingsSection>
      ) : null}
    </SettingsPageContainer>
  );
}
