import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotExtensionsAction,
  OpenBotNearWalletSnapshot,
} from "@t3tools/contracts/openbotExtensions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  PencilIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UnplugIcon,
  WalletIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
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
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

interface NearBalanceEntry {
  readonly assetId: string;
  readonly symbol: string;
  readonly amount: string;
  readonly usd: string | null;
}

interface NearDepositAssetEntry {
  readonly assetId: string;
  readonly symbol: string;
  readonly blockchain: string;
}

interface NearAutoPayRule {
  readonly domain: string;
  readonly recipients: readonly string[];
  readonly dailyUsd: 5 | 10 | 25 | 50 | 100;
  readonly spentTodayUsd: number;
}

interface NearDepositInfo {
  readonly address: string;
  readonly memo: string | null;
  readonly minAmount: string | null;
  readonly expiresAt: string | null;
}

const RULE_DAILY_LIMITS = [5, 10, 25, 50, 100] as const;
const BUDGET_PRESETS = ["10", "25", "100"] as const;
const RENEW_BEFORE_MS = 7 * 24 * 60 * 60_000;
const DEFAULT_DEPOSIT_COIN = "USDC";

const CHAIN_NAMES: Readonly<Record<string, string>> = {
  abs: "Abstract",
  aleo: "Aleo",
  aptos: "Aptos",
  arb: "Arbitrum",
  avax: "Avalanche",
  base: "Base",
  bch: "Bitcoin Cash",
  bera: "Berachain",
  bsc: "BNB Chain",
  btc: "Bitcoin",
  cardano: "Cardano",
  dash: "Dash",
  doge: "Dogecoin",
  eth: "Ethereum",
  gnosis: "Gnosis",
  ltc: "Litecoin",
  near: "NEAR",
  op: "Optimism",
  pol: "Polygon",
  scroll: "Scroll",
  sol: "Solana",
  starknet: "Starknet",
  stellar: "Stellar",
  sui: "Sui",
  ton: "TON",
  tron: "Tron",
  xrp: "XRP Ledger",
  zec: "Zcash",
};

const POPULAR_COINS = ["USDC", "USDT", "ETH", "BTC", "SOL", "NEAR", "WNEAR", "ZEC"];

function chainLabel(blockchain: string): string {
  return CHAIN_NAMES[blockchain.toLowerCase()] ?? blockchain.toUpperCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBalances(raw: readonly unknown[] | undefined): readonly NearBalanceEntry[] {
  if (!raw) return [];
  const entries: NearBalanceEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const assetId = typeof item.assetId === "string" ? item.assetId : "";
    const symbol = typeof item.symbol === "string" ? item.symbol : "";
    const amount = typeof item.amount === "string" ? item.amount : String(item.amount ?? "0");
    const usd = typeof item.usd === "string" ? item.usd : null;
    if (assetId && symbol) {
      entries.push({ assetId, symbol, amount, usd });
    }
  }
  return entries;
}

function parseDepositAssets(raw: readonly unknown[] | undefined): readonly NearDepositAssetEntry[] {
  if (!raw) return [];
  const entries: NearDepositAssetEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const assetId = typeof item.assetId === "string" ? item.assetId : "";
    const symbol = typeof item.symbol === "string" ? item.symbol : "";
    const blockchain = typeof item.blockchain === "string" ? item.blockchain : "near";
    if (assetId && symbol) {
      entries.push({ assetId, symbol, blockchain });
    }
  }
  return entries;
}

function coerceRuleLimit(value: unknown): 5 | 10 | 25 | 50 | 100 {
  const num = Number(value);
  if (num === 5 || num === 10 || num === 25 || num === 50 || num === 100) return num;
  return 25;
}

function parseRules(raw: readonly unknown[] | undefined): readonly NearAutoPayRule[] {
  if (!raw) return [];
  const entries: NearAutoPayRule[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.domain !== "string" || !item.domain.trim()) continue;
    const recipients = Array.isArray(item.recipients)
      ? item.recipients.filter((r): r is string => typeof r === "string")
      : [];
    entries.push({
      domain: item.domain,
      recipients,
      dailyUsd: coerceRuleLimit(item.dailyUsd),
      spentTodayUsd: typeof item.spentTodayUsd === "number" ? item.spentTodayUsd : 0,
    });
  }
  return entries;
}

function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  return `$${value.toFixed(2)}`;
}

function usdNumber(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function groupDepositCoins(assets: readonly NearDepositAssetEntry[]): ReadonlyArray<{
  readonly symbol: string;
  readonly networks: readonly NearDepositAssetEntry[];
}> {
  const map = new Map<string, NearDepositAssetEntry[]>();
  for (const asset of assets) {
    const existing = map.get(asset.symbol) ?? [];
    existing.push(asset);
    map.set(asset.symbol, existing);
  }
  return [...map.entries()]
    .map(([symbol, networks]) => ({ symbol, networks }))
    .toSorted((left, right) => {
      const leftRank = POPULAR_COINS.indexOf(left.symbol.toUpperCase());
      const rightRank = POPULAR_COINS.indexOf(right.symbol.toUpperCase());
      const l = leftRank === -1 ? POPULAR_COINS.length : leftRank;
      const r = rightRank === -1 ? POPULAR_COINS.length : rightRank;
      return l !== r ? l - r : left.symbol.localeCompare(right.symbol);
    });
}

function NearAddFundsDialog({
  assets,
  onFetchDeposit,
  onClose,
}: {
  readonly assets: readonly NearDepositAssetEntry[];
  readonly onFetchDeposit: (assetId: string) => Promise<NearDepositInfo | null>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied to clipboard` }),
  });
  const coins = groupDepositCoins(assets);
  const fallbackCoin =
    coins.find((coin) => coin.symbol.toUpperCase() === DEFAULT_DEPOSIT_COIN) ?? coins[0] ?? null;

  const [selectedAssetId, setSelectedAssetId] = useState<string>(
    fallbackCoin?.networks[0]?.assetId ?? "",
  );
  const [depositResult, setDepositResult] = useState<{
    readonly key: string;
    readonly deposit: NearDepositInfo | null;
    readonly error: string | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const selectedCoin =
    coins.find((coin) => coin.networks.some((network) => network.assetId === selectedAssetId)) ??
    fallbackCoin;
  const selectedAsset =
    selectedCoin?.networks.find((network) => network.assetId === selectedAssetId) ??
    selectedCoin?.networks[0] ??
    null;
  const activeAssetId = selectedAsset?.assetId ?? "";
  const fetchKey = activeAssetId ? `${activeAssetId}:${attempt}` : "";

  const loadDeposit = useEffectEvent((assetId: string, key: string) =>
    onFetchDeposit(assetId).then((result) => ({ key, result })),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch deposit address & QR payload from server whenever the selected coin/network changes.
  useEffect(() => {
    if (!activeAssetId || !fetchKey) return;
    let live = true;
    void loadDeposit(activeAssetId, fetchKey).then(({ key, result }) => {
      if (!live) return;
      if (result) {
        setDepositResult({ key, deposit: result, error: null });
      } else {
        setDepositResult({ key, deposit: null, error: gt`Could not load deposit address.` });
      }
    });
    return () => {
      live = false;
    };
  }, [activeAssetId, fetchKey, gt]);

  const loading = fetchKey.length > 0 && depositResult?.key !== fetchKey;
  const deposit = depositResult?.key === fetchKey ? depositResult.deposit : null;
  const error = depositResult?.key === fetchKey ? depositResult.error : null;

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
            <T>Add funds to NEAR Wallet</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose a coin and network to get a deposit address and QR code.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {coins.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              <T>No deposit assets available yet. Refresh wallet to load supported assets.</T>
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="text-2xs font-medium text-muted-foreground">
                    <T>Coin</T>
                  </span>
                  <Select
                    value={selectedCoin?.symbol ?? ""}
                    onValueChange={(symbol) => {
                      const nextCoin = coins.find((coin) => coin.symbol === symbol);
                      if (nextCoin?.networks[0]) {
                        setSelectedAssetId(nextCoin.networks[0].assetId);
                      }
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Deposit coin`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {coins.map((coin) => (
                        <SelectItem key={coin.symbol} value={coin.symbol}>
                          {coin.symbol}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="space-y-1">
                  <span className="text-2xs font-medium text-muted-foreground">
                    <T>Network</T>
                  </span>
                  <Select
                    value={activeAssetId}
                    disabled={(selectedCoin?.networks.length ?? 0) < 2}
                    onValueChange={(nextAssetId) => {
                      if (typeof nextAssetId === "string") setSelectedAssetId(nextAssetId);
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Deposit network`}>
                      <SelectValue>
                        {selectedAsset ? chainLabel(selectedAsset.blockchain) : ""}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {(selectedCoin?.networks ?? []).map((network) => (
                        <SelectItem key={network.assetId} value={network.assetId}>
                          {chainLabel(network.blockchain)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
                  <Spinner className="size-4" />
                  <T>Loading deposit address…</T>
                </div>
              ) : error ? (
                <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">
                  <p>{error}</p>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setAttempt((count) => count + 1)}
                  >
                    <T>Try again</T>
                  </Button>
                </div>
              ) : deposit && selectedAsset ? (
                <div className="space-y-3">
                  <div className="flex flex-col items-center gap-3 rounded-lg border bg-muted/20 p-3 sm:flex-row sm:items-start">
                    <div className="shrink-0 rounded-md bg-white p-2">
                      <QRCodeSvg
                        value={deposit.address}
                        size={140}
                        title={gt`Deposit QR code for ${{ symbol: selectedAsset.symbol }}`}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="space-y-1">
                        <div className="text-2xs text-muted-foreground">
                          <T>
                            <Var>{selectedAsset.symbol}</Var> address on{" "}
                            <Var>{chainLabel(selectedAsset.blockchain)}</Var>
                          </T>
                        </div>
                        <div className="flex items-start gap-1.5">
                          <code className="min-w-0 flex-1 rounded bg-background px-2 py-1 font-mono text-2xs break-all text-foreground">
                            {deposit.address}
                          </code>
                          <Button
                            size="icon-xs"
                            variant="outline"
                            aria-label={gt`Copy deposit address`}
                            onClick={() => copyToClipboard(deposit.address, undefined)}
                          >
                            <CopyIcon className="size-3" aria-hidden />
                          </Button>
                        </div>
                      </div>

                      {deposit.memo ? (
                        <div className="space-y-1">
                          <div className="text-2xs text-muted-foreground">
                            <T>Memo (required)</T>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <code className="min-w-0 flex-1 rounded bg-background px-2 py-1 font-mono text-2xs break-all text-foreground">
                              {deposit.memo}
                            </code>
                            <Button
                              size="icon-xs"
                              variant="outline"
                              aria-label={gt`Copy deposit memo`}
                              onClick={() => copyToClipboard(deposit.memo!, undefined)}
                            >
                              <CopyIcon className="size-3" aria-hidden />
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Only send <Var>{selectedAsset.symbol}</Var> on{" "}
                      <Var>{chainLabel(selectedAsset.blockchain)}</Var> to this address.
                    </T>
                    {deposit.minAmount ? (
                      <>
                        {" "}
                        <T>
                          Minimum: <Var>{deposit.minAmount}</Var> <Var>{selectedAsset.symbol}</Var>.
                        </T>
                      </>
                    ) : null}
                  </p>
                </div>
              ) : null}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" onClick={onClose}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function VaultNearWallet({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [createBudget, setCreateBudget] = useState("25");
  const [expanded, setExpanded] = useState(false);
  const [fundsOpen, setFundsOpen] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState("25");
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [draftAllAgents, setDraftAllAgents] = useState(true);
  const [draftAgentIds, setDraftAgentIds] = useState<readonly string[]>([]);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [ruleDomain, setRuleDomain] = useState("");
  const [ruleRecipients, setRuleRecipients] = useState("");
  const [ruleLimit, setRuleLimit] = useState<5 | 10 | 25 | 50 | 100>(25);
  const [editingRuleDomain, setEditingRuleDomain] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const wallet: OpenBotNearWalletSnapshot | null = AsyncResult.isSuccess(extensionsResult)
    ? extensionsResult.value.nearWallet
    : null;
  const bots: readonly OpenBotBot[] = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const cooldownIso = wallet?.policyChangeAvailableAt ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-enable the budget change button automatically when the policy cooldown timestamp expires.
  useEffect(() => {
    if (!cooldownIso) return;
    const wait = Date.parse(cooldownIso) - Date.now();
    if (!Number.isFinite(wait) || wait <= 0) return;
    const timer = window.setTimeout(() => setNowMs(Date.now()), wait + 250);
    return () => window.clearTimeout(timer);
  }, [cooldownIso]);

  const invoke = async (input: OpenBotExtensionsAction, successTitle?: string) => {
    if (!canManage || busy) return false;
    setBusy(true);
    const outcome = await runAction({ environmentId, input });
    setBusy(false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update NEAR Wallet`,
        description: formatEnvironmentQueryError(outcome.cause, messages) ?? undefined,
      });
      return false;
    }
    if (successTitle) {
      toastManager.add({ type: "success", title: successTitle });
    }
    return true;
  };

  const fetchDeposit = async (assetId: string): Promise<NearDepositInfo | null> => {
    const outcome = await runAction({
      environmentId,
      input: { _tag: "nearWalletDeposit", assetId },
    });
    if (outcome._tag === "Success" && outcome.value._tag === "nearDeposit") {
      return {
        address: outcome.value.address,
        memo: outcome.value.memo,
        minAmount: outcome.value.minAmount,
        expiresAt: outcome.value.expiresAt,
      };
    }
    return null;
  };

  const handleDisconnect = async () => {
    if (!canManage || busy) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect NEAR Wallet${{ account: wallet?.accountId ? ` (${wallet.accountId})` : "" }}? Agents will no longer be able to pay with this wallet.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    const ok = await invoke({ _tag: "disconnectNearWallet" }, gt`NEAR wallet disconnected`);
    if (ok) setExpanded(false);
  };

  const balances = parseBalances(wallet?.balances);
  const depositAssets = parseDepositAssets(wallet?.depositAssets);
  const rules = parseRules(wallet?.rules);
  const totalUsd = balances.reduce((sum, entry) => sum + usdNumber(entry.usd), 0);
  const dailyBudgetNum = usdNumber(wallet?.dailyBudgetUsd);
  const spentTodayNum = usdNumber(wallet?.spentTodayUsd);
  const spendPct =
    dailyBudgetNum > 0 ? Math.min(100, Math.round((spentTodayNum / dailyBudgetNum) * 100)) : 0;

  const isSigning = Boolean(wallet?.signing);
  const isFrozen = wallet?.frozen === true || wallet?.intentsState === "frozen";
  const paymentsOn = !isFrozen;
  const locked = busy || isSigning;
  const cooldownActive =
    cooldownIso !== null &&
    Number.isFinite(Date.parse(cooldownIso)) &&
    Date.parse(cooldownIso) > nowMs;
  const grantExpiresAt = wallet?.grantExpiresAt ?? null;
  const grantExpired =
    wallet?.connected && grantExpiresAt !== null && Date.parse(grantExpiresAt) <= nowMs;
  const grantRenewDue =
    wallet?.connected &&
    (grantExpiresAt === null || Date.parse(grantExpiresAt) - nowMs < RENEW_BEFORE_MS);

  const openBudgetDialog = () => {
    setBudgetDraft(wallet?.dailyBudgetUsd ?? "25");
    setBudgetOpen(true);
  };

  const openAgentsDialog = () => {
    setDraftAllAgents(wallet?.allAgents !== false);
    setDraftAgentIds(wallet?.agentIds ?? []);
    setAgentsOpen(true);
  };

  const openAddRuleDialog = () => {
    setEditingRuleDomain(null);
    setRuleDomain("");
    setRuleRecipients("");
    setRuleLimit(25);
    setRuleOpen(true);
  };

  const openEditRuleDialog = (rule: NearAutoPayRule) => {
    setEditingRuleDomain(rule.domain);
    setRuleDomain(rule.domain);
    setRuleRecipients(rule.recipients.join(", "));
    setRuleLimit(rule.dailyUsd);
    setRuleOpen(true);
  };

  const handleSaveRule = async () => {
    const domain = ruleDomain.trim();
    if (!domain) return;
    const recipients = ruleRecipients
      .split(/[\s,]+/u)
      .map((entry) => entry.trim())
      .filter(Boolean);
    const ok = await invoke(
      {
        _tag: "nearWalletSaveRule",
        domain,
        recipients,
        dailyUsd: ruleLimit,
      },
      gt`Auto-pay rule saved`,
    );
    if (ok) setRuleOpen(false);
  };

  const handleRemoveRule = async (domain: string) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Remove auto-pay rule for "${{ domain }}"?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    await invoke({ _tag: "nearWalletRemoveRule", domain }, gt`Auto-pay rule removed`);
  };

  const allowedAgentsSummary =
    wallet?.allAgents !== false
      ? gt`All agents (including new ones)`
      : (wallet?.agentIds?.length ?? 0) === 0
        ? gt`No agents allowed`
        : gt`${{ count: wallet?.agentIds?.length ?? 0 }} selected agents`;

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <WalletIcon className="size-4 text-muted-foreground" aria-hidden />
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-sm font-medium">
                <T>NEAR Wallet</T>
              </p>
              {wallet ? (
                <Badge
                  size="sm"
                  variant={!wallet.connected ? "outline" : isFrozen ? "warning" : "success"}
                >
                  {!wallet.connected ? (
                    <T>Not linked</T>
                  ) : isFrozen ? (
                    <T>Paused</T>
                  ) : (
                    <T>Connected</T>
                  )}
                </Badge>
              ) : null}
              {wallet?.ownerBackupState ? (
                <Badge
                  size="sm"
                  variant={wallet.ownerBackupState === "synced" ? "success" : "warning"}
                >
                  {wallet.ownerBackupState === "synced" ? (
                    <T>Backup synced</T>
                  ) : (
                    <T>Backup needed</T>
                  )}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {wallet?.connected ? (
                <>
                  <T>
                    <Var>{wallet.accountId ?? "-"}</Var> ·{" "}
                    <Var>
                      {balances.length > 0
                        ? formatUsd(totalUsd)
                        : wallet.balanceNear
                          ? `${wallet.balanceNear} NEAR`
                          : "$0.00"}
                    </Var>
                  </T>
                  {wallet.dailyBudgetUsd ? (
                    <>
                      {" · "}
                      <T>
                        <Var>{formatUsd(spentTodayNum)}</Var> /{" "}
                        <Var>{formatUsd(dailyBudgetNum)}</Var> today
                      </T>
                    </>
                  ) : null}
                </>
              ) : (
                <T>Link a managed NEAR wallet for passkey-backed payments and bot checkout.</T>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {wallet?.connected ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || locked}
                onClick={() => setFundsOpen(true)}
              >
                <QrCodeIcon className="size-3" aria-hidden />
                <T>Add funds</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || locked}
                onClick={() =>
                  void invoke({ _tag: "nearWalletRefresh" }, gt`NEAR wallet refreshed`)
                }
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Refresh</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => setExpanded((open) => !open)}
              >
                {expanded ? <T>Hide details</T> : <T>Manage</T>}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManage || locked}
              onClick={() => setShowCreate((open) => !open)}
            >
              <WalletIcon className="size-3" aria-hidden />
              <T>Link NEAR wallet</T>
            </Button>
          )}
        </div>
      </div>

      {isSigning ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-info/40 bg-info/10 px-3 py-2 text-xs"
        >
          <div className="flex items-center gap-2">
            <Spinner className="size-3.5" />
            <span>
              <T>
                Waiting for passkey signature in browser (<Var>{wallet?.signing?.action ?? ""}</Var>
                )…
              </T>
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {wallet?.signingPageUrl ? (
              <a
                href={wallet.signingPageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
              >
                <ExternalLinkIcon className="size-3" aria-hidden />
                <T>Open signing page</T>
              </a>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || busy}
                onClick={() => void invoke({ _tag: "nearWalletOpenSigning" })}
              >
                <ExternalLinkIcon className="size-3" aria-hidden />
                <T>Open again</T>
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={!canManage || busy}
              onClick={() =>
                void invoke({ _tag: "nearWalletCancelSigning" }, gt`Signing cancelled`)
              }
            >
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {wallet?.error && !isSigning ? (
        <p role="alert" className="text-xs text-destructive">
          {wallet.error}
        </p>
      ) : null}

      {showCreate && !wallet?.connected ? (
        <div className="space-y-2 border-t pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">
              <T>Daily budget (USD):</T>
            </span>
            {BUDGET_PRESETS.map((preset) => (
              <Button
                key={preset}
                type="button"
                size="xs"
                variant={createBudget === preset ? "secondary" : "outline"}
                onClick={() => setCreateBudget(preset)}
              >
                ${preset}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <Input
                size="compact"
                inputMode="decimal"
                placeholder={gt`Daily spending limit (USD)`}
                aria-label={gt`Daily spending limit (USD)`}
                value={createBudget}
                onChange={(event) => setCreateBudget(event.target.value)}
              />
            </div>
            <Button
              type="button"
              size="xs"
              disabled={!canManage || locked || !createBudget.trim()}
              onClick={() => {
                void invoke(
                  { _tag: "nearWalletCreate", dailyBudgetUsd: createBudget.trim() },
                  gt`NEAR wallet setup started`,
                ).then((ok) => {
                  if (ok) setShowCreate(false);
                });
              }}
            >
              <T>Create &amp; Link</T>
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {wallet?.connected && expanded ? (
        <div className="space-y-3 border-t pt-3 text-xs">
          {/* Freeze / Unfreeze payments */}
          <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2">
            <div>
              <div className="font-medium text-foreground">
                <T>Payments</T>
              </div>
              <p className="text-2xs text-muted-foreground">
                {paymentsOn ? (
                  <T>Agents can spend up to the daily budget and domain rules.</T>
                ) : (
                  <T>All agent payments are paused until unfrozen.</T>
                )}
              </p>
            </div>
            <Switch
              checked={paymentsOn}
              disabled={!canManage || locked}
              aria-label={gt`Toggle NEAR Wallet payments`}
              onCheckedChange={(checked) =>
                void invoke(
                  { _tag: checked ? "nearWalletUnfreeze" : "nearWalletFreeze" },
                  checked ? gt`NEAR payments resumed` : gt`NEAR payments paused`,
                )
              }
            />
          </div>

          {/* Multi-asset balances */}
          <div className="space-y-1.5 rounded-md border p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                <T>Balances</T>
              </span>
              <span className="font-mono font-semibold text-foreground">{formatUsd(totalUsd)}</span>
            </div>
            {balances.length === 0 ? (
              <p className="text-2xs text-muted-foreground">
                <T>
                  Wallet balance: <Var>{wallet.balanceNear ?? "0"}</Var> NEAR
                </T>
              </p>
            ) : (
              <div className="divide-y">
                {balances.map((entry) => {
                  const asset = depositAssets.find((a) => a.assetId === entry.assetId);
                  const network = asset ? chainLabel(asset.blockchain) : "";
                  return (
                    <div
                      key={entry.assetId}
                      className="flex items-center justify-between gap-2 py-1"
                    >
                      <span className="font-medium text-foreground">
                        {entry.symbol}{" "}
                        {network && network !== entry.symbol ? (
                          <span className="font-normal text-muted-foreground">({network})</span>
                        ) : null}
                      </span>
                      <span className="font-mono text-foreground">
                        {entry.amount}
                        {entry.usd ? (
                          <span className="ml-1.5 text-muted-foreground">
                            ({formatUsd(usdNumber(entry.usd))})
                          </span>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Daily spending budget + cooldown */}
          <div className="space-y-1.5 rounded-md border p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-medium text-foreground">
                  <T>
                    Daily budget: <Var>{formatUsd(dailyBudgetNum)}</Var> / day
                  </T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>
                    Spent today: <Var>{formatUsd(spentTodayNum)}</Var>
                  </T>
                  {cooldownActive && cooldownIso ? (
                    <>
                      {" · "}
                      <T>
                        Changes available at{" "}
                        <Var>{formatDateTimeTimestamp(cooldownIso, timestampFormat)}</Var>
                      </T>
                    </>
                  ) : null}
                </p>
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || locked || cooldownActive}
                onClick={openBudgetDialog}
              >
                <PencilIcon className="size-3" aria-hidden />
                <T>Change</T>
              </Button>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: `${spendPct}%` }}
              />
            </div>
          </div>

          {/* Auto-pay domain rules */}
          <div className="space-y-2 rounded-md border p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                <T>Auto-pay domain rules</T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || locked}
                onClick={openAddRuleDialog}
              >
                <PlusIcon className="size-3" aria-hidden />
                <T>Add rule</T>
              </Button>
            </div>
            {rules.length === 0 ? (
              <p className="text-2xs text-muted-foreground">
                <T>No auto-pay domain rules configured yet.</T>
              </p>
            ) : (
              <div className="divide-y">
                {rules.map((rule) => {
                  const pct = Math.min(100, Math.round((rule.spentTodayUsd / rule.dailyUsd) * 100));
                  return (
                    <div key={rule.domain} className="space-y-1 py-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium text-foreground">{rule.domain}</span>
                          <span className="ml-2 text-2xs text-muted-foreground">
                            <T>
                              <Var>{formatUsd(rule.spentTodayUsd)}</Var> /{" "}
                              <Var>{formatUsd(rule.dailyUsd)}</Var> today
                            </T>
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={!canManage || locked}
                            aria-label={gt`Edit rule for ${{ domain: rule.domain }}`}
                            onClick={() => openEditRuleDialog(rule)}
                          >
                            <PencilIcon className="size-3" aria-hidden />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={!canManage || locked}
                            aria-label={gt`Remove rule for ${{ domain: rule.domain }}`}
                            onClick={() => void handleRemoveRule(rule.domain)}
                          >
                            <Trash2Icon className="size-3" aria-hidden />
                          </Button>
                        </div>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Per-agent grants & expiry */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <BotIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>{allowedAgentsSummary}</span>
                {grantExpired ? (
                  <Badge size="sm" variant="warning">
                    <T>Grant expired</T>
                  </Badge>
                ) : null}
              </div>
              <p className="text-2xs text-muted-foreground">
                {grantExpiresAt ? (
                  <T>
                    Grant valid until{" "}
                    <Var>{formatDateTimeTimestamp(grantExpiresAt, timestampFormat)}</Var>
                  </T>
                ) : (
                  <T>No active grant expiry timestamp.</T>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {grantRenewDue ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!canManage || locked}
                  onClick={() =>
                    void invoke({ _tag: "nearWalletRenewGrant" }, gt`Grant renewal started`)
                  }
                >
                  <T>Renew grant</T>
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || locked}
                onClick={openAgentsDialog}
              >
                <T>Choose agents</T>
              </Button>
            </div>
          </div>

          {/* Backup & Disconnect */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || locked}
                onClick={() =>
                  void invoke({ _tag: "nearWalletBackup" }, gt`NEAR wallet backup verified`)
                }
              >
                <ShieldCheckIcon className="size-3" aria-hidden />
                <T>Verify passkey backup</T>
              </Button>
              {wallet.ownerBackupCheckedAt ? (
                <span className="text-2xs text-muted-foreground">
                  <T>
                    Checked{" "}
                    <Var>
                      {formatDateTimeTimestamp(wallet.ownerBackupCheckedAt, timestampFormat)}
                    </Var>
                  </T>
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={!canManage || busy}
              onClick={() => void handleDisconnect()}
            >
              <UnplugIcon className="size-3" aria-hidden />
              <T>Disconnect</T>
            </Button>
          </div>
        </div>
      ) : null}

      {fundsOpen ? (
        <NearAddFundsDialog
          assets={depositAssets}
          onFetchDeposit={fetchDeposit}
          onClose={() => setFundsOpen(false)}
        />
      ) : null}

      {budgetOpen ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setBudgetOpen(false);
          }}
        >
          <DialogPopup className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>
                <T>Change daily spending budget</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap gap-1.5">
                  {BUDGET_PRESETS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="xs"
                      variant={budgetDraft === preset ? "secondary" : "outline"}
                      onClick={() => setBudgetDraft(preset)}
                    >
                      ${preset} / day
                    </Button>
                  ))}
                </div>
                <Input
                  size="sm"
                  inputMode="decimal"
                  value={budgetDraft}
                  placeholder={gt`Custom daily limit (USD)`}
                  onChange={(event) => setBudgetDraft(event.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button size="sm" variant="ghost" onClick={() => setBudgetOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                size="sm"
                disabled={!canManage || locked || !budgetDraft.trim()}
                onClick={() => {
                  void invoke(
                    { _tag: "nearWalletSetBudget", dailyBudgetUsd: budgetDraft.trim() },
                    gt`Daily budget updated`,
                  ).then((ok) => {
                    if (ok) setBudgetOpen(false);
                  });
                }}
              >
                <T>Save budget</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {agentsOpen ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setAgentsOpen(false);
          }}
        >
          <DialogPopup className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>
                <T>Agents allowed to pay</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span>
                    <T>Allow all agents (including new ones)</T>
                  </span>
                  <Switch checked={draftAllAgents} onCheckedChange={setDraftAllAgents} />
                </div>
                {!draftAllAgents ? (
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      ...(bots.some((bot) => bot.id === "code")
                        ? []
                        : [{ id: "code", name: gt`Code` }]),
                      ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
                    ].map((agent) => {
                      const selected = draftAgentIds.includes(agent.id);
                      return (
                        <Button
                          key={agent.id}
                          type="button"
                          size="xs"
                          variant={selected ? "secondary" : "outline"}
                          onClick={() =>
                            setDraftAgentIds((prev) =>
                              selected ? prev.filter((id) => id !== agent.id) : [...prev, agent.id],
                            )
                          }
                        >
                          {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                          {agent.name}
                        </Button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button size="sm" variant="ghost" onClick={() => setAgentsOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                size="sm"
                disabled={!canManage || locked}
                onClick={() => {
                  void invoke(
                    {
                      _tag: "nearWalletSetAgents",
                      allAgents: draftAllAgents,
                      agentIds: [...draftAgentIds],
                    },
                    gt`Agent payment permissions updated`,
                  ).then((ok) => {
                    if (ok) setAgentsOpen(false);
                  });
                }}
              >
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {ruleOpen ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setRuleOpen(false);
          }}
        >
          <DialogPopup className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>
                {editingRuleDomain ? <T>Edit auto-pay rule</T> : <T>Add auto-pay domain rule</T>}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3 text-xs">
                <Input
                  size="sm"
                  value={ruleDomain}
                  disabled={editingRuleDomain !== null}
                  placeholder={gt`Domain (e.g. api.example.com)`}
                  onChange={(event) => setRuleDomain(event.target.value)}
                />
                <Input
                  size="sm"
                  value={ruleRecipients}
                  placeholder={gt`Allowed recipients (comma-separated, optional)`}
                  onChange={(event) => setRuleRecipients(event.target.value)}
                />
                <div className="space-y-1">
                  <span className="text-2xs font-medium text-muted-foreground">
                    <T>Daily auto-pay limit</T>
                  </span>
                  <Select
                    value={String(ruleLimit)}
                    onValueChange={(value) => setRuleLimit(coerceRuleLimit(value))}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Daily auto-pay limit`}>
                      <SelectValue>${ruleLimit} / day</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {RULE_DAILY_LIMITS.map((limit) => (
                        <SelectItem key={limit} value={String(limit)}>
                          ${limit} / day
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button size="sm" variant="ghost" onClick={() => setRuleOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                size="sm"
                disabled={!canManage || locked || !ruleDomain.trim()}
                onClick={() => void handleSaveRule()}
              >
                <T>Save rule</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
