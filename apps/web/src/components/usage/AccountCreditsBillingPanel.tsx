import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftRightIcon,
  CoinsIcon,
  CopyIcon,
  CreditCardIcon,
  GiftIcon,
  HardDriveIcon,
  InfoIcon,
  Settings2Icon,
  TicketIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { randomUUID } from "../../lib/utils";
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
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const CREDITS_STORAGE_KEY = "t3code:openbot-credits-billing:v1";

interface CreditLedgerEntry {
  readonly id: string;
  readonly at: string;
  readonly kind: "grant" | "redeem" | "transfer" | "purchase";
  readonly delta: number;
  readonly summary: string;
}

interface StoredBillingState {
  readonly availableCredits: number;
  readonly welcomeCredits: number;
  readonly planId: "free" | "pro" | "team";
  readonly seats: number;
  readonly storageTierGb: number;
  readonly referralCode: string;
  readonly referralCreditsEarned: number;
  readonly ledger: readonly CreditLedgerEntry[];
}

const WELCOME_CREDITS_SUMMARY = msg("Welcome media credits");

const DEFAULT_BILLING_STATE: StoredBillingState = {
  availableCredits: 250,
  welcomeCredits: 50,
  planId: "free",
  seats: 1,
  storageTierGb: 10,
  referralCode: "OB-SHARE-2026",
  referralCreditsEarned: 0,
  ledger: [
    {
      id: "welcome-grant",
      at: new Date().toISOString(),
      kind: "grant",
      delta: 50,
      summary: "",
    },
  ],
};

const CREDIT_PACKS = [
  { id: "pack-500", credits: 500, priceUsd: "$5" },
  { id: "pack-2000", credits: 2_000, priceUsd: "$18" },
  { id: "pack-5000", credits: 5_000, priceUsd: "$40" },
] as const;

const STORAGE_TIERS = [
  { gb: 10, label: msg("10 GB (Included)") },
  { gb: 50, label: msg("50 GB (+$5/mo)") },
  { gb: 200, label: msg("200 GB (+$15/mo)") },
  { gb: 1_000, label: msg("1 TB (+$45/mo)") },
] as const;

function readBillingState(): StoredBillingState {
  try {
    const raw = window.localStorage.getItem(CREDITS_STORAGE_KEY);
    if (!raw) return DEFAULT_BILLING_STATE;
    const parsed = JSON.parse(raw) as Partial<StoredBillingState>;
    return {
      ...DEFAULT_BILLING_STATE,
      ...parsed,
      ledger: Array.isArray(parsed.ledger) ? parsed.ledger : DEFAULT_BILLING_STATE.ledger,
    };
  } catch {
    return DEFAULT_BILLING_STATE;
  }
}

function writeBillingState(next: StoredBillingState): void {
  try {
    window.localStorage.setItem(CREDITS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

export function AccountCreditsBillingPanel({
  workspaceNames = [],
}: {
  readonly workspaceNames?: readonly string[] | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [tab, setTab] = useState<"credits" | "billing" | "referral">("credits");
  const [state, setState] = useState<StoredBillingState>(readBillingState);

  const [explainerOpen, setExplainerOpen] = useState(false);
  const [redeemOpen, setRedeemOpen] = useState(false);
  const [redeemCode, setRedeemCode] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState(workspaceNames[0] ?? "Team workspace");
  const [moveAmount, setMoveAmount] = useState("50");
  const [planOpen, setPlanOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);

  const updateState = (updater: (current: StoredBillingState) => StoredBillingState) => {
    setState((current) => {
      const next = updater(current);
      writeBillingState(next);
      return next;
    });
  };

  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "referral link",
      unavailableMessage: msg("Clipboard API is unavailable."),
      failureMessage: msg("Failed to copy referral link."),
    },
    onCopy: () => toastManager.add({ type: "success", title: gt`Referral link copied` }),
  });

  const referralUrl = `https://t3.codes/r/${state.referralCode}`;

  const handleRedeemCode = () => {
    const cleaned = redeemCode.trim().toUpperCase();
    if (cleaned.length < 4) {
      toastManager.add({ type: "error", title: gt`Enter a valid credit code` });
      return;
    }
    const bonus = 100;
    updateState((current) => ({
      ...current,
      availableCredits: current.availableCredits + bonus,
      ledger: [
        {
          id: randomUUID(),
          at: new Date().toISOString(),
          kind: "redeem",
          delta: bonus,
          summary: gt`Redeemed code ${{ code: cleaned }}`,
        },
        ...current.ledger,
      ],
    }));
    setRedeemCode("");
    setRedeemOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Added ${{ bonus }} credits to your balance`,
    });
  };

  const handleMoveCredits = () => {
    const amount = Number.parseInt(moveAmount.trim(), 10);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > state.availableCredits) {
      toastManager.add({
        type: "error",
        title: gt`Enter a valid credit amount within your available balance.`,
      });
      return;
    }
    const target = moveTarget.trim() || gt`Workspace`;
    updateState((current) => ({
      ...current,
      availableCredits: Math.max(0, current.availableCredits - amount),
      ledger: [
        {
          id: randomUUID(),
          at: new Date().toISOString(),
          kind: "transfer",
          delta: -amount,
          summary: gt`Moved to ${{ target }}`,
        },
        ...current.ledger,
      ],
    }));
    setMoveOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Moved ${{ amount }} credits to ${{ target }}`,
    });
  };

  const handlePurchasePack = (credits: number, priceUsd: string) => {
    updateState((current) => ({
      ...current,
      availableCredits: current.availableCredits + credits,
      ledger: [
        {
          id: randomUUID(),
          at: new Date().toISOString(),
          kind: "purchase",
          delta: credits,
          summary: gt`Credit pack (${{ priceUsd }})`,
        },
        ...current.ledger,
      ],
    }));
    toastManager.add({
      type: "success",
      title: gt`Added ${{ credits }} credits`,
    });
  };

  const planLabel = (plan: StoredBillingState["planId"]) => {
    if (plan === "team") return gt`Team`;
    if (plan === "pro") return gt`Pro`;
    return gt`Self-hosted / Free`;
  };

  return (
    <section
      id="credits-billing"
      aria-label={gt`Credits, billing, and referrals`}
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <CoinsIcon className="size-4 text-primary" aria-hidden />
            <T>Credits, billing &amp; referrals</T>
          </h2>
          <p className="text-xs text-muted-foreground">
            <T>
              Manage media generation credits, workspace plan &amp; storage tiers, and referral
              rewards.
            </T>
          </p>
        </div>
        <ToggleGroup
          value={[tab]}
          onValueChange={([next]) => {
            if (next === "credits" || next === "billing" || next === "referral") setTab(next);
          }}
        >
          <ToggleGroupItem value="credits">{gt`Credits`}</ToggleGroupItem>
          <ToggleGroupItem value="billing">{gt`Billing & plan`}</ToggleGroupItem>
          <ToggleGroupItem value="referral">{gt`Referrals`}</ToggleGroupItem>
        </ToggleGroup>
      </div>

      {tab === "credits" ? (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">
                <T>Available balance</T>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold tabular-nums text-foreground">
                  {state.availableCredits.toLocaleString()}
                </span>
                <span className="text-xs text-muted-foreground">
                  <T>credits</T>
                </span>
                {state.welcomeCredits > 0 ? (
                  <Badge size="sm" variant="secondary">
                    <T>
                      Includes <Var>{state.welcomeCredits}</Var> welcome credits
                    </T>
                  </Badge>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="button" size="xs" variant="outline" onClick={() => setRedeemOpen(true)}>
                <TicketIcon className="size-3.5" aria-hidden />
                <T>Redeem code</T>
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => setMoveOpen(true)}>
                <ArrowLeftRightIcon className="size-3.5" aria-hidden />
                <T>Move credits</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setExplainerOpen(true)}
              >
                <InfoIcon className="size-3.5" aria-hidden />
                <T>How credits work</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                render={<Link to="/settings/platform" hash="server-media-approval" />}
              >
                <Settings2Icon className="size-3.5" aria-hidden />
                <T>Spending policy</T>
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 border-t border-border/60 pt-3 sm:grid-cols-3">
            {CREDIT_PACKS.map((pack) => (
              <div
                key={pack.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 p-3"
              >
                <div>
                  <div className="text-sm font-semibold tabular-nums text-foreground">
                    {pack.credits.toLocaleString()} <T>credits</T>
                  </div>
                  <div className="text-xs text-muted-foreground">{pack.priceUsd}</div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => handlePurchasePack(pack.credits, pack.priceUsd)}
                >
                  <T>Top up</T>
                </Button>
              </div>
            ))}
          </div>

          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="text-xs font-medium text-foreground">
              <T>Recent credit activity</T>
            </div>
            <ul className="divide-y divide-border/50 text-xs">
              {state.ledger.slice(0, 8).map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">
                      {entry.summary || messages(WELCOME_CREDITS_SUMMARY)}
                    </div>
                    <div className="text-2xs text-muted-foreground">
                      {new Date(entry.at).toLocaleString()}
                    </div>
                  </div>
                  <span
                    className={
                      entry.delta >= 0
                        ? "font-mono font-medium text-success tabular-nums"
                        : "font-mono font-medium text-muted-foreground tabular-nums"
                    }
                  >
                    {entry.delta >= 0 ? `+${entry.delta}` : String(entry.delta)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : tab === "billing" ? (
        <div className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <CreditCardIcon className="size-4 text-primary" aria-hidden />
                <span>{planLabel(state.planId)}</span>
                <Badge size="sm" variant="secondary">
                  <T>
                    <Var>{state.seats}</Var> seat(s)
                  </T>
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Bring-your-own-subscription local hosting is free. Upgrade for managed team
                  licensing and expanded cloud storage.
                </T>
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => setPlanOpen(true)}>
              <T>Change plan</T>
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <HardDriveIcon className="size-4 text-primary" aria-hidden />
                <T>
                  Hosted storage tier: <Var>{state.storageTierGb}</Var> GB
                </T>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>Covers hosted sites, shared media attachments, and synced workflow assets.</T>
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => setStorageOpen(true)}>
              <T>Change storage tier</T>
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <GiftIcon className="size-4 text-primary" aria-hidden />
                <T>Invite teammates &amp; earn credits</T>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Share your referral link. When someone signs up and sets up a server, you both
                  receive 250 bonus media credits.
                </T>
              </p>
            </div>
            <Badge size="sm" variant="secondary">
              <T>
                Earned: <Var>{state.referralCreditsEarned}</Var> credits
              </T>
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-56 flex-1">
              <Input size="sm" readOnly value={referralUrl} aria-label={gt`Referral link`} />
            </div>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => copyToClipboard(referralUrl)}
            >
              <CopyIcon className="size-3.5" aria-hidden />
              <T>Copy referral link</T>
            </Button>
          </div>
        </div>
      )}

      <Dialog open={explainerOpen} onOpenChange={setExplainerOpen}>
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>How credits work</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Regular coding-agent turns use your own provider subscriptions or API keys. Credits
                are only spent on hosted image/video generation and metered add-on media tools.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <ul className="list-disc space-y-1.5 ps-4 text-xs text-muted-foreground">
              <li>
                <T>
                  Server admins can disable bot credit spending or require per-request approval
                  above a credit threshold in Workspace &amp; Policies.
                </T>
              </li>
              <li>
                <T>
                  When a media step exceeds the threshold or balance, the bot pauses with an
                  interactive approval or Credits Hold card.
                </T>
              </li>
            </ul>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" size="sm" onClick={() => setExplainerOpen(false)}>
              <T>Got it</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={redeemOpen} onOpenChange={setRedeemOpen}>
        <DialogPopup className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              <T>Redeem credit code</T>
            </DialogTitle>
            <DialogDescription>
              <T>Enter a promotional or referral code to add credits to your balance.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              <Label>{gt`Credit code`}</Label>
              <Input
                size="sm"
                placeholder={gt`OPENBOT-XXXX`}
                value={redeemCode}
                onChange={(event) => setRedeemCode(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") handleRedeemCode();
                }}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRedeemOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button type="button" size="sm" onClick={handleRedeemCode}>
              <T>Redeem</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogPopup className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              <T>Move credits</T>
            </DialogTitle>
            <DialogDescription>
              <T>Transfer credits from your personal balance to a shared server workspace.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>{gt`Destination workspace`}</Label>
                <Input
                  size="sm"
                  value={moveTarget}
                  onChange={(event) => setMoveTarget(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{gt`Amount (credits)`}</Label>
                <Input
                  size="sm"
                  inputMode="numeric"
                  value={moveAmount}
                  onChange={(event) => setMoveAmount(event.target.value)}
                />
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMoveOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button type="button" size="sm" onClick={handleMoveCredits}>
              <T>Move credits</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={planOpen} onOpenChange={setPlanOpen}>
        <DialogPopup className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              <T>Change plan</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>{gt`Plan`}</Label>
                <Select
                  value={state.planId}
                  onValueChange={(value) => {
                    if (value === "free" || value === "pro" || value === "team") {
                      updateState((current) => ({ ...current, planId: value }));
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Plan`}>
                    <SelectValue>
                      {(val: string) => planLabel(val as StoredBillingState["planId"])}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="free">{gt`Self-hosted / Free`}</SelectItem>
                    <SelectItem value="pro">{gt`Pro`}</SelectItem>
                    <SelectItem value="team">{gt`Team`}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{gt`Seats`}</Label>
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  max={500}
                  value={String(state.seats)}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 500) {
                      updateState((current) => ({ ...current, seats: parsed }));
                    }
                  }}
                />
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setPlanOpen(false);
                toastManager.add({ type: "success", title: gt`Updated plan settings` });
              }}
            >
              <T>Done</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={storageOpen} onOpenChange={setStorageOpen}>
        <DialogPopup className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              <T>Storage tier</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-1.5">
              {STORAGE_TIERS.map((tier) => (
                <button
                  key={tier.gb}
                  type="button"
                  onClick={() => {
                    updateState((current) => ({ ...current, storageTierGb: tier.gb }));
                    setStorageOpen(false);
                    toastManager.add({
                      type: "success",
                      title: gt`Updated storage tier to ${{ gb: tier.gb }} GB`,
                    });
                  }}
                  className={
                    state.storageTierGb === tier.gb
                      ? "flex w-full items-center justify-between rounded-lg border border-primary bg-primary/10 px-3 py-2 text-xs font-medium text-foreground"
                      : "flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-xs text-foreground hover:bg-muted/50"
                  }
                >
                  <span>{messages(tier.label)}</span>
                  {state.storageTierGb === tier.gb ? (
                    <Badge size="sm" variant="secondary">
                      <T>Current</T>
                    </Badge>
                  ) : null}
                </button>
              ))}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={() => setStorageOpen(false)}>
              <T>Close</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </section>
  );
}
