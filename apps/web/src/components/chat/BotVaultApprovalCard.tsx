import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
} from "@t3tools/contracts/openbotVault";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { CreditCardIcon, LockIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { openOpenBotWorkspaceModal } from "../sidebar/OpenBotWorkspaceModalsHost";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";

interface SecretRequestDraft {
  readonly itemId: string;
  readonly manualUsername: string;
  readonly manualSecret: string;
  readonly saveToVault: boolean;
}

const MANUAL_ITEM_VALUE = "__manual__";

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

const itemOptionLabel = (item: OpenBotVaultItemSummary): string => {
  const title = itemTitle(item);
  const subtitle = itemSubtitle(item);
  return subtitle ? `${title} (${subtitle})` : title;
};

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

export function BotVaultApprovalCard({
  environmentId,
  agentId,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string | null | undefined;
  readonly agentIds?: ReadonlyArray<string> | null | undefined;
}) {
  const gt = useGT();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction, {
    label: "vault secret request",
    // The failure cause holds the command payload; keep manual secrets out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [drafts, setDrafts] = useState<Record<string, SecretRequestDraft>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;

  const snapshot = snapshotResult.value;
  const agentIdSet = agentIds != null ? new Set(agentIds) : null;
  const pending = snapshot.pendingSecretRequests.filter((request) => {
    if (request.status !== "pending") return false;
    if (agentId) return request.agentId === agentId;
    if (agentIdSet) return agentIdSet.has(request.agentId);
    return true;
  });
  if (pending.length === 0) return null;

  const draftFor = (req: OpenBotVaultSecretRequest): SecretRequestDraft =>
    drafts[req.id] ?? {
      itemId: req.itemId ?? "",
      manualUsername: "",
      manualSecret: "",
      saveToVault: false,
    };

  const updateDraft = (req: OpenBotVaultSecretRequest, patch: Partial<SecretRequestDraft>) => {
    setDrafts((current) => {
      const base = current[req.id] ?? {
        itemId: req.itemId ?? "",
        manualUsername: "",
        manualSecret: "",
        saveToVault: false,
      };
      return { ...current, [req.id]: { ...base, ...patch } };
    });
  };

  const respond = async (req: OpenBotVaultSecretRequest, approved: boolean) => {
    const reqDraft = draftFor(req);
    setSubmittingId(req.id);
    const result = await runAction({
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
    });
    setSubmittingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not respond to the vault request` });
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[req.id];
      return next;
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-primary/40 bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlertIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="font-medium">
            <T>Vault approval requested</T>
          </span>
          {pending.length > 1 ? <Badge variant="outline">{pending.length}</Badge> : null}
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <LockIcon className="size-3 shrink-0" aria-hidden />
          <span>
            <T>Filled directly into the browser without exposing plaintext to the bot.</T>
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        {pending.map((req) => {
          const reqDraft = draftFor(req);
          const matchingItems = matchingItemsForRequest(req, snapshot.items);
          const selectedItem = matchingItems.find((item) => item.id === reqDraft.itemId) ?? null;
          const selectValue = selectedItem ? selectedItem.id : MANUAL_ITEM_VALUE;
          const useManual = req.kind !== "card" && !selectedItem;
          const busy = submittingId !== null;
          const canApprove =
            canManage &&
            !busy &&
            (selectedItem !== null ||
              (req.kind !== "card" && reqDraft.manualSecret.trim().length > 0));
          const manualOptionLabel =
            req.kind === "card" ? gt`Select a saved card…` : gt`Enter a one-time value`;

          return (
            <div key={req.id} className="flex flex-col gap-2 rounded-lg border bg-background p-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium wrap-anywhere">{req.label}</span>
                  <Badge variant="secondary">{req.kind}</Badge>
                  <Badge variant="outline">{req.agentId}</Badge>
                  {req.website ? (
                    <span className="text-xs text-muted-foreground wrap-anywhere">
                      {req.website}
                    </span>
                  ) : null}
                </div>
                {req.reason ? (
                  <p className="text-xs text-muted-foreground wrap-anywhere">{req.reason}</p>
                ) : null}
                {req.fields.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Fields: <Var>{req.fields.join(", ")}</Var>
                    </T>
                  </p>
                ) : null}
              </div>

              {matchingItems.length > 0 ? (
                <Select
                  value={selectValue}
                  disabled={!canManage || busy}
                  onValueChange={(value) => {
                    if (value === null) return;
                    updateDraft(req, { itemId: value === MANUAL_ITEM_VALUE ? "" : value });
                  }}
                >
                  <SelectTrigger aria-label={gt`Saved vault item`} size="sm">
                    <SelectValue>
                      {selectedItem ? itemOptionLabel(selectedItem) : manualOptionLabel}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={MANUAL_ITEM_VALUE} label={manualOptionLabel}>
                      {manualOptionLabel}
                    </SelectItem>
                    {matchingItems.map((item) => {
                      const label = itemOptionLabel(item);
                      return (
                        <SelectItem key={item.id} value={item.id} label={label}>
                          {label}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              ) : req.kind === "card" ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
                  <span>
                    <T>No saved cards are in Vault yet. Add a card in Vault to approve.</T>
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openOpenBotWorkspaceModal("vault")}
                  >
                    <CreditCardIcon className="size-3.5" aria-hidden />
                    <T>Add card in Vault</T>
                  </Button>
                </div>
              ) : null}

              {useManual ? (
                <div className="grid gap-2">
                  {req.kind === "login" ? (
                    <Input
                      size="sm"
                      disabled={!canManage || busy}
                      value={reqDraft.manualUsername}
                      onChange={(event) => updateDraft(req, { manualUsername: event.target.value })}
                      placeholder={gt`Username or email (optional)`}
                      autoComplete="username"
                    />
                  ) : null}
                  <Input
                    size="sm"
                    type="password"
                    disabled={!canManage || busy}
                    value={reqDraft.manualSecret}
                    onChange={(event) => updateDraft(req, { manualSecret: event.target.value })}
                    placeholder={
                      req.kind === "login" ? gt`One-time password` : gt`One-time secret value`
                    }
                    autoComplete="off"
                  />
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox
                      disabled={!canManage || busy}
                      checked={reqDraft.saveToVault}
                      onCheckedChange={(checked) =>
                        updateDraft(req, { saveToVault: checked === true })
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
                  size="sm"
                  variant="destructive"
                  disabled={!canManage || busy}
                  onClick={() => void respond(req, false)}
                >
                  <T>Deny</T>
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={!canApprove}
                  onClick={() => void respond(req, true)}
                >
                  <T>Approve &amp; Fill</T>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
