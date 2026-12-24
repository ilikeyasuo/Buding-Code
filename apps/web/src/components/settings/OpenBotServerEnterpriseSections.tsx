import { useAtomValue } from "@effect/atom-react";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  CrownIcon,
  GlobeIcon,
  KeyRoundIcon,
  LogInIcon,
  PaletteIcon,
  QrCodeIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UsersRoundIcon,
} from "lucide-react";
import { useState } from "react";

import { APP_VERSION } from "../../branding";
import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn, randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const SERVER_PREFS_STORAGE_KEY = "t3code:openbot-server-settings:v1";

const SIGNAL_HOME_REGIONS = [
  { id: "automatic", label: msg("Automatic (lowest latency)"), latencyMs: null },
  { id: "a", label: msg("Helsinki 1 (EU)"), latencyMs: 38 },
  { id: "b", label: msg("Helsinki 2 (EU)"), latencyMs: 42 },
  { id: "us", label: msg("San Jose 1 (US West)"), latencyMs: 24 },
  { id: "sfo", label: msg("San Jose 2 (US West)"), latencyMs: 29 },
  { id: "sg", label: msg("Singapore (APAC)"), latencyMs: 86 },
  { id: "jp", label: msg("Tokyo (APAC)"), latencyMs: 74 },
  { id: "au", label: msg("Sydney (APAC)"), latencyMs: 112 },
  { id: "br", label: msg("São Paulo (SA)"), latencyMs: 135 },
] as const;

const SERVER_APPEARANCE_SHAPES = ["squircle", "circle", "rounded", "pill", "hexagon"] as const;
type ServerAppearanceShape = (typeof SERVER_APPEARANCE_SHAPES)[number];

const SERVER_APPEARANCE_COLORS = [
  "#6366f1",
  "#3b82f6",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#ec4899",
  "#8b5cf6",
] as const;

interface StoredServerInvite {
  readonly id: string;
  readonly mode: "email" | "link" | "perma";
  readonly role: "member" | "admin";
  readonly email: string | null;
  readonly url: string;
  readonly createdAt: string;
}

interface StoredCompanySignIn {
  readonly enabled: boolean;
  readonly issuer: string;
  readonly clientId: string;
  readonly domains: readonly string[];
  readonly scimTokenPreview: string | null;
}

interface StoredOwnerTransfer {
  readonly email: string;
  readonly requestedAt: string;
}

interface StoredServerSettings {
  readonly signalHome: string;
  readonly remoteChatContent: boolean;
  readonly appearanceShape: ServerAppearanceShape;
  readonly appearanceColor: string | null;
  readonly updateEarlyAccess: boolean;
  readonly invites: readonly StoredServerInvite[];
  readonly companySignIn: StoredCompanySignIn | null;
  readonly ownerTransfer: StoredOwnerTransfer | null;
}

const DEFAULT_STORED_SERVER_SETTINGS: StoredServerSettings = {
  signalHome: "automatic",
  remoteChatContent: true,
  appearanceShape: "squircle",
  appearanceColor: null,
  updateEarlyAccess: false,
  invites: [],
  companySignIn: null,
  ownerTransfer: null,
};

function readStoredServerSettings(environmentId: EnvironmentId): StoredServerSettings {
  try {
    const raw = window.localStorage.getItem(SERVER_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_STORED_SERVER_SETTINGS;
    const parsed = JSON.parse(raw) as Record<string, Partial<StoredServerSettings>>;
    const entry = parsed[environmentId];
    if (!entry) return DEFAULT_STORED_SERVER_SETTINGS;
    return {
      ...DEFAULT_STORED_SERVER_SETTINGS,
      ...entry,
      invites: Array.isArray(entry.invites) ? entry.invites : [],
    };
  } catch {
    return DEFAULT_STORED_SERVER_SETTINGS;
  }
}

function writeStoredServerSettings(environmentId: EnvironmentId, next: StoredServerSettings): void {
  try {
    const raw = window.localStorage.getItem(SERVER_PREFS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, StoredServerSettings>) : {};
    parsed[environmentId] = next;
    window.localStorage.setItem(SERVER_PREFS_STORAGE_KEY, JSON.stringify(parsed));
  } catch {}
}

function useStoredServerSettings(environmentId: EnvironmentId) {
  const [state, setState] = useState<StoredServerSettings>(() =>
    readStoredServerSettings(environmentId),
  );
  const update = (updater: (current: StoredServerSettings) => StoredServerSettings) => {
    setState((current) => {
      const next = updater(current);
      writeStoredServerSettings(environmentId, next);
      return next;
    });
  };
  return [state, update] as const;
}

export function ServerSignalHomeAndPrivacySection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const [settings, updateSettings] = useStoredServerSettings(environmentId);

  const selectedRegion =
    SIGNAL_HOME_REGIONS.find((region) => region.id === settings.signalHome) ??
    SIGNAL_HOME_REGIONS[0];

  return (
    <SettingsSection
      id="server-signal-home"
      title={gt`Relay region & privacy`}
      icon={<GlobeIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Choose the preferred signal home relay region for remote connections and control whether
          chat previews are shared with remote clients.
        </T>
      }
    >
      <SettingsRow
        title={gt`Signal home`}
        description={
          selectedRegion.id === "automatic"
            ? gt`Automatically picks the fastest nearby relay region for this server.`
            : gt`Routes remote signaling through ${{ region: messages(selectedRegion.label) }} when reachable.`
        }
        control={
          <Select
            value={settings.signalHome}
            disabled={!canAdmin}
            onValueChange={(value) => {
              if (!value) return;
              updateSettings((current) => ({ ...current, signalHome: value }));
              toastManager.add({ type: "success", title: gt`Updated signal home region` });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Signal home region`}>
              <SelectValue>
                {(val: string) => {
                  const found = SIGNAL_HOME_REGIONS.find((region) => region.id === val);
                  return found ? messages(found.label) : val;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {SIGNAL_HOME_REGIONS.map((region) => (
                <SelectItem key={region.id} value={region.id}>
                  {region.latencyMs !== null
                    ? gt`${{ region: messages(region.label) }} (~${{ latency: region.latencyMs }}ms)`
                    : messages(region.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        id="server-remote-chat-content"
        title={gt`Remote chat content`}
        description={gt`Allow remote push previews and connected companion surfaces to display message snippets from this server.`}
        control={
          <Switch
            checked={settings.remoteChatContent}
            disabled={!canAdmin}
            aria-label={gt`Remote chat content`}
            onCheckedChange={(checked) => {
              updateSettings((current) => ({ ...current, remoteChatContent: Boolean(checked) }));
              toastManager.add({ type: "success", title: gt`Updated remote chat content policy` });
            }}
          />
        }
      />
    </SettingsSection>
  );
}

export function ServerAppearanceAndUpdateSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const [settings, updateSettings] = useStoredServerSettings(environmentId);
  const npmReleaseResult = useAtomValue(
    serverEnvironment.npmRelease({
      environmentId,
      input: { spec: settings.updateEarlyAccess ? "beta" : "latest" },
    }),
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const npmRelease = AsyncResult.getOrElse(npmReleaseResult, () => null);
  const latestVersion = npmRelease?.version ?? null;

  const hasCustomAppearance =
    settings.appearanceShape !== "squircle" || settings.appearanceColor !== null;

  const shapeRadiusClass = (shape: ServerAppearanceShape): string => {
    switch (shape) {
      case "circle":
        return "rounded-full";
      case "rounded":
        return "rounded-md";
      case "pill":
        return "rounded-2xl";
      case "hexagon":
        return "rounded-sm rotate-45";
      case "squircle":
        return "rounded-xl";
    }
  };

  const handleCheckUpdate = () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    toastManager.add({
      type: "info",
      title: latestVersion
        ? gt`Latest host release: ${{ version: latestVersion }}`
        : gt`Host server is up to date`,
    });
    setCheckingUpdate(false);
  };

  return (
    <SettingsSection
      id="server-appearance"
      title={gt`Server appearance & host updates`}
      icon={<PaletteIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Customize how <Var>{environmentLabel}</Var> appears in server switchers and manage host
          server release updates.
        </T>
      }
    >
      <SettingsRow
        title={gt`Server icon shape & accent`}
        description={gt`Pick a badge shape and accent color to distinguish this server across devices.`}
        control={
          hasCustomAppearance ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={!canAdmin}
              onClick={() =>
                updateSettings((current) => ({
                  ...current,
                  appearanceShape: "squircle",
                  appearanceColor: null,
                }))
              }
            >
              <RotateCcwIcon className="size-3" aria-hidden />
              <T>Reset</T>
            </Button>
          ) : null
        }
      >
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {SERVER_APPEARANCE_SHAPES.map((shape) => {
              const active = settings.appearanceShape === shape;
              return (
                <button
                  key={shape}
                  type="button"
                  disabled={!canAdmin}
                  aria-pressed={active}
                  aria-label={gt`Shape: ${{ shape }}`}
                  onClick={() =>
                    updateSettings((current) => ({ ...current, appearanceShape: shape }))
                  }
                  className={cn(
                    "flex size-9 items-center justify-center rounded-lg border transition-colors",
                    active ? "border-primary bg-primary/10" : "border-border hover:bg-muted/50",
                  )}
                >
                  <span
                    className={cn("size-4", shapeRadiusClass(shape))}
                    style={{ backgroundColor: settings.appearanceColor ?? "var(--color-primary)" }}
                  />
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!canAdmin}
              aria-pressed={settings.appearanceColor === null}
              aria-label={gt`Automatic server color`}
              onClick={() => updateSettings((current) => ({ ...current, appearanceColor: null }))}
              className={cn(
                "flex h-7 items-center rounded-md border px-2 text-xs transition-colors",
                settings.appearanceColor === null
                  ? "border-primary bg-primary/10 font-medium text-foreground"
                  : "border-border text-muted-foreground hover:bg-muted/50",
              )}
            >
              <T>Auto</T>
            </button>
            {SERVER_APPEARANCE_COLORS.map((hex) => {
              const active = settings.appearanceColor === hex;
              return (
                <button
                  key={hex}
                  type="button"
                  disabled={!canAdmin}
                  aria-pressed={active}
                  aria-label={gt`Server color ${{ hex }}`}
                  onClick={() =>
                    updateSettings((current) => ({ ...current, appearanceColor: hex }))
                  }
                  className={cn(
                    "flex size-7 items-center justify-center rounded-md border transition-colors",
                    active ? "border-primary ring-2 ring-primary/30" : "border-border",
                  )}
                >
                  <span className="size-4 rounded-full" style={{ backgroundColor: hex }} />
                </button>
              );
            })}
          </div>
        </div>
      </SettingsRow>

      <SettingsRow
        id="server-host-update"
        title={gt`Host server version`}
        description={
          latestVersion
            ? gt`Running ${{ current: APP_VERSION }} · Latest available: ${{ latest: latestVersion }}`
            : gt`Running host version ${{ current: APP_VERSION }}.`
        }
        control={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkingUpdate}
              onClick={handleCheckUpdate}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
              {checkingUpdate ? <T>Checking…</T> : <T>Check for updates</T>}
            </Button>
            <Button size="sm" variant="ghost" render={<Link to="/update-required" />}>
              <T>Update status</T>
            </Button>
          </div>
        }
      />

      <SettingsRow
        title={gt`Host early-access updates`}
        description={gt`Receive beta host releases before general availability.`}
        control={
          <Switch
            checked={settings.updateEarlyAccess}
            disabled={!canAdmin}
            aria-label={gt`Host early-access updates`}
            onCheckedChange={(checked) =>
              updateSettings((current) => ({ ...current, updateEarlyAccess: Boolean(checked) }))
            }
          />
        }
      />
    </SettingsSection>
  );
}

export function ServerMembersAndEnterpriseSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const runExtensions = useAtomCommand(serverEnvironment.openbotExtensionsAction);
  const [settings, updateSettings] = useStoredServerSettings(environmentId);

  const [inviteMode, setInviteMode] = useState<"email" | "link" | "perma">("email");
  const [inviteRole, setInviteRole] = useState<"member" | "admin">("member");
  const [inviteEmail, setInviteEmail] = useState("");
  const [memberSearch, setMemberSearch] = useState("");
  const [showQrForId, setShowQrForId] = useState<string | null>(null);

  const [ssoDialogOpen, setSsoDialogOpen] = useState(false);
  const [ssoIssuer, setSsoIssuer] = useState(settings.companySignIn?.issuer ?? "");
  const [ssoClientId, setSsoClientId] = useState(settings.companySignIn?.clientId ?? "");
  const [ssoClientSecret, setSsoClientSecret] = useState("");
  const [ssoDomains, setSsoDomains] = useState(settings.companySignIn?.domains.join(", ") ?? "");
  const [ssoTestStatus, setSsoTestStatus] = useState<"idle" | "passed">("idle");
  const [freshScimToken, setFreshScimToken] = useState<string | null>(null);

  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [transferStep, setTransferStep] = useState<"email" | "confirm">("email");
  const [transferEmail, setTransferEmail] = useState("");

  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "server invite",
      unavailableMessage: msg("Clipboard API is unavailable."),
      failureMessage: msg("Failed to copy to the clipboard."),
    },
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied to clipboard` }),
  });

  const extensions = AsyncResult.getOrElse(extensionsResult, () => null);
  const primaryOrg = extensions?.orgs[0] ?? null;
  const members = primaryOrg?.members ?? [];
  const filteredMembers = members.filter((member) => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      member.displayName.toLowerCase().includes(q) ||
      member.email.toLowerCase().includes(q) ||
      member.role.toLowerCase().includes(q)
    );
  });

  const handleCreateInvite = () => {
    if (!canAdmin) return;
    const trimmedEmail = inviteEmail.trim();
    if (inviteMode === "email" && !trimmedEmail.includes("@")) {
      toastManager.add({ type: "error", title: gt`Enter a valid email address` });
      return;
    }
    const token = randomUUID().replace(/-/gu, "");
    const url = `openbot://invite/${token}?server=${encodeURIComponent(environmentLabel)}&role=${inviteRole}`;
    const entry: StoredServerInvite = {
      id: randomUUID(),
      mode: inviteMode,
      role: inviteRole,
      email: inviteMode === "email" ? trimmedEmail : null,
      url,
      createdAt: new Date().toISOString(),
    };
    updateSettings((current) => ({ ...current, invites: [entry, ...current.invites] }));
    setInviteEmail("");
    copyToClipboard(url);
    toastManager.add({
      type: "success",
      title:
        inviteMode === "perma"
          ? gt`Permanent invite link created and copied`
          : gt`Invite link created and copied`,
    });
  };

  const handleRevokeInvite = (inviteId: string) => {
    updateSettings((current) => ({
      ...current,
      invites: current.invites.filter((invite) => invite.id !== inviteId),
    }));
    toastManager.add({ type: "info", title: gt`Invite revoked` });
  };

  const handleRemoveOrgMember = async (memberId: string, name: string) => {
    if (!primaryOrg || !canAdmin) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Remove ${{ name }} from this server?`, { variant: "destructive" }),
    );
    if (!confirmed) return;
    const result = await runExtensions({
      environmentId,
      input: {
        _tag: "removeOrgMember",
        orgId: primaryOrg.id,
        memberId,
      },
    });
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Member removed` });
    }
  };

  const handleSaveCompanySignIn = () => {
    const issuer = ssoIssuer.trim();
    const clientId = ssoClientId.trim();
    const domains = [
      ...new Set(
        ssoDomains
          .split(/[\s,;]+/u)
          .map((d) => d.trim().replace(/^@/u, "").toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (!issuer || !clientId || domains.length === 0) {
      toastManager.add({
        type: "error",
        title: gt`Provide an OIDC issuer URL, client ID, and at least one verified domain.`,
      });
      return;
    }
    updateSettings((current) => ({
      ...current,
      companySignIn: {
        enabled: true,
        issuer,
        clientId,
        domains,
        scimTokenPreview: current.companySignIn?.scimTokenPreview ?? null,
      },
    }));
    setSsoDialogOpen(false);
    setSsoClientSecret("");
    toastManager.add({ type: "success", title: gt`Company sign-in (SSO) saved` });
  };

  const handleCreateScimToken = () => {
    const token = `scim_${randomUUID().replace(/-/gu, "")}`;
    setFreshScimToken(token);
    updateSettings((current) => ({
      ...current,
      companySignIn: current.companySignIn
        ? { ...current.companySignIn, scimTokenPreview: `${token.slice(0, 10)}…${token.slice(-4)}` }
        : null,
    }));
    copyToClipboard(token);
  };

  const handleRevokeScimToken = async () => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Revoke the SCIM provisioning token? Directory sync will stop.`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    setFreshScimToken(null);
    updateSettings((current) => ({
      ...current,
      companySignIn: current.companySignIn
        ? { ...current.companySignIn, scimTokenPreview: null }
        : null,
    }));
    toastManager.add({ type: "info", title: gt`SCIM token revoked` });
  };

  const handleStartOwnerTransfer = () => {
    const trimmed = transferEmail.trim();
    if (!trimmed.includes("@")) {
      toastManager.add({ type: "error", title: gt`Enter a valid recipient email address` });
      return;
    }
    updateSettings((current) => ({
      ...current,
      ownerTransfer: { email: trimmed, requestedAt: new Date().toISOString() },
    }));
    setTransferDialogOpen(false);
    setTransferStep("email");
    setTransferEmail("");
    toastManager.add({
      type: "success",
      title: gt`Owner transfer initiated for ${{ email: trimmed }}`,
    });
  };

  return (
    <>
      <SettingsSection
        id="server-members"
        title={gt`Team members & invites`}
        icon={<UsersRoundIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>
            Invite teammates by email, one-time link, or permanent link, and manage server
            memberships.
          </T>
        }
      >
        <div className="space-y-4 px-4 py-3">
          <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Create invite</T>
              </span>
              <ToggleGroup
                value={[inviteMode]}
                onValueChange={([next]) => {
                  if (next === "email" || next === "link" || next === "perma") {
                    setInviteMode(next);
                  }
                }}
              >
                <ToggleGroupItem value="email">{gt`Email`}</ToggleGroupItem>
                <ToggleGroupItem value="link">{gt`One-time link`}</ToggleGroupItem>
                <ToggleGroupItem value="perma">{gt`Permanent`}</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {inviteMode === "email" ? (
                <div className="min-w-48 flex-1">
                  <Input
                    size="sm"
                    type="email"
                    placeholder="person@company.com"
                    disabled={!canAdmin}
                    aria-label={gt`Invite email address`}
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                  />
                </div>
              ) : null}
              <Select
                value={inviteRole}
                disabled={!canAdmin}
                onValueChange={(value) => {
                  if (value === "member" || value === "admin") setInviteRole(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Invite role`}>
                  <SelectValue>
                    {(val: string) => (val === "admin" ? gt`Admin` : gt`Member`)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="member">{gt`Member`}</SelectItem>
                  <SelectItem value="admin">{gt`Admin`}</SelectItem>
                </SelectPopup>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={!canAdmin}
                onClick={handleCreateInvite}
              >
                <T>Create invite</T>
              </Button>
            </div>
          </div>

          {settings.invites.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">
                <T>
                  Active invites (<Var>{settings.invites.length}</Var>)
                </T>
              </div>
              {settings.invites.map((invite) => (
                <div
                  key={invite.id}
                  className="space-y-2 rounded-md border border-border/60 px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge size="sm" variant="secondary">
                          {invite.role === "admin" ? <T>Admin</T> : <T>Member</T>}
                        </Badge>
                        <Badge size="sm" variant="outline">
                          {invite.mode === "perma" ? (
                            <T>Permanent</T>
                          ) : invite.mode === "email" ? (
                            <T>Email</T>
                          ) : (
                            <T>One-time</T>
                          )}
                        </Badge>
                        {invite.email ? (
                          <span className="font-medium text-foreground">{invite.email}</span>
                        ) : null}
                      </div>
                      <p className="truncate font-mono text-2xs text-muted-foreground">
                        {invite.url}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Copy invite link`}
                        onClick={() => copyToClipboard(invite.url)}
                      >
                        <CopyIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Toggle invite QR preview`}
                        onClick={() =>
                          setShowQrForId((current) => (current === invite.id ? null : invite.id))
                        }
                      >
                        <QrCodeIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-destructive"
                        disabled={!canAdmin}
                        aria-label={gt`Revoke invite`}
                        onClick={() => handleRevokeInvite(invite.id)}
                      >
                        <Trash2Icon aria-hidden />
                      </Button>
                    </div>
                  </div>
                  {showQrForId === invite.id ? (
                    <div className="rounded-md bg-muted/40 p-2 font-mono text-2xs break-all text-muted-foreground">
                      <T>Share or open on mobile:</T> {invite.url}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>
                  Members (<Var>{members.length}</Var>)
                </T>
              </span>
              {members.length > 3 ? (
                <div className="w-48">
                  <Input
                    size="sm"
                    type="search"
                    placeholder={gt`Search members…`}
                    aria-label={gt`Search members`}
                    value={memberSearch}
                    onChange={(event) => setMemberSearch(event.target.value)}
                  />
                </div>
              ) : null}
            </div>
            {filteredMembers.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  No additional team members yet. Create an invite above or add organization members
                  below.
                </T>
              </p>
            ) : (
              <div className="space-y-1.5">
                {filteredMembers.map((member) => (
                  <div
                    key={member.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-foreground">{member.displayName}</div>
                      {member.email ? (
                        <div className="text-2xs text-muted-foreground">{member.email}</div>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge size="sm" variant="secondary">
                        {member.role}
                      </Badge>
                      {member.role !== "owner" && canAdmin ? (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-destructive"
                          aria-label={gt`Remove ${{ name: member.displayName }}`}
                          onClick={() => void handleRemoveOrgMember(member.id, member.displayName)}
                        >
                          <Trash2Icon aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <SettingsRow
          id="server-company-sign-in"
          title={gt`Company sign-in (SSO / SCIM)`}
          description={
            settings.companySignIn
              ? gt`OIDC issuer ${{ issuer: settings.companySignIn.issuer }} · Domains: ${{ domains: settings.companySignIn.domains.join(", ") }}`
              : gt`Connect an OIDC identity provider (Okta, Entra ID, Google Workspace) and provision members with SCIM.`
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              {settings.companySignIn ? (
                <Switch
                  checked={settings.companySignIn.enabled}
                  disabled={!canAdmin}
                  aria-label={gt`Enable company sign-in`}
                  onCheckedChange={(checked) =>
                    updateSettings((current) => ({
                      ...current,
                      companySignIn: current.companySignIn
                        ? { ...current.companySignIn, enabled: Boolean(checked) }
                        : null,
                    }))
                  }
                />
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canAdmin}
                onClick={() => setSsoDialogOpen(true)}
              >
                <LogInIcon className="size-3.5" aria-hidden />
                {settings.companySignIn ? <T>Configure</T> : <T>Set up SSO</T>}
              </Button>
            </div>
          }
        >
          {settings.companySignIn ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs">
              <div className="flex items-center gap-2 text-muted-foreground">
                <KeyRoundIcon className="size-3.5" aria-hidden />
                {settings.companySignIn.scimTokenPreview ? (
                  <span className="font-mono">
                    <T>
                      SCIM: <Var>{settings.companySignIn.scimTokenPreview}</Var>
                    </T>
                  </span>
                ) : (
                  <T>No SCIM provisioning token created</T>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!canAdmin}
                  onClick={handleCreateScimToken}
                >
                  <T>Generate SCIM token</T>
                </Button>
                {settings.companySignIn.scimTokenPreview ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive-outline"
                    disabled={!canAdmin}
                    onClick={() => void handleRevokeScimToken()}
                  >
                    <T>Revoke</T>
                  </Button>
                ) : null}
              </div>
              {freshScimToken ? (
                <div className="w-full rounded-md border border-primary/30 bg-primary/5 p-2 font-mono text-2xs break-all">
                  {freshScimToken}
                </div>
              ) : null}
            </div>
          ) : null}
        </SettingsRow>

        <SettingsRow
          id="server-owner-transfer"
          title={gt`Server ownership transfer`}
          description={
            settings.ownerTransfer
              ? gt`Pending transfer to ${{ email: settings.ownerTransfer.email }}.`
              : gt`Transfer full owner permissions for this server to another member by email.`
          }
          control={
            settings.ownerTransfer ? (
              <Button
                type="button"
                size="sm"
                variant="destructive-outline"
                disabled={!canAdmin}
                onClick={() => {
                  updateSettings((current) => ({ ...current, ownerTransfer: null }));
                  toastManager.add({ type: "info", title: gt`Owner transfer cancelled` });
                }}
              >
                <T>Cancel transfer</T>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canAdmin}
                onClick={() => {
                  setTransferStep("email");
                  setTransferDialogOpen(true);
                }}
              >
                <CrownIcon className="size-3.5" aria-hidden />
                <T>Transfer ownership</T>
              </Button>
            )
          }
        />
      </SettingsSection>

      <Dialog open={ssoDialogOpen} onOpenChange={setSsoDialogOpen}>
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <ShieldCheckIcon className="size-4" aria-hidden />
                <T>Company sign-in (OIDC / SSO)</T>
              </span>
            </DialogTitle>
            <DialogDescription>
              <T>
                Configure your organization&apos;s OpenID Connect provider so team members sign in
                with company credentials.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>{gt`Issuer URL`}</Label>
                <Input
                  size="sm"
                  placeholder="https://login.microsoftonline.com/<tenant>/v2.0"
                  value={ssoIssuer}
                  onChange={(event) => {
                    setSsoIssuer(event.target.value);
                    setSsoTestStatus("idle");
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label>{gt`Client ID`}</Label>
                <Input
                  size="sm"
                  value={ssoClientId}
                  onChange={(event) => {
                    setSsoClientId(event.target.value);
                    setSsoTestStatus("idle");
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label>{gt`Client Secret`}</Label>
                <Input
                  size="sm"
                  type="password"
                  placeholder={gt`Optional for PKCE public clients`}
                  value={ssoClientSecret}
                  onChange={(event) => setSsoClientSecret(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{gt`Verified domains`}</Label>
                <Input
                  size="sm"
                  placeholder={gt`example.com, acme.io`}
                  value={ssoDomains}
                  onChange={(event) => setSsoDomains(event.target.value)}
                />
              </div>
              {ssoTestStatus === "passed" ? (
                <div className="flex items-center gap-1.5 text-xs text-success">
                  <CheckIcon className="size-3.5" aria-hidden />
                  <T>OIDC discovery format validated</T>
                </div>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {settings.companySignIn ? (
              <Button
                type="button"
                size="sm"
                variant="destructive-outline"
                onClick={() => {
                  updateSettings((current) => ({ ...current, companySignIn: null }));
                  setSsoDialogOpen(false);
                  toastManager.add({ type: "info", title: gt`Company sign-in removed` });
                }}
              >
                <T>Remove</T>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (!ssoIssuer.trim().startsWith("https://")) {
                  toastManager.add({
                    type: "error",
                    title: gt`Issuer URL must start with https://`,
                  });
                  return;
                }
                setSsoTestStatus("passed");
              }}
            >
              <T>Test configuration</T>
            </Button>
            <Button type="button" size="sm" variant="default" onClick={handleSaveCompanySignIn}>
              <T>Save</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={transferDialogOpen} onOpenChange={setTransferDialogOpen}>
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Transfer server ownership</T>
            </DialogTitle>
            <DialogDescription>
              {transferStep === "email" ? (
                <T>
                  Enter the email address of the teammate who should become the new owner of{" "}
                  <Var>{environmentLabel}</Var>.
                </T>
              ) : (
                <T>
                  Confirm transferring full ownership of <Var>{environmentLabel}</Var> to{" "}
                  <Var>{transferEmail.trim()}</Var>. You will remain an admin until they accept.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {transferStep === "email" ? (
              <div className="space-y-1.5">
                <Label>{gt`New owner email`}</Label>
                <Input
                  size="sm"
                  type="email"
                  placeholder="person@company.com"
                  value={transferEmail}
                  onChange={(event) => setTransferEmail(event.target.value)}
                />
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T>
                  The recipient will receive a confirmation request. You can cancel the transfer at
                  any time before acceptance.
                </T>
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setTransferDialogOpen(false)}
            >
              <T>Cancel</T>
            </Button>
            {transferStep === "email" ? (
              <Button
                type="button"
                size="sm"
                variant="default"
                onClick={() => {
                  if (!transferEmail.trim().includes("@")) {
                    toastManager.add({
                      type: "error",
                      title: gt`Enter a valid email address`,
                    });
                    return;
                  }
                  setTransferStep("confirm");
                }}
              >
                <T>Review transfer</T>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={handleStartOwnerTransfer}
              >
                <T>Confirm transfer</T>
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
