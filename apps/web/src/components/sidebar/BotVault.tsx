import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_VAULT_API_KEY_LIMIT,
  OPENBOT_VAULT_NOTES_LIMIT,
  OPENBOT_VAULT_PASSWORD_LIMIT,
  type OpenBotVaultItemSummary,
  type OpenBotVaultSecretField,
  type OpenBotVaultSecretRequest,
  type OpenBotVaultSnapshot,
  type OpenBotVaultTwoStepCode,
} from "@t3tools/contracts/openbotVault";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  CreditCardIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  KeyRoundIcon,
  KeySquareIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UploadIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { type ClipboardEvent, useEffect, useEffectEvent, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { OpenBotEnvironment } from "../../state/botProjects";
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
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { openOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { VaultLinkedAccounts } from "./VaultLinkedAccounts";

type FilterKind = "all" | "login" | "card" | "contact" | "apiKey";
type ItemKind = "login" | "card" | "contact" | "apiKey";

interface LiveTwoStepCode {
  readonly id: string;
  readonly code: string;
  readonly period: number;
  readonly expiresAt: number;
}

const EMPTY_SELECT_VALUE = "__empty__";

const VAULT_COUNTRY_CODES = [
  "AR",
  "AT",
  "AU",
  "BE",
  "BR",
  "CA",
  "CH",
  "CL",
  "CN",
  "CO",
  "CZ",
  "DE",
  "DK",
  "EG",
  "ES",
  "FI",
  "FR",
  "GB",
  "GR",
  "HK",
  "HU",
  "ID",
  "IE",
  "IL",
  "IN",
  "IT",
  "JP",
  "KR",
  "MX",
  "MY",
  "NL",
  "NO",
  "NZ",
  "PH",
  "PL",
  "PT",
  "RO",
  "SA",
  "SE",
  "SG",
  "TH",
  "TR",
  "TW",
  "UA",
  "US",
  "VN",
  "ZA",
] as const;

function buildCountryOptions(): ReadonlyArray<{ readonly code: string; readonly name: string }> {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    displayNames = new Intl.DisplayNames(undefined, { type: "region" });
  } catch {
    displayNames = null;
  }
  return VAULT_COUNTRY_CODES.map((code) => ({
    code,
    name: displayNames?.of(code) ?? code,
  })).toSorted((left, right) => left.name.localeCompare(right.name));
}

const COUNTRY_OPTIONS = buildCountryOptions();
const COUNTRY_NAME_BY_CODE = new Map(COUNTRY_OPTIONS.map((entry) => [entry.code, entry.name]));

function countryDisplayName(code: string): string {
  const upper = code.trim().toUpperCase();
  if (!upper) return "";
  return COUNTRY_NAME_BY_CODE.get(upper) ?? upper;
}

function formatContactAddress(
  item: Extract<OpenBotVaultItemSummary, { readonly kind: "contact" }>,
): string {
  return [
    item.address,
    item.address2,
    item.city,
    item.region,
    item.postalCode,
    countryDisplayName(item.country),
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

function buildOtpAuthQrUri(rawKey: string, website: string, username: string): string | null {
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  if (/^otpauth:\/\/totp\//iu.test(trimmed)) return trimmed;
  const compact = trimmed.replace(/[\s-]+/gu, "").toUpperCase();
  if (!/^[A-Z2-7]+=*$/u.test(compact) || compact.length < 8) return null;
  const issuer =
    website
      .trim()
      .replace(/^https?:\/\//iu, "")
      .split("/")[0] || "Vault";
  const account = username.trim() || "account";
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(compact)}&issuer=${encodeURIComponent(issuer)}`;
}

const formatTwoStepCode = (code: string): string =>
  code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code.replace(/(.{3})(?=.)/gu, "$1 ");

const twoStepSecondsLeft = (entry: LiveTwoStepCode, now: number): number =>
  Math.max(0, Math.ceil((entry.expiresAt - now) / 1000));

const LINE_BREAK = /[\r\n]/u;

function VaultSecretInput({
  value,
  onChange,
  placeholder,
  maxLength,
  allowMultiline = false,
  saved = false,
  onReveal,
  showLabel,
  hideLabel,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly allowMultiline?: boolean;
  readonly saved?: boolean;
  readonly onReveal?: (() => Promise<string | null>) | undefined;
  readonly showLabel: string;
  readonly hideLabel: string;
}) {
  const [shown, setShown] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const isMultiline = allowMultiline && LINE_BREAK.test(value);

  const toggle = () => {
    if (shown) {
      setShown(false);
      return;
    }
    if (saved && value === "" && onReveal) {
      setRevealing(true);
      void onReveal()
        .then((revealed) => {
          if (revealed !== null) {
            onChange(revealed);
            setShown(true);
          }
        })
        .finally(() => setRevealing(false));
      return;
    }
    setShown(true);
  };

  const pasteLines = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = (event.clipboardData?.getData("text") ?? "").replace(/\r\n?/gu, "\n");
    if (!allowMultiline || !LINE_BREAK.test(text)) return;
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const next = isMultiline ? text : input.value.slice(0, start) + text + input.value.slice(end);
    onChange(next.slice(0, maxLength));
  };

  return (
    <div className="flex items-start gap-1.5">
      <div className="min-w-0 flex-1">
        {isMultiline && shown ? (
          <Textarea
            rows={6}
            autoComplete="off"
            spellCheck={false}
            maxLength={maxLength}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <Input
            type={shown ? "text" : "password"}
            font={allowMultiline ? "mono" : "default"}
            autoComplete="off"
            spellCheck={false}
            maxLength={maxLength}
            readOnly={isMultiline}
            placeholder={placeholder}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onPaste={pasteLines}
          />
        )}
      </div>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={revealing}
        aria-label={shown ? hideLabel : showLabel}
        onClick={toggle}
      >
        {shown ? (
          <EyeOffIcon className="size-3.5" aria-hidden />
        ) : (
          <EyeIcon className="size-3.5" aria-hidden />
        )}
      </Button>
    </div>
  );
}

interface VaultDraft {
  readonly id: string | null;
  readonly kind: ItemKind;
  readonly agents: string[] | null;
  readonly website: string;
  readonly username: string;
  readonly password: string;
  readonly hasTwoStep: boolean;
  readonly twoStepKey: string;
  readonly twoStepRemoved: boolean;
  readonly notes: string;
  readonly label: string;
  readonly nameOnCard: string;
  readonly number: string;
  readonly expMonth: string;
  readonly expYear: string;
  readonly securityCode: string;
  readonly billingContactId: string;
  readonly fillSites: readonly string[];
  readonly fullName: string;
  readonly address: string;
  readonly address2: string;
  readonly city: string;
  readonly region: string;
  readonly postalCode: string;
  readonly country: string;
  readonly phone: string;
  readonly email: string;
  readonly name: string;
  readonly key: string;
}

const emptyDraft = (kind: ItemKind): VaultDraft => ({
  id: null,
  kind,
  agents: null,
  website: "",
  username: "",
  password: "",
  hasTwoStep: false,
  twoStepKey: "",
  twoStepRemoved: false,
  notes: "",
  label: "",
  nameOnCard: "",
  number: "",
  expMonth: "01",
  expYear: String(new Date().getFullYear() + 3),
  securityCode: "",
  billingContactId: "",
  fillSites: [],
  fullName: "",
  address: "",
  address2: "",
  city: "",
  region: "",
  postalCode: "",
  country: "",
  phone: "",
  email: "",
  name: "",
  key: "",
});

const draftFromItem = (item: OpenBotVaultItemSummary): VaultDraft => {
  const base = emptyDraft(item.kind);
  const agents = item.agents ? [...item.agents] : null;
  switch (item.kind) {
    case "login":
      return {
        ...base,
        id: item.id,
        agents,
        website: item.website,
        username: item.username,
        hasTwoStep: item.hasTwoStep,
        twoStepRemoved: false,
        notes: item.notes,
      };
    case "card":
      return {
        ...base,
        id: item.id,
        agents,
        label: item.label,
        nameOnCard: item.nameOnCard,
        expMonth: String(item.expMonth).padStart(2, "0"),
        expYear: String(item.expYear),
        billingContactId: item.billingContactId ?? "",
        fillSites: [...item.fillSites],
      };
    case "contact":
      return {
        ...base,
        id: item.id,
        agents,
        label: item.label,
        fullName: item.fullName,
        address: item.address,
        address2: item.address2,
        city: item.city,
        region: item.region,
        postalCode: item.postalCode,
        country: item.country,
        phone: item.phone,
        email: item.email,
      };
    case "apiKey":
      return {
        ...base,
        id: item.id,
        agents,
        name: item.name,
        notes: item.notes,
      };
  }
};

const toSavePayload = (draft: VaultDraft): Record<string, unknown> => {
  const scope = { agents: draft.agents, agentIds: draft.agents };
  switch (draft.kind) {
    case "login": {
      const trimmedTwoStep = draft.twoStepKey.trim();
      return {
        kind: "login",
        id: draft.id,
        website: draft.website,
        username: draft.username,
        notes: draft.notes,
        password: draft.id !== null && draft.password.length === 0 ? null : draft.password,
        ...(trimmedTwoStep.length > 0
          ? { twoStepKey: trimmedTwoStep }
          : draft.twoStepRemoved
            ? { twoStepKey: "" }
            : {}),
        ...scope,
      };
    }
    case "card":
      return {
        kind: "card",
        id: draft.id,
        label: draft.label,
        nameOnCard: draft.nameOnCard,
        expMonth: Number.parseInt(draft.expMonth, 10) || 1,
        expYear: Number.parseInt(draft.expYear, 10) || 2030,
        billingContactId: draft.billingContactId || null,
        number: draft.id !== null && draft.number.length === 0 ? null : draft.number,
        securityCode:
          draft.id !== null && draft.securityCode.length === 0 ? null : draft.securityCode,
        fillSites: [...draft.fillSites],
        ...scope,
      };
    case "contact":
      return {
        kind: "contact",
        id: draft.id,
        label: draft.label,
        fullName: draft.fullName,
        address: draft.address,
        address2: draft.address2,
        city: draft.city,
        region: draft.region,
        postalCode: draft.postalCode,
        country: draft.country,
        phone: draft.phone,
        email: draft.email,
        ...scope,
      };
    case "apiKey":
      return {
        kind: "apiKey",
        id: draft.id,
        name: draft.name.trim().toUpperCase(),
        notes: draft.notes,
        key: draft.id !== null && draft.key.trim().length === 0 ? null : draft.key,
        ...scope,
      };
  }
};

const itemTitle = (item: OpenBotVaultItemSummary): string => {
  switch (item.kind) {
    case "login":
      return item.website;
    case "card":
      return item.label || item.nameOnCard || `•••• ${item.last4}`;
    case "contact":
      return item.label || item.fullName || item.email || item.phone;
    case "apiKey":
      return item.name;
  }
};

const itemSubtitle = (item: OpenBotVaultItemSummary): string => {
  switch (item.kind) {
    case "login":
      return item.username || item.notes;
    case "card":
      return [
        item.brand ? item.brand.toUpperCase() : null,
        `•••• ${item.last4}`,
        `${String(item.expMonth).padStart(2, "0")}/${String(item.expYear % 100).padStart(2, "0")}`,
      ]
        .filter(Boolean)
        .join(" · ");
    case "contact":
      return [item.fullName, item.email, item.phone].filter(Boolean).join(" · ");
    case "apiKey":
      return item.notes;
  }
};

const itemSearchText = (item: OpenBotVaultItemSummary): string =>
  `${itemTitle(item)} ${itemSubtitle(item)} ${item.kind}`.toLowerCase();

interface SecretRequestDraft {
  readonly itemId: string;
  readonly manualUsername: string;
  readonly manualSecret: string;
  readonly saveToVault: boolean;
}

const matchingItemsForRequest = (
  request: OpenBotVaultSecretRequest,
  items: readonly OpenBotVaultItemSummary[],
): readonly OpenBotVaultItemSummary[] => {
  switch (request.kind) {
    case "login":
      return items.filter((item) => item.kind === "login");
    case "card":
      return items.filter((item) => item.kind === "card");
    case "apiKey":
      return items.filter((item) => item.kind === "apiKey");
    case "vaultItem":
      return items;
  }
};

export default function BotVault({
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
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle>
              <T>Vault</T>
            </DialogTitle>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                openOpenBotWorkspaceModal("integrations", { integrationsTab: "messaging" })
              }
            >
              <PlugIcon className="size-3.5" aria-hidden />
              <T>External channels & connectors</T>
            </Button>
          </div>
          <DialogDescription>
            <T>
              Store encrypted logins, payment cards, contacts, and API keys for your bots, or sync
              password managers (1Password, Bitwarden, Proton Pass). Secrets stay outside workspaces
              and are only disclosed when authorized.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <VaultEnvironmentPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function BotVaultPanel({
  environmentId,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  return <VaultEnvironmentPanel environmentId={environmentId} label={label} />;
}

function TwoStepCodesDialog({
  environmentId,
  logins,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly logins: ReadonlyArray<Extract<OpenBotVaultItemSummary, { readonly kind: "login" }>>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction);
  const [liveCodes, setLiveCodes] = useState<ReadonlyArray<LiveTwoStepCode>>([]);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const refreshingRef = useRef(false);

  const fetchCodes = useEffectEvent(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    const res = await runAction({ environmentId, input: { _tag: "codes" } });
    refreshingRef.current = false;
    setLoading(false);
    if (res._tag === "Success" && res.value._tag === "codes") {
      const receivedAt = Date.now();
      setNow(receivedAt);
      setLiveCodes(
        res.value.codes.map((entry: OpenBotVaultTwoStepCode) => ({
          id: entry.id,
          code: entry.code,
          period: entry.period,
          expiresAt: receivedAt + entry.remainingMs,
        })),
      );
    }
  });

  const handleManualRefresh = () => {
    setLoading(true);
    void fetchCodes();
  };

  const handleTick = useEffectEvent((tick: number) => {
    setNow(tick);
    if (liveCodes.some((entry) => entry.expiresAt <= tick)) {
      void fetchCodes();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize live 2FA countdown and auto-refresh expired TOTP codes while the dialog is open.
  useEffect(() => {
    const initial = window.setTimeout(() => {
      void fetchCodes();
    }, 0);
    const timer = window.setInterval(() => {
      handleTick(Date.now());
    }, 1000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, []);

  const codeById = new Map(liveCodes.map((entry) => [entry.id, entry]));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>2FA codes</T>
          </DialogTitle>
          <DialogDescription>
            <T>One-time verification codes refresh automatically when they expire.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {loading && liveCodes.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              <T>Loading 2FA codes…</T>
            </p>
          ) : logins.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              <T>No logins have two-step verification keys saved.</T>
            </p>
          ) : (
            <div className="divide-y rounded-lg border">
              {logins.map((login) => {
                const entry = codeById.get(login.id);
                const remaining = entry ? twoStepSecondsLeft(entry, now) : 0;
                const period = entry && entry.period > 0 ? entry.period : 30;
                const percent = Math.min(100, Math.max(0, (remaining / period) * 100));
                const expiring = remaining <= 5;
                return (
                  <div key={login.id} className="space-y-1.5 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{login.website}</p>
                        {login.username ? (
                          <p className="truncate text-xs text-muted-foreground">{login.username}</p>
                        ) : null}
                      </div>
                      {entry ? (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-base font-semibold tracking-wider tabular-nums">
                            {formatTwoStepCode(entry.code)}
                          </span>
                          <Badge variant={expiring ? "destructive" : "secondary"} size="sm">
                            {remaining}s
                          </Badge>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Copy 2FA code for ${{ site: login.website }}`}
                            onClick={() => {
                              void navigator.clipboard.writeText(entry.code);
                              toastManager.add({ type: "success", title: gt`Copied 2FA code` });
                            }}
                          >
                            <CopyIcon className="size-3.5" aria-hidden />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          <T>Unavailable</T>
                        </span>
                      )}
                    </div>
                    {entry ? (
                      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={
                            expiring
                              ? "h-full bg-warning transition-[width] duration-300"
                              : "h-full bg-primary transition-[width] duration-300"
                          }
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={handleManualRefresh}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            <T>Refresh</T>
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function VaultEnvironmentPanel({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction);

  const [filter, setFilter] = useState<FilterKind>("all");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<VaultDraft | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [inlineTwoStepCodes, setInlineTwoStepCodes] = useState<
    ReadonlyMap<string, LiveTwoStepCode>
  >(() => new Map());
  const [inlineClockNow, setInlineClockNow] = useState(() => Date.now());
  const inlineCodesBusyRef = useRef(false);
  const [codesOpen, setCodesOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bitwardenOpen, setBitwardenOpen] = useState(false);
  const [bwMode, setBwMode] = useState<"api" | "cli">("api");
  const [bwServerUrl, setBwServerUrl] = useState("https://vault.bitwarden.com");
  const [bwClientId, setBwClientId] = useState("");
  const [bwClientSecret, setBwClientSecret] = useState("");
  const [bwMasterPassword, setBwMasterPassword] = useState("");
  const [bwSessionKey, setBwSessionKey] = useState("");
  const [opOpen, setOpOpen] = useState(false);
  const [opMode, setOpMode] = useState<"desktop" | "token">("desktop");
  const [opDesktopAccount, setOpDesktopAccount] = useState("");
  const [opToken, setOpToken] = useState("");
  const [ppOpen, setPpOpen] = useState(false);
  const [ppConnectOpen, setPpConnectOpen] = useState(false);
  const [ppAccessKey, setPpAccessKey] = useState("");
  const [ppVaultName, setPpVaultName] = useState("");
  const [ppCliPath, setPpCliPath] = useState("");
  const [secretDrafts, setSecretDrafts] = useState<Record<string, SecretRequestDraft>>({});
  const fileRef = useRef<HTMLInputElement | null>(null);

  const bots: readonly OpenBotBot[] = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const agentOptions = [
    ...(bots.some((bot) => bot.id === "code") ? [] : [{ id: "code", name: gt`Code` }]),
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
  ];
  const agentNameById = new Map(agentOptions.map((agent) => [agent.id, agent.name]));

  const twoStepLoginIds = AsyncResult.isSuccess(snapshotResult)
    ? snapshotResult.value.items
        .filter((item) => item.kind === "login" && item.hasTwoStep)
        .map((item) => item.id)
        .join(",")
    : "";
  const twoStepLoginKey = twoStepLoginIds ? `${environmentId}:${twoStepLoginIds}` : "";

  const refreshInlineTwoStepCodes = useEffectEvent(async () => {
    if (!twoStepLoginKey || inlineCodesBusyRef.current) return;
    inlineCodesBusyRef.current = true;
    const res = await runAction({ environmentId, input: { _tag: "codes" } });
    inlineCodesBusyRef.current = false;
    if (res._tag === "Success" && res.value._tag === "codes") {
      const receivedAt = Date.now();
      setInlineClockNow(receivedAt);
      setInlineTwoStepCodes(
        new Map(
          res.value.codes.map((entry: OpenBotVaultTwoStepCode) => [
            entry.id,
            {
              id: entry.id,
              code: entry.code,
              period: entry.period,
              expiresAt: receivedAt + entry.remainingMs,
            },
          ]),
        ),
      );
    }
  });

  const tickInlineTwoStep = useEffectEvent((tick: number) => {
    setInlineClockNow(tick);
    if (
      twoStepLoginKey &&
      [...inlineTwoStepCodes.values()].some((entry) => entry.expiresAt <= tick)
    ) {
      void refreshInlineTwoStepCodes();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep inline login 2FA TOTP badges synchronized and refresh when codes expire.
  useEffect(() => {
    if (!twoStepLoginKey) return;
    const kickoff = window.setTimeout(() => {
      void refreshInlineTwoStepCodes();
    }, 0);
    const timer = window.setInterval(() => {
      tickInlineTwoStep(Date.now());
    }, 1000);
    return () => {
      window.clearTimeout(kickoff);
      window.clearInterval(timer);
    };
  }, [twoStepLoginKey]);

  if (AsyncResult.isFailure(snapshotResult)) {
    return <WorkspaceQueryFailure cause={snapshotResult.cause} />;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading vault…</T>
      </p>
    );
  }

  const snapshot: OpenBotVaultSnapshot = snapshotResult.value;
  const contacts = snapshot.items.filter((item) => item.kind === "contact");
  const twoStepLogins = snapshot.items.filter(
    (item): item is Extract<OpenBotVaultItemSummary, { readonly kind: "login" }> =>
      item.kind === "login" && item.hasTwoStep,
  );
  const needle = search.trim().toLowerCase();
  const visible = snapshot.items.filter(
    (item) =>
      (filter === "all" || item.kind === filter) &&
      (needle.length === 0 || itemSearchText(item).includes(needle)),
  );

  const handleSave = () => {
    if (!draft) return;
    setSaving(true);
    void runAction({
      environmentId,
      input: { _tag: "save", item: toSavePayload(draft) },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setDraft(null);
          toastManager.add({ type: "success", title: gt`Saved to Vault` });
        }
      })
      .finally(() => setSaving(false));
  };

  const handleDelete = (item: OpenBotVaultItemSummary) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Delete "${{ name: itemTitle(item) }}" from the Vault?`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runAction({ environmentId, input: { _tag: "delete", id: item.id } });
    });
  };

  const handleReveal = (id: string, field: OpenBotVaultSecretField) => {
    const key = `${id}:${field}`;
    if (key in revealed) {
      setRevealed((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      return;
    }
    void runAction({ environmentId, input: { _tag: "reveal", id, field } }).then((res) => {
      if (res._tag === "Success" && res.value._tag === "secret") {
        const secret = res.value.value;
        setRevealed((current) => ({ ...current, [key]: secret }));
      }
    });
  };

  const handleCopyText = (text: string, labelText: string) => {
    void navigator.clipboard.writeText(text);
    toastManager.add({ type: "success", title: labelText });
  };

  const handleCopySecret = (id: string, field: OpenBotVaultSecretField, labelText?: string) => {
    void runAction({ environmentId, input: { _tag: "reveal", id, field } }).then((res) => {
      if (res._tag === "Success" && res.value._tag === "secret") {
        void navigator.clipboard.writeText(res.value.value);
        toastManager.add({ type: "success", title: labelText ?? gt`Copied to clipboard` });
      }
    });
  };

  const handleDisconnectBitwarden = () => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect Bitwarden? Bots will no longer be able to read logins from Bitwarden.`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runAction({ environmentId, input: { _tag: "bitwardenDisconnect" } });
    });
  };

  const handleDisconnectOnePassword = () => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect 1Password? Bots will no longer be able to read logins from 1Password.`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runAction({ environmentId, input: { _tag: "onePasswordDisconnect" } });
    });
  };

  const handleDisconnectProtonPass = () => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect Proton Pass? Bots will no longer be able to read logins from Proton Pass.`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runAction({ environmentId, input: { _tag: "protonPassDisconnect" } });
    });
  };

  const handleImportCsv = (file: File) => {
    void file.text().then((csv) => {
      void runAction({ environmentId, input: { _tag: "importCsv", csv } }).then((res) => {
        if (res._tag === "Success" && res.value._tag === "imported") {
          toastManager.add({
            type: "success",
            title: gt`Imported ${{ imported: res.value.imported }} logins (${{ skipped: res.value.skipped }} skipped)`,
          });
        }
      });
    });
  };

  const handleReset = () => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Reset the Vault? This permanently deletes every saved login, card, contact, and API key on this host.`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runAction({ environmentId, input: { _tag: "reset" } });
    });
  };

  const handleBitwardenConnect = () => {
    setSaving(true);
    const input =
      bwMode === "cli"
        ? {
            _tag: "bitwardenConnectCli" as const,
            sessionKey: bwSessionKey.trim(),
            ...(bwServerUrl.trim() ? { serverUrl: bwServerUrl.trim() } : {}),
          }
        : {
            _tag: "bitwardenConnect" as const,
            serverUrl: bwServerUrl,
            clientId: bwClientId,
            clientSecret: bwClientSecret,
            masterPassword: bwMasterPassword,
          };
    void runAction({
      environmentId,
      input,
    })
      .then((res) => {
        if (res._tag === "Success") {
          setBitwardenOpen(false);
          setBwMasterPassword("");
          setBwClientSecret("");
          setBwSessionKey("");
        }
      })
      .finally(() => setSaving(false));
  };

  const handleOnePasswordDesktopConnect = () => {
    setSaving(true);
    const account = opDesktopAccount.trim();
    void runAction({
      environmentId,
      input: {
        _tag: "onePasswordDesktopConnect",
        ...(account ? { account } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setOpOpen(false);
          setOpDesktopAccount("");
        }
      })
      .finally(() => setSaving(false));
  };

  const handleOnePasswordDesktopCancel = () => {
    setSaving(true);
    void runAction({
      environmentId,
      input: { _tag: "onePasswordDesktopCancel" },
    }).finally(() => setSaving(false));
  };

  const secretDraftFor = (req: OpenBotVaultSecretRequest): SecretRequestDraft =>
    secretDrafts[req.id] ?? {
      itemId: req.itemId ?? "",
      manualUsername: "",
      manualSecret: "",
      saveToVault: false,
    };

  const updateSecretDraft = (
    req: OpenBotVaultSecretRequest,
    patch: Partial<SecretRequestDraft>,
  ) => {
    setSecretDrafts((current) => {
      const base = current[req.id] ?? {
        itemId: req.itemId ?? "",
        manualUsername: "",
        manualSecret: "",
        saveToVault: false,
      };
      return { ...current, [req.id]: { ...base, ...patch } };
    });
  };

  const handleRespondSecretRequest = (req: OpenBotVaultSecretRequest, approved: boolean) => {
    const reqDraft = secretDraftFor(req);
    setSaving(true);
    void runAction({
      environmentId,
      input: approved
        ? {
            _tag: "respondSecretRequest",
            requestId: req.id,
            approved: true,
            ...(reqDraft.itemId ? { itemId: reqDraft.itemId } : {}),
            ...(!reqDraft.itemId && reqDraft.manualSecret
              ? { manualSecret: reqDraft.manualSecret }
              : {}),
            ...(!reqDraft.itemId && reqDraft.manualUsername
              ? { manualUsername: reqDraft.manualUsername }
              : {}),
            ...(!reqDraft.itemId && reqDraft.saveToVault ? { saveToVault: true } : {}),
          }
        : {
            _tag: "respondSecretRequest",
            requestId: req.id,
            approved: false,
          },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setSecretDrafts((current) => {
            const next = { ...current };
            delete next[req.id];
            return next;
          });
        }
      })
      .finally(() => setSaving(false));
  };

  const handleDismissSecretRequest = (requestId: string) => {
    void runAction({
      environmentId,
      input: { _tag: "dismissSecretRequest", requestId },
    });
  };

  const handleOnePasswordInstallCli = () => {
    setSaving(true);
    void runAction({
      environmentId,
      input: { _tag: "onePasswordInstallCli" },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "success", title: gt`Installed 1Password CLI` });
        }
      })
      .finally(() => setSaving(false));
  };

  const handleProtonPassInstallCli = () => {
    setSaving(true);
    void runAction({
      environmentId,
      input: { _tag: "protonPassInstallCli" },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "success", title: gt`Installed Proton Pass CLI` });
        }
      })
      .finally(() => setSaving(false));
  };

  const handleProtonPassConnect = (key?: string) => {
    setSaving(true);
    void runAction({
      environmentId,
      input: {
        _tag: "protonPassConnect",
        ...(key?.trim() ? { key: key.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setPpConnectOpen(false);
          setPpAccessKey("");
        }
      })
      .finally(() => setSaving(false));
  };

  const handleProtonPassConfigure = () => {
    setSaving(true);
    void runAction({
      environmentId,
      input: {
        _tag: "protonPassConfigure",
        vaultName: ppVaultName.trim(),
        ...(ppCliPath.trim() ? { cliPath: ppCliPath.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setPpOpen(false);
        }
      })
      .finally(() => setSaving(false));
  };

  const handleProtonPassSync = () => {
    setSaving(true);
    void runAction({
      environmentId,
      input: { _tag: "protonPassSync" },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "success", title: gt`Synced items from Proton Pass` });
        }
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="space-y-4">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      {snapshot.pendingSecretRequests.length > 0 ? (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlertIcon className="size-4 text-primary" aria-hidden />
              <h4 className="text-sm font-semibold">
                <T>Pending Secret Requests</T>
              </h4>
              <Badge variant="outline">{snapshot.pendingSecretRequests.length}</Badge>
            </div>
          </div>
          <div className="space-y-2.5">
            {snapshot.pendingSecretRequests.map((req) => {
              const reqDraft = secretDraftFor(req);
              const matchingItems = matchingItemsForRequest(req, snapshot.items);
              const useManual = req.kind !== "card" && reqDraft.itemId === "";
              const canApprove =
                canManage &&
                !saving &&
                (reqDraft.itemId !== "" ||
                  (req.kind !== "card" && reqDraft.manualSecret.trim().length > 0));
              return (
                <div key={req.id} className="space-y-2.5 rounded-md border bg-background p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium wrap-anywhere">{req.label}</span>
                        <Badge variant="secondary">{req.kind}</Badge>
                        {req.website ? (
                          <span className="text-xs text-muted-foreground wrap-anywhere">
                            {req.website}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground wrap-anywhere">{req.reason}</p>
                      {req.fields.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                          <T>
                            Fields: <Var>{req.fields.join(", ")}</Var>
                          </T>
                        </p>
                      ) : null}
                    </div>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={!canManage}
                      aria-label={gt`Dismiss request`}
                      onClick={() => handleDismissSecretRequest(req.id)}
                    >
                      <XIcon className="size-3.5" aria-hidden />
                    </Button>
                  </div>

                  {matchingItems.length > 0
                    ? (() => {
                        const selectedItem = matchingItems.find(
                          (item) => item.id === reqDraft.itemId,
                        );
                        const selectedLabel = selectedItem
                          ? `${itemTitle(selectedItem)}${itemSubtitle(selectedItem) ? ` (${itemSubtitle(selectedItem)})` : ""}`
                          : req.kind === "card"
                            ? gt`Select a saved card…`
                            : gt`Enter a one-time value`;
                        return (
                          <Select
                            value={reqDraft.itemId || EMPTY_SELECT_VALUE}
                            onValueChange={(value) =>
                              updateSecretDraft(req, {
                                itemId: !value || value === EMPTY_SELECT_VALUE ? "" : value,
                              })
                            }
                          >
                            <SelectTrigger size="sm" aria-label={gt`Saved Vault item`}>
                              <SelectValue>{selectedLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup align="start">
                              <SelectItem value={EMPTY_SELECT_VALUE}>
                                {req.kind === "card"
                                  ? gt`Select a saved card…`
                                  : gt`Enter a one-time value`}
                              </SelectItem>
                              {matchingItems.map((item) => (
                                <SelectItem key={item.id} value={item.id}>
                                  {itemTitle(item)}
                                  {itemSubtitle(item) ? ` (${itemSubtitle(item)})` : ""}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        );
                      })()
                    : null}

                  {useManual ? (
                    <div className="grid gap-2">
                      {req.kind === "login" ? (
                        <Input
                          value={reqDraft.manualUsername}
                          onChange={(event) =>
                            updateSecretDraft(req, { manualUsername: event.target.value })
                          }
                          placeholder={gt`Username or email (optional)`}
                        />
                      ) : null}
                      <VaultSecretInput
                        value={reqDraft.manualSecret}
                        onChange={(manualSecret) => updateSecretDraft(req, { manualSecret })}
                        maxLength={
                          req.kind === "login"
                            ? OPENBOT_VAULT_PASSWORD_LIMIT
                            : OPENBOT_VAULT_API_KEY_LIMIT
                        }
                        allowMultiline={req.kind !== "login"}
                        placeholder={
                          req.kind === "login"
                            ? gt`One-time password`
                            : gt`One-time secret value or SSH private key`
                        }
                        showLabel={gt`Show secret`}
                        hideLabel={gt`Hide secret`}
                      />
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Checkbox
                          checked={reqDraft.saveToVault}
                          onCheckedChange={(checked) =>
                            updateSecretDraft(req, { saveToVault: checked === true })
                          }
                        />
                        <span>
                          <T>Save to Vault</T>
                        </span>
                      </label>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      size="xs"
                      variant="destructive"
                      disabled={!canManage || saving}
                      onClick={() => handleRespondSecretRequest(req, false)}
                    >
                      <T>Deny</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      disabled={!canApprove}
                      onClick={() => handleRespondSecretRequest(req, true)}
                    >
                      <T>Approve</T>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {snapshot.status !== "ready" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
          <span>
            {snapshot.status === "unreadable" ? (
              <T>The Vault file could not be decrypted on this host.</T>
            ) : (
              <T>Secret storage is currently unavailable on this host.</T>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage}
              onClick={() => void runAction({ environmentId, input: { _tag: "reload" } })}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Retry</T>
            </Button>
            <Button size="xs" variant="destructive" disabled={!canManage} onClick={handleReset}>
              <T>Reset Vault</T>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["all", gt`All`],
              ["login", gt`Logins`],
              ["card", gt`Cards`],
              ["contact", gt`Contacts`],
              ["apiKey", gt`API keys`],
            ] as const
          ).map(([value, title]) => (
            <Button
              key={value}
              size="xs"
              variant={filter === value ? "secondary" : "ghost"}
              onClick={() => setFilter(value)}
            >
              {title}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {twoStepLogins.length > 0 ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage}
              onClick={() => setCodesOpen(true)}
            >
              <ShieldCheckIcon className="size-3" aria-hidden />
              <T>2FA codes</T>
            </Button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) handleImportCsv(file);
              event.target.value = "";
            }}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={!canManage || snapshot.status !== "ready"}
            onClick={() => fileRef.current?.click()}
          >
            <UploadIcon className="size-3" aria-hidden />
            <T>Import CSV</T>
          </Button>
          <Button
            size="xs"
            variant="default"
            disabled={!canManage || snapshot.status !== "ready"}
            onClick={() => setDraft(emptyDraft(filter === "all" ? "apiKey" : filter))}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>Add item</T>
          </Button>
        </div>
      </div>

      <Input
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={gt`Search logins, cards, contacts, or API keys…`}
      />

      {visible.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          {needle ? (
            <T>No Vault items match your search.</T>
          ) : (
            <T>No items saved in the Vault yet.</T>
          )}
        </div>
      ) : (
        <div className="divide-y rounded-lg border">
          {visible.map((item) => {
            const secretField: OpenBotVaultSecretField | null =
              item.kind === "login"
                ? "password"
                : item.kind === "apiKey"
                  ? "key"
                  : item.kind === "card"
                    ? "number"
                    : null;
            const revealKey = secretField ? `${item.id}:${secretField}` : null;
            const revealedValue = revealKey ? revealed[revealKey] : undefined;
            return (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <span className="mt-0.5 text-muted-foreground">
                    {item.kind === "login" ? (
                      <GlobeIcon className="size-4" aria-hidden />
                    ) : item.kind === "card" ? (
                      <CreditCardIcon className="size-4" aria-hidden />
                    ) : item.kind === "contact" ? (
                      <UserRoundIcon className="size-4" aria-hidden />
                    ) : (
                      <KeySquareIcon className="size-4" aria-hidden />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm wrap-anywhere">{itemTitle(item)}</span>
                      {item.agents && item.agents.length > 0 ? (
                        <Badge variant="outline">
                          {item.agents.length === 1 ? (
                            (agentNameById.get(item.agents[0]!) ?? item.agents[0])
                          ) : (
                            <T>
                              <Var>{item.agents.length}</Var> agents
                            </T>
                          )}
                        </Badge>
                      ) : (
                        <Badge variant="secondary">
                          <T>All agents</T>
                        </Badge>
                      )}
                      {item.kind === "login" && item.hasTwoStep ? (
                        <Badge variant="outline">2FA</Badge>
                      ) : null}
                    </div>
                    {itemSubtitle(item) ? (
                      <p className="text-xs text-muted-foreground wrap-anywhere">
                        {itemSubtitle(item)}
                      </p>
                    ) : null}
                    {revealedValue !== undefined ? (
                      <p className="font-mono text-xs whitespace-pre-wrap wrap-anywhere text-foreground">
                        {revealedValue}
                      </p>
                    ) : null}
                    {item.kind === "card" && item.fillSites.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="text-2xs text-muted-foreground">
                          <T>Approved sites:</T>
                        </span>
                        {item.fillSites.map((site) => (
                          <Badge key={site} variant="outline" size="sm">
                            {site}
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {item.kind === "login" && item.hasTwoStep
                    ? (() => {
                        const codeEntry = inlineTwoStepCodes.get(item.id);
                        if (!codeEntry) return null;
                        const remaining = twoStepSecondsLeft(codeEntry, inlineClockNow);
                        return (
                          <Button
                            size="xs"
                            variant="outline"
                            aria-label={gt`Copy 2FA code for ${{ site: item.website }}`}
                            onClick={() => handleCopyText(codeEntry.code, gt`Copied 2FA code`)}
                          >
                            <span className="font-mono tabular-nums">
                              {formatTwoStepCode(codeEntry.code)}
                            </span>
                            <span className="text-2xs text-muted-foreground tabular-nums">
                              {remaining}s
                            </span>
                          </Button>
                        );
                      })()
                    : null}
                  {item.kind === "login" && item.username ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={gt`Copy username`}
                      title={gt`Copy username`}
                      onClick={() => handleCopyText(item.username, gt`Copied username`)}
                    >
                      <CopyIcon className="size-3" aria-hidden />
                      <T>User</T>
                    </Button>
                  ) : null}
                  {item.kind === "apiKey" ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={gt`Copy variable name`}
                      title={gt`Copy variable name`}
                      onClick={() => handleCopyText(item.name, gt`Copied variable name`)}
                    >
                      <CopyIcon className="size-3" aria-hidden />
                      <T>Var</T>
                    </Button>
                  ) : null}
                  {item.kind === "contact"
                    ? (() => {
                        const formattedAddress = formatContactAddress(item);
                        if (!formattedAddress) return null;
                        return (
                          <Button
                            size="xs"
                            variant="ghost"
                            aria-label={gt`Copy address`}
                            title={gt`Copy address`}
                            onClick={() => handleCopyText(formattedAddress, gt`Copied address`)}
                          >
                            <CopyIcon className="size-3" aria-hidden />
                            <T>Address</T>
                          </Button>
                        );
                      })()
                    : null}
                  {item.kind === "card" ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={gt`Copy CVV`}
                      title={gt`Copy CVV`}
                      onClick={() => handleCopySecret(item.id, "securityCode", gt`Copied CVV`)}
                    >
                      <CopyIcon className="size-3" aria-hidden />
                      <T>CVV</T>
                    </Button>
                  ) : null}
                  {secretField ? (
                    <>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={revealedValue !== undefined ? gt`Hide secret` : gt`Show secret`}
                        onClick={() => handleReveal(item.id, secretField)}
                      >
                        {revealedValue !== undefined ? (
                          <EyeOffIcon className="size-3.5" aria-hidden />
                        ) : (
                          <EyeIcon className="size-3.5" aria-hidden />
                        )}
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={
                          item.kind === "card"
                            ? gt`Copy card number`
                            : item.kind === "login"
                              ? gt`Copy password`
                              : gt`Copy key`
                        }
                        title={
                          item.kind === "card"
                            ? gt`Copy card number`
                            : item.kind === "login"
                              ? gt`Copy password`
                              : gt`Copy key`
                        }
                        onClick={() =>
                          handleCopySecret(
                            item.id,
                            secretField,
                            item.kind === "card"
                              ? gt`Copied card number`
                              : item.kind === "login"
                                ? gt`Copied password`
                                : gt`Copied key`,
                          )
                        }
                      >
                        <CopyIcon className="size-3.5" aria-hidden />
                      </Button>
                    </>
                  ) : null}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canManage}
                    aria-label={gt`Edit item`}
                    onClick={() => setDraft(draftFromItem(item))}
                  >
                    <PencilIcon className="size-3.5" aria-hidden />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canManage}
                    aria-label={gt`Delete item`}
                    onClick={() => handleDelete(item)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
            <div>
              <p className="text-sm font-medium">
                <T>Bitwarden</T>
              </p>
              <p className="text-xs text-muted-foreground">
                {snapshot.bitwarden.connected
                  ? gt`Connected (${{ server: snapshot.bitwarden.serverUrl ?? "Bitwarden" }})`
                  : snapshot.bitwarden.connecting
                    ? gt`Connecting…`
                    : (snapshot.bitwarden.error ?? gt`Connect Bitwarden CLI for website sign-ins.`)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {snapshot.bitwarden.connected ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage}
                  onClick={() =>
                    void runAction({ environmentId, input: { _tag: "bitwardenRefresh" } })
                  }
                >
                  <T>Refresh</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage}
                  onClick={handleDisconnectBitwarden}
                >
                  <T>Disconnect</T>
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage}
                onClick={() => setBitwardenOpen((open) => !open)}
              >
                <T>Connect</T>
              </Button>
            )}
          </div>
        </div>
        {bitwardenOpen && !snapshot.bitwarden.connected ? (
          <div className="mt-3 grid gap-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant={bwMode === "api" ? "secondary" : "ghost"}
                aria-pressed={bwMode === "api"}
                onClick={() => setBwMode("api")}
              >
                <T>API key</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={bwMode === "cli" ? "secondary" : "ghost"}
                aria-pressed={bwMode === "cli"}
                onClick={() => setBwMode("cli")}
              >
                <T>CLI session key</T>
              </Button>
            </div>
            <Input
              value={bwServerUrl}
              onChange={(event) => setBwServerUrl(event.target.value)}
              placeholder="https://vault.bitwarden.com"
            />
            {bwMode === "cli" ? (
              <Input
                type="password"
                value={bwSessionKey}
                onChange={(event) => setBwSessionKey(event.target.value)}
                placeholder={gt`Bitwarden CLI session key (BW_SESSION)`}
              />
            ) : (
              <>
                <Input
                  value={bwClientId}
                  onChange={(event) => setBwClientId(event.target.value)}
                  placeholder={gt`API Client ID (user.…)`}
                />
                <Input
                  type="password"
                  value={bwClientSecret}
                  onChange={(event) => setBwClientSecret(event.target.value)}
                  placeholder={gt`API Client Secret`}
                />
                <Input
                  type="password"
                  value={bwMasterPassword}
                  onChange={(event) => setBwMasterPassword(event.target.value)}
                  placeholder={gt`Master password`}
                />
              </>
            )}
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="ghost" onClick={() => setBitwardenOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                size="xs"
                disabled={saving || (bwMode === "cli" && !bwSessionKey.trim())}
                onClick={handleBitwardenConnect}
              >
                {bwMode === "cli" ? <T>Connect Bitwarden CLI</T> : <T>Connect Bitwarden</T>}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-medium">
                  <T>1Password</T>
                </p>
                {snapshot.onePassword ? (
                  <Badge
                    variant={
                      snapshot.onePassword.connected
                        ? "secondary"
                        : snapshot.onePassword.installingCli || snapshot.onePassword.cliAvailable
                          ? "outline"
                          : "destructive"
                    }
                  >
                    {snapshot.onePassword.connected ? (
                      <T>Connected</T>
                    ) : snapshot.onePassword.installingCli ? (
                      <T>Installing CLI…</T>
                    ) : snapshot.onePassword.cliAvailable ? (
                      <T>CLI ready</T>
                    ) : (
                      <T>CLI missing</T>
                    )}
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {snapshot.onePassword?.connected
                  ? gt`Connected (${{ account: snapshot.onePassword.accountLabel ?? "1Password" }})`
                  : snapshot.onePassword?.installingCli
                    ? gt`Installing 1Password CLI…`
                    : snapshot.onePassword?.connecting
                      ? gt`Connecting…`
                      : (snapshot.onePassword?.error ??
                        gt`Connect 1Password CLI with a service account token for website sign-ins.`)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!snapshot.onePassword?.connected &&
            !snapshot.onePassword?.cliAvailable &&
            snapshot.onePassword?.canInstallCli ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving || snapshot.onePassword.installingCli}
                onClick={handleOnePasswordInstallCli}
              >
                <DownloadIcon className="size-3" aria-hidden />
                {snapshot.onePassword.installingCli ? (
                  <T>Installing…</T>
                ) : (
                  <T>Install 1Password CLI</T>
                )}
              </Button>
            ) : null}
            {snapshot.onePassword?.connected ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage}
                onClick={handleDisconnectOnePassword}
              >
                <T>Disconnect</T>
              </Button>
            ) : snapshot.onePassword?.connecting ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving}
                onClick={handleOnePasswordDesktopCancel}
              >
                <T>Cancel connection</T>
              </Button>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage || saving}
                  onClick={handleOnePasswordDesktopConnect}
                >
                  <T>Connect desktop app</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage}
                  onClick={() => setOpOpen((open) => !open)}
                >
                  <T>Connect</T>
                </Button>
              </>
            )}
          </div>
        </div>
        {!snapshot.onePassword?.connected && snapshot.onePasswordInstallHint ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs text-muted-foreground">
                <T>1Password CLI (op) is not installed. Install automatically or run:</T>
              </p>
              <code className="block font-mono text-xs break-all text-foreground">
                {snapshot.onePasswordInstallHint}
              </code>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Copy install command`}
                onClick={() => {
                  if (!snapshot.onePasswordInstallHint) return;
                  void navigator.clipboard.writeText(snapshot.onePasswordInstallHint);
                  toastManager.add({ type: "success", title: gt`Copied install command` });
                }}
              >
                <CopyIcon className="size-3.5" aria-hidden />
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || snapshot.onePassword?.installingCli}
                onClick={() =>
                  void runAction({ environmentId, input: { _tag: "onePasswordInstallCheck" } })
                }
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Check CLI</T>
              </Button>
            </div>
          </div>
        ) : null}
        {opOpen && !snapshot.onePassword?.connected ? (
          <div className="mt-3 grid gap-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant={opMode === "desktop" ? "secondary" : "ghost"}
                aria-pressed={opMode === "desktop"}
                onClick={() => setOpMode("desktop")}
              >
                <T>Desktop app</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={opMode === "token" ? "secondary" : "ghost"}
                aria-pressed={opMode === "token"}
                onClick={() => setOpMode("token")}
              >
                <T>Service account token</T>
              </Button>
            </div>
            {opMode === "desktop" ? (
              <>
                <Input
                  value={opDesktopAccount}
                  onChange={(event) => setOpDesktopAccount(event.target.value)}
                  placeholder={gt`Account shorthand (optional)`}
                />
                <div className="flex justify-end gap-2">
                  {snapshot.onePassword?.connecting ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={saving}
                      onClick={handleOnePasswordDesktopCancel}
                    >
                      <T>Cancel connection</T>
                    </Button>
                  ) : null}
                  <Button size="xs" variant="ghost" onClick={() => setOpOpen(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="xs"
                    disabled={saving || Boolean(snapshot.onePassword?.connecting)}
                    onClick={handleOnePasswordDesktopConnect}
                  >
                    <T>Connect desktop app</T>
                  </Button>
                </div>
              </>
            ) : (
              <>
                <Input
                  type="password"
                  value={opToken}
                  onChange={(event) => setOpToken(event.target.value)}
                  placeholder={gt`1Password service account token (ops_…)`}
                />
                <div className="flex justify-end gap-2">
                  <Button size="xs" variant="ghost" onClick={() => setOpOpen(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="xs"
                    disabled={saving || !opToken.trim()}
                    onClick={() => {
                      setSaving(true);
                      void runAction({
                        environmentId,
                        input: { _tag: "onePasswordConnect", serviceAccountToken: opToken.trim() },
                      })
                        .then((res) => {
                          if (res._tag === "Success") {
                            setOpOpen(false);
                            setOpToken("");
                          }
                        })
                        .finally(() => setSaving(false));
                    }}
                  >
                    <T>Connect 1Password</T>
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>

      <div className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-medium">
                  <T>Proton Pass</T>
                </p>
                <Badge
                  variant={
                    snapshot.protonPass.connected
                      ? "secondary"
                      : snapshot.protonPass.installingCli ||
                          snapshot.protonPass.signingIn ||
                          snapshot.protonPass.cliAvailable
                        ? "outline"
                        : "destructive"
                  }
                >
                  {snapshot.protonPass.connected ? (
                    <T>Connected</T>
                  ) : snapshot.protonPass.installingCli ? (
                    <T>Installing CLI…</T>
                  ) : snapshot.protonPass.signingIn ? (
                    <T>Signing in…</T>
                  ) : snapshot.protonPass.cliAvailable ? (
                    <T>CLI ready</T>
                  ) : (
                    <T>CLI missing</T>
                  )}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {snapshot.protonPass.connected
                  ? gt`Connected (${{
                      account:
                        snapshot.protonPass.vaultName ??
                        snapshot.protonPass.account ??
                        "Proton Pass",
                    }})`
                  : snapshot.protonPass.installingCli
                    ? gt`Installing Proton Pass CLI…`
                    : (snapshot.protonPass.error ??
                      gt`Connect Proton Pass CLI (pass-cli) for website sign-ins and 2FA.`)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!snapshot.protonPass.cliAvailable && snapshot.protonPass.canInstallCli ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving || snapshot.protonPass.installingCli}
                onClick={handleProtonPassInstallCli}
              >
                <DownloadIcon className="size-3" aria-hidden />
                {snapshot.protonPass.installingCli ? (
                  <T>Installing…</T>
                ) : (
                  <T>Install Proton Pass CLI</T>
                )}
              </Button>
            ) : null}
            {snapshot.protonPass.signingIn ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving}
                onClick={() =>
                  void runAction({ environmentId, input: { _tag: "protonPassCancel" } })
                }
              >
                <T>Cancel</T>
              </Button>
            ) : !snapshot.protonPass.connected ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving || snapshot.protonPass.installingCli}
                onClick={() => setPpConnectOpen((open) => !open)}
              >
                <T>Connect</T>
              </Button>
            ) : null}
            {snapshot.protonPass.cliAvailable ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving}
                onClick={handleProtonPassSync}
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Sync</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage}
              onClick={() => {
                setPpVaultName(snapshot.protonPass.vaultName ?? "");
                setPpOpen((open) => !open);
              }}
            >
              <T>Configure</T>
            </Button>
            {snapshot.protonPass.connected || snapshot.protonPass.vaultName ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving}
                onClick={handleDisconnectProtonPass}
              >
                <T>Disconnect</T>
              </Button>
            ) : null}
          </div>
        </div>
        {snapshot.protonPass.signingIn && snapshot.protonPass.signInUrl ? (
          <div className="mt-3 rounded-md border bg-muted/40 px-2.5 py-2 text-xs">
            <a
              href={snapshot.protonPass.signInUrl}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline break-all"
            >
              <T>Open Proton Pass sign-in page</T>
            </a>
          </div>
        ) : null}
        {ppConnectOpen && !snapshot.protonPass.connected ? (
          <div className="mt-3 grid gap-2 border-t pt-3">
            <Input
              type="password"
              value={ppAccessKey}
              onChange={(event) => setPpAccessKey(event.target.value)}
              placeholder={gt`Proton Pass access key (pst_…)`}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving}
                onClick={() => handleProtonPassConnect()}
              >
                <T>Sign in with browser</T>
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setPpConnectOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                size="xs"
                disabled={!canManage || saving || !ppAccessKey.trim()}
                onClick={() => handleProtonPassConnect(ppAccessKey)}
              >
                <T>Connect with key</T>
              </Button>
            </div>
          </div>
        ) : null}
        {ppOpen ? (
          <div className="mt-3 grid gap-2 border-t pt-3">
            <Input
              value={ppVaultName}
              onChange={(event) => setPpVaultName(event.target.value)}
              placeholder={gt`Proton Pass vault name (optional)`}
            />
            <Input
              value={ppCliPath}
              onChange={(event) => setPpCliPath(event.target.value)}
              placeholder={gt`Custom pass-cli path (optional)`}
            />
            <div className="flex justify-end gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || saving}
                onClick={() =>
                  void runAction({ environmentId, input: { _tag: "protonPassStatus" } })
                }
              >
                <T>Check status</T>
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setPpOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button size="xs" disabled={!canManage || saving} onClick={handleProtonPassConfigure}>
                <T>Save</T>
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <VaultLinkedAccounts environmentId={environmentId} />

      {draft ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDraft(null);
          }}
        >
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{draft.id ? <T>Edit Vault item</T> : <T>Add Vault item</T>}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                {draft.id === null ? (
                  <div className="flex flex-wrap gap-1">
                    {(
                      [
                        ["apiKey", gt`API key`],
                        ["login", gt`Login`],
                        ["card", gt`Card`],
                        ["contact", gt`Contact`],
                      ] as const
                    ).map(([kind, title]) => (
                      <Button
                        key={kind}
                        size="xs"
                        variant={draft.kind === kind ? "secondary" : "outline"}
                        onClick={() => setDraft(emptyDraft(kind))}
                      >
                        {title}
                      </Button>
                    ))}
                  </div>
                ) : null}

                {draft.kind === "apiKey" ? (
                  <>
                    <Input
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      placeholder={gt`OPENAI_API_KEY`}
                    />
                    <VaultSecretInput
                      key={`apiKey:${draft.id ?? "new"}`}
                      value={draft.key}
                      onChange={(key) => setDraft({ ...draft, key })}
                      maxLength={OPENBOT_VAULT_API_KEY_LIMIT}
                      allowMultiline
                      saved={draft.id !== null}
                      onReveal={
                        draft.id !== null
                          ? async () => {
                              const res = await runAction({
                                environmentId,
                                input: { _tag: "reveal", id: draft.id!, field: "key" },
                              });
                              return res._tag === "Success" && res.value._tag === "secret"
                                ? res.value.value
                                : null;
                            }
                          : undefined
                      }
                      placeholder={
                        draft.id
                          ? gt`Leave blank to keep existing key`
                          : gt`API key or SSH private key`
                      }
                      showLabel={gt`Show key`}
                      hideLabel={gt`Hide key`}
                    />
                    <Textarea
                      maxLength={OPENBOT_VAULT_NOTES_LIMIT}
                      value={draft.notes}
                      onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                      placeholder={gt`Notes (optional)`}
                    />
                  </>
                ) : null}

                {draft.kind === "login" ? (
                  <>
                    <Input
                      value={draft.website}
                      onChange={(event) => setDraft({ ...draft, website: event.target.value })}
                      placeholder="https://example.com"
                    />
                    <Input
                      value={draft.username}
                      onChange={(event) => setDraft({ ...draft, username: event.target.value })}
                      placeholder={gt`Username or email`}
                    />
                    <VaultSecretInput
                      key={`login:${draft.id ?? "new"}`}
                      value={draft.password}
                      onChange={(password) => setDraft({ ...draft, password })}
                      maxLength={OPENBOT_VAULT_PASSWORD_LIMIT}
                      saved={draft.id !== null}
                      onReveal={
                        draft.id !== null
                          ? async () => {
                              const res = await runAction({
                                environmentId,
                                input: { _tag: "reveal", id: draft.id!, field: "password" },
                              });
                              return res._tag === "Success" && res.value._tag === "secret"
                                ? res.value.value
                                : null;
                            }
                          : undefined
                      }
                      placeholder={
                        draft.id ? gt`Leave blank to keep existing password` : gt`Password`
                      }
                      showLabel={gt`Show password`}
                      hideLabel={gt`Hide password`}
                    />
                    {draft.hasTwoStep ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                        <div className="flex items-center gap-1.5">
                          {draft.twoStepRemoved && draft.twoStepKey.trim().length === 0 ? (
                            <>
                              <ShieldAlertIcon
                                className="size-3.5 shrink-0 text-warning"
                                aria-hidden
                              />
                              <span className="text-muted-foreground">
                                <T>2FA key will be removed when saved.</T>
                              </span>
                            </>
                          ) : (
                            <>
                              <ShieldCheckIcon
                                className="size-3.5 shrink-0 text-primary"
                                aria-hidden
                              />
                              <span className="font-medium">
                                <T>Two-step verification enabled</T>
                              </span>
                            </>
                          )}
                        </div>
                        {draft.twoStepRemoved && draft.twoStepKey.trim().length === 0 ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setDraft({ ...draft, twoStepRemoved: false })}
                          >
                            <T>Keep 2FA</T>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              setDraft({ ...draft, twoStepKey: "", twoStepRemoved: true })
                            }
                          >
                            <T>Remove 2FA</T>
                          </Button>
                        )}
                      </div>
                    ) : null}
                    <Input
                      value={draft.twoStepKey}
                      onChange={(event) => {
                        const nextKey = event.target.value;
                        setDraft({
                          ...draft,
                          twoStepKey: nextKey,
                          twoStepRemoved: nextKey.trim().length > 0 ? false : draft.twoStepRemoved,
                        });
                      }}
                      placeholder={
                        draft.hasTwoStep
                          ? gt`Replace 2FA authenticator key or otpauth:// URL (optional)`
                          : gt`2FA authenticator key or otpauth:// URL (optional)`
                      }
                    />
                    {(() => {
                      const otpUri = buildOtpAuthQrUri(
                        draft.twoStepKey,
                        draft.website,
                        draft.username,
                      );
                      if (!otpUri) return null;
                      return (
                        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/20 p-2.5 text-xs">
                          <div className="shrink-0 rounded bg-white p-1.5">
                            <QRCodeSvg
                              value={otpUri}
                              size={96}
                              title={gt`2FA authenticator setup QR code`}
                            />
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="font-medium text-foreground">
                              <T>2FA QR code ready</T>
                            </p>
                            <p className="text-muted-foreground">
                              <T>
                                Scan this QR code with an authenticator app to back up your two-step
                                verification key before saving.
                              </T>
                            </p>
                          </div>
                        </div>
                      );
                    })()}
                    <Textarea
                      maxLength={OPENBOT_VAULT_NOTES_LIMIT}
                      value={draft.notes}
                      onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                      placeholder={gt`Notes (optional)`}
                    />
                  </>
                ) : null}

                {draft.kind === "card" ? (
                  <>
                    <Input
                      value={draft.label}
                      onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                      placeholder={gt`Card label (e.g. Work Visa)`}
                    />
                    <Input
                      value={draft.nameOnCard}
                      onChange={(event) => setDraft({ ...draft, nameOnCard: event.target.value })}
                      placeholder={gt`Name on card`}
                    />
                    <VaultSecretInput
                      key={`card-number:${draft.id ?? "new"}`}
                      value={draft.number}
                      onChange={(number) => setDraft({ ...draft, number })}
                      maxLength={32}
                      saved={draft.id !== null}
                      onReveal={
                        draft.id !== null
                          ? async () => {
                              const res = await runAction({
                                environmentId,
                                input: { _tag: "reveal", id: draft.id!, field: "number" },
                              });
                              return res._tag === "Success" && res.value._tag === "secret"
                                ? res.value.value
                                : null;
                            }
                          : undefined
                      }
                      placeholder={
                        draft.id ? gt`Leave blank to keep existing number` : gt`Card number`
                      }
                      showLabel={gt`Show card number`}
                      hideLabel={gt`Hide card number`}
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        value={draft.expMonth}
                        onChange={(event) => setDraft({ ...draft, expMonth: event.target.value })}
                        placeholder="MM"
                      />
                      <Input
                        value={draft.expYear}
                        onChange={(event) => setDraft({ ...draft, expYear: event.target.value })}
                        placeholder="YYYY"
                      />
                    </div>
                    <VaultSecretInput
                      key={`card-cvv:${draft.id ?? "new"}`}
                      value={draft.securityCode}
                      onChange={(securityCode) => setDraft({ ...draft, securityCode })}
                      maxLength={8}
                      saved={draft.id !== null}
                      onReveal={
                        draft.id !== null
                          ? async () => {
                              const res = await runAction({
                                environmentId,
                                input: { _tag: "reveal", id: draft.id!, field: "securityCode" },
                              });
                              return res._tag === "Success" && res.value._tag === "secret"
                                ? res.value.value
                                : null;
                            }
                          : undefined
                      }
                      placeholder={
                        draft.id ? gt`Leave blank to keep existing CVV` : gt`Security code (CVV)`
                      }
                      showLabel={gt`Show security code`}
                      hideLabel={gt`Hide security code`}
                    />
                    {contacts.length > 0
                      ? (() => {
                          const selectedContact = contacts.find(
                            (contact) => contact.id === draft.billingContactId,
                          );
                          return (
                            <Select
                              value={draft.billingContactId || EMPTY_SELECT_VALUE}
                              onValueChange={(value) =>
                                setDraft({
                                  ...draft,
                                  billingContactId:
                                    !value || value === EMPTY_SELECT_VALUE ? "" : value,
                                })
                              }
                            >
                              <SelectTrigger size="sm" aria-label={gt`Billing contact`}>
                                <SelectValue>
                                  {selectedContact
                                    ? itemTitle(selectedContact)
                                    : gt`No billing contact`}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup align="start">
                                <SelectItem value={EMPTY_SELECT_VALUE}>
                                  {gt`No billing contact`}
                                </SelectItem>
                                {contacts.map((contact) => (
                                  <SelectItem key={contact.id} value={contact.id}>
                                    {itemTitle(contact)}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                          );
                        })()
                      : null}
                    {draft.fillSites.length > 0 ? (
                      <div className="space-y-2 rounded-lg border p-2.5">
                        <div className="space-y-0.5">
                          <p className="text-xs font-medium">
                            <T>Sites approved for card fill</T>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            <T>
                              Agents can autofill this card on these domains without asking. Remove
                              a site to require approval again.
                            </T>
                          </p>
                        </div>
                        <ul className="divide-y rounded-md border">
                          {draft.fillSites.map((site) => (
                            <li
                              key={site}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                            >
                              <span className="min-w-0 flex-1 truncate font-mono">{site}</span>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Revoke autofill for ${{ site }}`}
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    fillSites: draft.fillSites.filter((kept) => kept !== site),
                                  })
                                }
                              >
                                <XIcon className="size-3.5" aria-hidden />
                              </Button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </>
                ) : null}

                {draft.kind === "contact" ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={draft.label}
                      onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                      placeholder={gt`Label (e.g. Home)`}
                    />
                    <Input
                      value={draft.fullName}
                      onChange={(event) => setDraft({ ...draft, fullName: event.target.value })}
                      placeholder={gt`Full name`}
                    />
                    <Input
                      value={draft.email}
                      onChange={(event) => setDraft({ ...draft, email: event.target.value })}
                      placeholder={gt`Email`}
                    />
                    <Input
                      value={draft.phone}
                      onChange={(event) => setDraft({ ...draft, phone: event.target.value })}
                      placeholder={gt`Phone`}
                    />
                    <Input
                      value={draft.address}
                      onChange={(event) => setDraft({ ...draft, address: event.target.value })}
                      placeholder={gt`Address line 1`}
                    />
                    <Input
                      value={draft.address2}
                      onChange={(event) => setDraft({ ...draft, address2: event.target.value })}
                      placeholder={gt`Address line 2`}
                    />
                    <Input
                      value={draft.city}
                      onChange={(event) => setDraft({ ...draft, city: event.target.value })}
                      placeholder={gt`City`}
                    />
                    <Input
                      value={draft.region}
                      onChange={(event) => setDraft({ ...draft, region: event.target.value })}
                      placeholder={gt`State / Region`}
                    />
                    <Input
                      value={draft.postalCode}
                      onChange={(event) => setDraft({ ...draft, postalCode: event.target.value })}
                      placeholder={gt`Postal code`}
                    />
                    <Select
                      value={draft.country.trim().toUpperCase() || EMPTY_SELECT_VALUE}
                      onValueChange={(value) =>
                        setDraft({
                          ...draft,
                          country: !value || value === EMPTY_SELECT_VALUE ? "" : value,
                        })
                      }
                    >
                      <SelectTrigger size="sm" aria-label={gt`Country`}>
                        <SelectValue>
                          {draft.country.trim()
                            ? `${countryDisplayName(draft.country)} (${draft.country.trim().toUpperCase()})`
                            : gt`Select country`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start">
                        <SelectItem value={EMPTY_SELECT_VALUE}>{gt`Select country`}</SelectItem>
                        {COUNTRY_OPTIONS.map((entry) => (
                          <SelectItem key={entry.code} value={entry.code}>
                            {entry.name} ({entry.code})
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}

                <div className="space-y-2 rounded-lg border p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium">
                      <T>Agent access scope</T>
                    </p>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant={draft.agents === null ? "secondary" : "outline"}
                        onClick={() => setDraft({ ...draft, agents: null })}
                      >
                        {draft.agents === null ? (
                          <CheckIcon className="size-3" aria-hidden />
                        ) : null}
                        <T>All agents</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant={draft.agents !== null ? "secondary" : "outline"}
                        onClick={() => {
                          if (draft.agents === null) {
                            const firstId = agentOptions[0]?.id;
                            setDraft({ ...draft, agents: firstId ? [firstId] : [] });
                          }
                        }}
                      >
                        {draft.agents !== null ? (
                          <CheckIcon className="size-3" aria-hidden />
                        ) : null}
                        <T>Selected agents</T>
                      </Button>
                    </div>
                  </div>
                  {draft.agents !== null ? (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap gap-1.5">
                        {agentOptions.map((agent) => {
                          const selected = draft.agents?.includes(agent.id) ?? false;
                          return (
                            <Button
                              key={agent.id}
                              type="button"
                              size="xs"
                              variant={selected ? "secondary" : "outline"}
                              onClick={() => {
                                const current = draft.agents ?? [];
                                const next = selected
                                  ? current.filter((id) => id !== agent.id)
                                  : [...current, agent.id];
                                setDraft({ ...draft, agents: next });
                              }}
                            >
                              {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                              {agent.name}
                            </Button>
                          );
                        })}
                      </div>
                      {draft.agents.length === 0 ? (
                        <p className="text-xs text-destructive">
                          <T>Select at least one agent or switch to All agents.</T>
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      <T>Available to Code and all bots.</T>
                    </p>
                  )}
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setDraft(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={saving || (draft.agents !== null && draft.agents.length === 0)}
                onClick={handleSave}
              >
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
      {codesOpen ? (
        <TwoStepCodesDialog
          environmentId={environmentId}
          logins={twoStepLogins}
          onClose={() => setCodesOpen(false)}
        />
      ) : null}
    </div>
  );
}
