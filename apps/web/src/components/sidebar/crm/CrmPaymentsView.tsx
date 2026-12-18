import type { OpenBotBot, OpenBotCrmCustomer, OpenBotCrmPayment } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CheckIcon,
  DownloadIcon,
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  SplitIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { toastManager } from "../../ui/toast";
import type { CrmApplyOutcome } from "./CrmDialogs";
import {
  CRM_METHODS,
  type CrmChange,
  type CrmDialogState,
  type CrmPayView,
  daysLate,
  downloadCsv,
  formatCurrencyTotals,
  formatMoney,
  formatShortDate,
  inPayView,
  localDateOf,
  payState,
  todayIso,
  totalsByCurrency,
} from "./crmHelpers";
import {
  PAY_VIEW_LABELS,
  resolveDueLabel,
  resolveMethodLabel,
  resolveTimingLabel,
} from "./crmLabels";

type PaymentSortKey = "customer" | "number" | "label" | "amount" | "due" | "paid" | "method";

const PAY_VIEWS: readonly CrmPayView[] = ["upcoming", "late", "history", "all"];
const ALL_VALUE = "__all__";
const NONE_VALUE = "__none__";

interface CrmPaymentsViewProps {
  readonly openPayments: readonly OpenBotCrmPayment[];
  readonly paidPayments: readonly OpenBotCrmPayment[];
  readonly paidLoaded: boolean;
  readonly loading: boolean;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly bots: readonly OpenBotBot[];
  readonly canManage: boolean;
  readonly onEnsurePaidLoaded: () => void;
  readonly onSelectCustomerId: (customerId: string) => void;
  readonly onOpenDialog: (dialog: CrmDialogState) => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
}

export function CrmPaymentsView({
  openPayments,
  paidPayments,
  paidLoaded,
  loading,
  customers,
  bots,
  canManage,
  onEnsurePaidLoaded,
  onSelectCustomerId,
  onOpenDialog,
  onApply,
}: CrmPaymentsViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const today = todayIso();

  const [view, setView] = useState<CrmPayView>("upcoming");
  const [search, setSearch] = useState("");
  const [methodFilter, setMethodFilter] = useState<string>(ALL_VALUE);
  const [sortKey, setSortKey] = useState<PaymentSortKey>("due");
  const [sortDesc, setSortDesc] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const customerMap = new Map(customers.map((item) => [item.id, item]));
  const botMap = new Map(bots.map((bot) => [bot.id, bot.name]));

  const allPayments = [...openPayments, ...paidPayments];

  const handleChangeView = (nextView: CrmPayView) => {
    setView(nextView);
    setSelectedIds([]);
    if (nextView === "history" || nextView === "all") {
      onEnsurePaidLoaded();
      setSortKey(nextView === "history" ? "paid" : "due");
      setSortDesc(true);
    } else {
      setSortKey("due");
      setSortDesc(false);
    }
  };

  const toggleSort = (key: PaymentSortKey) => {
    if (sortKey === key) {
      setSortDesc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortDesc(key === "amount" || key === "paid" || key === "number");
    }
  };

  const renderSortIcon = (key: PaymentSortKey) => {
    if (sortKey !== key) return <ArrowUpDownIcon className="size-3 opacity-45" aria-hidden />;
    return sortDesc ? (
      <ArrowDownIcon className="size-3" aria-hidden />
    ) : (
      <ArrowUpIcon className="size-3" aria-hidden />
    );
  };

  const customerNameOf = (payment: OpenBotCrmPayment) =>
    customerMap.get(payment.customerId)?.name ?? "";

  const effectiveMethodOf = (payment: OpenBotCrmPayment) =>
    payment.method ?? customerMap.get(payment.customerId)?.method ?? null;

  const ownerNameOf = (payment: OpenBotCrmPayment) => {
    const ownerId = customerMap.get(payment.customerId)?.ownerAgentId;
    return ownerId ? (botMap.get(ownerId) ?? ownerId) : gt`Unassigned`;
  };

  const needle = search.trim().toLowerCase();
  const filtered = allPayments.filter((payment) => {
    if (!inPayView(payment, view, today)) return false;
    const effectiveMethod = effectiveMethodOf(payment);
    if (methodFilter === NONE_VALUE && effectiveMethod !== null) return false;
    if (
      methodFilter !== ALL_VALUE &&
      methodFilter !== NONE_VALUE &&
      effectiveMethod !== methodFilter
    ) {
      return false;
    }
    if (needle.length > 0) {
      const hay = `${customerNameOf(payment)} ${payment.label} #${payment.number}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const sign = sortDesc ? -1 : 1;
    switch (sortKey) {
      case "customer":
        return sign * customerNameOf(a).localeCompare(customerNameOf(b));
      case "number":
        return sign * (a.number - b.number);
      case "label":
        return sign * a.label.localeCompare(b.label);
      case "amount":
        return sign * (a.amountMinor - b.amountMinor);
      case "due":
        return sign * a.dueOn.localeCompare(b.dueOn);
      case "paid":
        return sign * (a.paidAt ?? "").localeCompare(b.paidAt ?? "");
      case "method":
        return (
          sign *
          resolveMethodLabel(messages, effectiveMethodOf(a)).localeCompare(
            resolveMethodLabel(messages, effectiveMethodOf(b)),
          )
        );
    }
  });

  const visibleIdSet = new Set(sorted.map((item) => item.id));
  const activeSelectedIds = selectedIds.filter((id) => visibleIdSet.has(id));
  const selectedRows = sorted.filter((item) => activeSelectedIds.includes(item.id));
  const selectedOpenManual = selectedRows.filter(
    (item) => item.paidAt === null && item.source === null,
  );
  const selectedPaidManual = selectedRows.filter(
    (item) => item.paidAt !== null && item.source === null,
  );

  const allSelected = sorted.length > 0 && activeSelectedIds.length === sorted.length;

  const toggleAll = () => {
    setSelectedIds(allSelected ? [] : sorted.map((item) => item.id));
  };

  const toggleRow = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleBulkMarkPaid = async () => {
    if (selectedOpenManual.length === 0) return;
    const ids = selectedOpenManual.map((item) => item.id);
    setSelectedIds([]);
    const res = await onApply({
      kind: "payment-paid",
      paymentIds: ids,
      paidAt: new Date().toISOString(),
    });
    if (res.ok) {
      toastManager.add({
        type: "success",
        title: gt`Marked ${{ count: ids.length }} payments paid`,
      });
    }
  };

  const handleBulkMarkUnpaid = async () => {
    if (selectedPaidManual.length === 0) return;
    const ids = selectedPaidManual.map((item) => item.id);
    setSelectedIds([]);
    const res = await onApply({
      kind: "payment-paid",
      paymentIds: ids,
      paidAt: null,
    });
    if (res.ok) {
      toastManager.add({
        type: "success",
        title: gt`Marked ${{ count: ids.length }} payments unpaid`,
      });
    }
  };

  const handleToggleSinglePaid = (payment: OpenBotCrmPayment) => {
    void onApply({
      kind: "payment-paid",
      paymentIds: [payment.id],
      paidAt: payment.paidAt === null ? new Date().toISOString() : null,
    });
  };

  const handleDeletePayment = (payment: OpenBotCrmPayment) => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Delete invoice #${{ number: payment.number }} (${{ label: payment.label }})?`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void onApply({ kind: "payment-delete", paymentId: payment.id });
    });
  };

  const handleExportCsv = () => {
    const headers = [
      gt`Invoice`,
      gt`Customer`,
      gt`Label`,
      gt`Amount`,
      gt`Currency`,
      gt`Status`,
      gt`Due Date`,
      gt`Paid Date`,
      gt`Method`,
      gt`Owner`,
    ];
    const rows = sorted.map((payment) => {
      const state = payState(payment, today);
      const stateLabel = state === "paid" ? gt`Paid` : state === "late" ? gt`Late` : gt`Upcoming`;
      return [
        `#${payment.number}`,
        customerNameOf(payment),
        payment.label,
        formatMoney(payment.amountMinor, payment.currency),
        payment.currency,
        stateLabel,
        payment.dueOn,
        payment.paidAt ? localDateOf(payment.paidAt) : "",
        resolveMethodLabel(messages, effectiveMethodOf(payment)),
        ownerNameOf(payment),
      ];
    });
    const filename = `crm-payments-${view}-${today}.csv`;
    downloadCsv(filename, headers, rows);
    toastManager.add({
      type: "success",
      title: gt`Exported ${{ count: sorted.length }} payments to ${{ file: filename }}`,
    });
  };

  const totals = totalsByCurrency(
    sorted,
    (item) => item.amountMinor,
    (item) => item.currency,
  );
  const lateCount = openPayments.filter((item) => payState(item, today) === "late").length;
  const upcomingCount = openPayments.filter((item) => payState(item, today) === "upcoming").length;

  const viewCount = (itemView: CrmPayView): number | null => {
    if (itemView === "upcoming") return upcomingCount;
    if (itemView === "late") return lateCount;
    if (itemView === "history") return paidLoaded ? paidPayments.length : null;
    return null;
  };

  const showPaidColumns = view === "history" || view === "all";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {PAY_VIEWS.map((itemView) => {
            const count = viewCount(itemView);
            return (
              <Button
                key={itemView}
                size="xs"
                variant={view === itemView ? "secondary" : "ghost"}
                onClick={() => handleChangeView(itemView)}
              >
                <span>{messages(PAY_VIEW_LABELS[itemView])}</span>
                {count !== null && count > 0 ? (
                  <Badge variant={itemView === "late" ? "error" : "outline"} size="sm">
                    {count}
                  </Badge>
                ) : null}
              </Button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">
            <T>
              Total: <Var>{formatCurrencyTotals(totals)}</Var>
            </T>
          </Badge>
          <Button
            size="xs"
            variant="outline"
            disabled={sorted.length === 0}
            onClick={handleExportCsv}
          >
            <DownloadIcon className="size-3" aria-hidden />
            <T>Export CSV</T>
          </Button>
          <Button
            size="xs"
            disabled={!canManage || customers.length === 0}
            onClick={() => onOpenDialog({ kind: "payment-create", customerId: null })}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>Add payment</T>
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1">
          <Input
            size="sm"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={gt`Search payments by customer, invoice #, or description…`}
          />
        </div>
        <div className="w-40">
          <Select
            value={methodFilter}
            onValueChange={(value) => {
              if (typeof value === "string") setMethodFilter(value);
            }}
          >
            <SelectTrigger size="sm">
              <SelectValue>
                {methodFilter === ALL_VALUE
                  ? gt`All methods`
                  : methodFilter === NONE_VALUE
                    ? gt`No method`
                    : resolveMethodLabel(messages, methodFilter as (typeof CRM_METHODS)[number])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL_VALUE}>
                <T>All methods</T>
              </SelectItem>
              <SelectItem value={NONE_VALUE}>
                <T>No method</T>
              </SelectItem>
              {CRM_METHODS.map((item) => (
                <SelectItem key={item} value={item}>
                  {resolveMethodLabel(messages, item)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      {activeSelectedIds.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-accent/40 px-3 py-2 text-xs">
          <span className="font-medium">
            <T>
              <Var>{activeSelectedIds.length}</Var> selected
            </T>
          </span>
          <div className="flex items-center gap-1.5">
            {selectedOpenManual.length > 0 ? (
              <Button size="xs" disabled={!canManage} onClick={() => void handleBulkMarkPaid()}>
                <CheckIcon className="size-3" aria-hidden />
                <T>
                  Mark <Var>{selectedOpenManual.length}</Var> paid
                </T>
              </Button>
            ) : null}
            {selectedPaidManual.length > 0 ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage}
                onClick={() => void handleBulkMarkUnpaid()}
              >
                <Undo2Icon className="size-3" aria-hidden />
                <T>
                  Mark <Var>{selectedPaidManual.length}</Var> unpaid
                </T>
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Clear selection`}
              onClick={() => setSelectedIds([])}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}

      {loading && sorted.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          <T>Loading payments…</T>
        </div>
      ) : sorted.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          {view === "late" && needle === "" ? (
            <T>All caught up. No overdue payments.</T>
          ) : (
            <T>No payments in this view.</T>
          )}
        </div>
      ) : (
        <div className="max-h-[34rem] overflow-y-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <Checkbox
                    checked={allSelected}
                    aria-label={gt`Select all payments`}
                    onCheckedChange={toggleAll}
                  />
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("customer")}
                  >
                    <T>Customer</T>
                    {renderSortIcon("customer")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("number")}
                  >
                    <T>Invoice</T>
                    {renderSortIcon("number")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("label")}
                  >
                    <T>Description</T>
                    {renderSortIcon("label")}
                  </button>
                </TableHead>
                <TableHead className="text-right">
                  <button
                    type="button"
                    className="ml-auto inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("amount")}
                  >
                    <T>Amount</T>
                    {renderSortIcon("amount")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("due")}
                  >
                    <T>Due</T>
                    {renderSortIcon("due")}
                  </button>
                </TableHead>
                {showPaidColumns ? (
                  <TableHead>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 font-medium"
                      onClick={() => toggleSort("paid")}
                    >
                      <T>Paid on</T>
                      {renderSortIcon("paid")}
                    </button>
                  </TableHead>
                ) : null}
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("method")}
                  >
                    <T>Method</T>
                    {renderSortIcon("method")}
                  </button>
                </TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">
                    <T>Actions</T>
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((payment) => {
                const state = payState(payment, today);
                const lateDaysCount = daysLate(payment, today);
                const checked = activeSelectedIds.includes(payment.id);
                const customerName = customerNameOf(payment);
                return (
                  <TableRow key={payment.id} data-state={checked ? "selected" : undefined}>
                    <TableCell>
                      <Checkbox
                        checked={checked}
                        aria-label={gt`Select invoice #${{ number: payment.number }}`}
                        onCheckedChange={() => toggleRow(payment.id)}
                      />
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        className="font-medium text-foreground hover:underline"
                        onClick={() => onSelectCustomerId(payment.customerId)}
                      >
                        {customerName || payment.customerId}
                      </button>
                    </TableCell>
                    <TableCell>
                      <span className="text-muted-foreground tabular-nums">#{payment.number}</span>
                    </TableCell>
                    <TableCell>
                      <div className="max-w-52 truncate">{payment.label}</div>
                    </TableCell>
                    <TableCell className="text-right">
                      <span
                        className={
                          state === "late"
                            ? "font-medium text-destructive tabular-nums"
                            : "font-medium tabular-nums"
                        }
                      >
                        {formatMoney(payment.amountMinor, payment.currency)}
                      </span>
                    </TableCell>
                    <TableCell>
                      {payment.paidAt ? (
                        <span className="text-muted-foreground">
                          {formatShortDate(payment.dueOn)}
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span>{formatShortDate(payment.dueOn)}</span>
                          <Badge variant={state === "late" ? "error" : "info"} size="sm">
                            {resolveDueLabel(messages, payment.dueOn, today)}
                          </Badge>
                        </div>
                      )}
                    </TableCell>
                    {showPaidColumns ? (
                      <TableCell>
                        {payment.paidAt ? (
                          <div className="flex items-center gap-1.5">
                            <span>{formatShortDate(localDateOf(payment.paidAt))}</span>
                            <Badge variant={lateDaysCount === 0 ? "success" : "warning"} size="sm">
                              {resolveTimingLabel(messages, lateDaysCount)}
                            </Badge>
                          </div>
                        ) : (
                          <Badge variant={state === "late" ? "error" : "info"} size="sm">
                            {state === "late" ? <T>Late</T> : <T>Open</T>}
                          </Badge>
                        )}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <span className="text-muted-foreground">
                        {resolveMethodLabel(messages, effectiveMethodOf(payment))}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {payment.source ? (
                        <Badge variant="outline" size="sm">
                          {payment.source}
                        </Badge>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          {payment.paidAt === null ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManage}
                              onClick={() => handleToggleSinglePaid(payment)}
                            >
                              <CheckIcon className="size-3" aria-hidden />
                              <T>Paid</T>
                            </Button>
                          ) : null}
                          {canManage ? (
                            <Menu>
                              <MenuTrigger
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label={gt`Payment actions`}
                                  />
                                }
                              >
                                <EllipsisIcon className="size-3.5" aria-hidden />
                              </MenuTrigger>
                              <MenuPopup align="end">
                                <MenuItem onClick={() => handleToggleSinglePaid(payment)}>
                                  {payment.paidAt === null ? (
                                    <>
                                      <CheckIcon aria-hidden />
                                      <T>Mark paid</T>
                                    </>
                                  ) : (
                                    <>
                                      <Undo2Icon aria-hidden />
                                      <T>Mark unpaid</T>
                                    </>
                                  )}
                                </MenuItem>
                                <MenuItem
                                  onClick={() => onOpenDialog({ kind: "payment-edit", payment })}
                                >
                                  <PencilIcon aria-hidden />
                                  <T>Edit</T>
                                </MenuItem>
                                {payment.paidAt === null ? (
                                  <MenuItem
                                    onClick={() => onOpenDialog({ kind: "payment-split", payment })}
                                  >
                                    <SplitIcon aria-hidden />
                                    <T>Split payment</T>
                                  </MenuItem>
                                ) : null}
                                <MenuItem onClick={() => onSelectCustomerId(payment.customerId)}>
                                  <T>Open customer</T>
                                </MenuItem>
                                <MenuSeparator />
                                <MenuItem
                                  variant="destructive"
                                  onClick={() => handleDeletePayment(payment)}
                                >
                                  <Trash2Icon aria-hidden />
                                  <T>Delete</T>
                                </MenuItem>
                              </MenuPopup>
                            </Menu>
                          ) : null}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
