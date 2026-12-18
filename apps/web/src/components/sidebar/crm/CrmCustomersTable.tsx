import type { OpenBotBot, OpenBotCrmCustomer, OpenBotCrmOverview } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  BotIcon,
  DownloadIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import {
  activePlans,
  daysBetween,
  downloadCsv,
  formatCurrencyTotals,
  formatMoney,
  formatShortDate,
  localDateOf,
  monthlyMinor,
  todayIso,
  toneToBadgeVariant,
  totalsByCurrency,
} from "./crmHelpers";
import { resolveMethodLabel, resolvePlanPrice, resolveStatusLabel } from "./crmLabels";

type CustomerSortKey =
  | "name"
  | "contact"
  | "status"
  | "plan"
  | "owner"
  | "paid"
  | "open"
  | "updated";

type PaymentFilterValue = "all" | "late" | "week" | "clear" | "never";

const ALL_VALUE = "__all__";
const UNASSIGNED_VALUE = "__unassigned__";

interface CrmCustomersTableProps {
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly bots: readonly OpenBotBot[];
  readonly loading: boolean;
  readonly canManage: boolean;
  readonly selectedCustomerId: string | null;
  readonly onSelectCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onEditCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onDeleteCustomer: (customer: OpenBotCrmCustomer) => void;
}

export function CrmCustomersTable({
  overview,
  customers,
  bots,
  loading,
  canManage,
  selectedCustomerId,
  onSelectCustomer,
  onEditCustomer,
  onDeleteCustomer,
}: CrmCustomersTableProps) {
  const gt = useGT();
  const messages = useMessages();
  const today = todayIso();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>(ALL_VALUE);
  const [tagFilter, setTagFilter] = useState<string>(ALL_VALUE);
  const [ownerFilter, setOwnerFilter] = useState<string>(ALL_VALUE);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterValue>("all");
  const [sortKey, setSortKey] = useState<CustomerSortKey>("name");
  const [sortDesc, setSortDesc] = useState(false);

  const pendingCustomerIds = new Set(
    overview.proposals.map((item) => item.customerId).filter((id): id is string => id !== null),
  );
  const tagMap = new Map(overview.tags.map((tag) => [tag.id, tag.label]));
  const statusIndexMap = new Map(overview.statuses.map((item, idx) => [item.id, idx]));
  const statusMap = new Map(overview.statuses.map((item) => [item.id, item]));
  const botName = (id: string | null) =>
    id ? (bots.find((bot) => bot.id === id)?.name ?? id) : gt`Unassigned`;

  const toggleSort = (key: CustomerSortKey) => {
    if (sortKey === key) {
      setSortDesc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortDesc(key === "paid" || key === "open" || key === "plan" || key === "updated");
    }
  };

  const renderSortIcon = (key: CustomerSortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDownIcon className="size-3 opacity-45" aria-hidden />;
    }
    return sortDesc ? (
      <ArrowDownIcon className="size-3" aria-hidden />
    ) : (
      <ArrowUpIcon className="size-3" aria-hidden />
    );
  };

  const needle = search.trim().toLowerCase();
  const filteredCustomers = customers.filter((customer) => {
    if (statusFilter !== ALL_VALUE && customer.statusId !== statusFilter) return false;
    if (tagFilter !== ALL_VALUE && !customer.tagIds.includes(tagFilter)) return false;
    if (ownerFilter === UNASSIGNED_VALUE && customer.ownerAgentId !== null) return false;
    if (
      ownerFilter !== ALL_VALUE &&
      ownerFilter !== UNASSIGNED_VALUE &&
      customer.ownerAgentId !== ownerFilter
    ) {
      return false;
    }
    if (paymentFilter === "late" && customer.lateMinor <= 0) return false;
    if (paymentFilter === "week") {
      const due = customer.nextDueOn;
      if (!due || daysBetween(today, due) < 0 || daysBetween(today, due) > 7) return false;
    }
    if (paymentFilter === "clear" && (customer.statusId !== "customer" || customer.lateMinor > 0)) {
      return false;
    }
    if (paymentFilter === "never" && customer.lastPaidAt !== null) return false;

    if (needle.length > 0) {
      const tagText = customer.tagIds.map((id) => tagMap.get(id) ?? "").join(" ");
      const haystack = [
        customer.name,
        customer.contactName,
        customer.contactEmail,
        customer.phone,
        customer.billingEmail,
        customer.domain,
        customer.taxId,
        customer.address,
        customer.stripeCustomerId,
        customer.notes,
        tagText,
        `#${customer.number}`,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });

  const planMrr = (customer: OpenBotCrmCustomer) =>
    activePlans(customer, today).reduce((sum, plan) => sum + monthlyMinor(plan), 0);

  const sortedCustomers = [...filteredCustomers].sort((a, b) => {
    const sign = sortDesc ? -1 : 1;
    switch (sortKey) {
      case "name":
        return sign * a.name.localeCompare(b.name);
      case "contact":
        return (
          sign * (a.contactName || a.contactEmail).localeCompare(b.contactName || b.contactEmail)
        );
      case "status":
        return (
          sign * ((statusIndexMap.get(a.statusId) ?? 999) - (statusIndexMap.get(b.statusId) ?? 999))
        );
      case "plan":
        return sign * (planMrr(a) - planMrr(b));
      case "owner":
        return sign * botName(a.ownerAgentId).localeCompare(botName(b.ownerAgentId));
      case "paid":
        return sign * (a.paidMinor - b.paidMinor);
      case "open":
        return sign * (a.lateMinor - b.lateMinor || a.openMinor - b.openMinor);
      case "updated":
        return sign * a.updatedAt.localeCompare(b.updatedAt);
    }
  });

  const activeFilterCount =
    (statusFilter !== ALL_VALUE ? 1 : 0) +
    (tagFilter !== ALL_VALUE ? 1 : 0) +
    (ownerFilter !== ALL_VALUE ? 1 : 0) +
    (paymentFilter !== "all" ? 1 : 0) +
    (needle.length > 0 ? 1 : 0);

  const clearFilters = () => {
    setSearch("");
    setStatusFilter(ALL_VALUE);
    setTagFilter(ALL_VALUE);
    setOwnerFilter(ALL_VALUE);
    setPaymentFilter("all");
  };

  const totalActivePlanCount = sortedCustomers.reduce(
    (sum, customer) => sum + activePlans(customer, today).length,
    0,
  );
  const paidTotals = totalsByCurrency(
    sortedCustomers,
    (customer) => customer.paidMinor,
    (customer) => customer.currency,
  );
  const mrrTotals = totalsByCurrency(
    sortedCustomers,
    (customer) => planMrr(customer),
    (customer) => customer.currency,
  );
  const openTotals = totalsByCurrency(
    sortedCustomers,
    (customer) => customer.openMinor,
    (customer) => customer.currency,
  );
  const lateTotals = totalsByCurrency(
    sortedCustomers,
    (customer) => customer.lateMinor,
    (customer) => customer.currency,
  );

  const handleExportCsv = () => {
    const headers = [
      gt`Number`,
      gt`Company / Name`,
      gt`Status`,
      gt`Contact Name`,
      gt`Contact Email`,
      gt`Phone`,
      gt`Billing Email`,
      gt`Domain`,
      gt`Tax ID`,
      gt`Address`,
      gt`Payment Method`,
      gt`Stripe Customer ID`,
      gt`Owner Bot`,
      gt`Tags`,
      gt`Active Plans`,
      gt`Currency`,
      gt`Total Paid`,
      gt`Open`,
      gt`Late`,
      gt`Next Due`,
      gt`Last Paid`,
      gt`Notes`,
      gt`Updated`,
      gt`Created`,
    ];
    const rows = sortedCustomers.map((customer) => {
      const plansText = activePlans(customer, today)
        .map(
          (plan) =>
            `${plan.name} (${resolvePlanPrice(messages, plan.amountMinor, plan.every, customer.currency)})`,
        )
        .join("; ");
      return [
        String(customer.number),
        customer.name,
        resolveStatusLabel(messages, overview, customer.statusId),
        customer.contactName,
        customer.contactEmail,
        customer.phone,
        customer.billingEmail,
        customer.domain,
        customer.taxId,
        customer.address,
        resolveMethodLabel(messages, customer.method),
        customer.stripeCustomerId,
        botName(customer.ownerAgentId),
        customer.tagIds.map((id) => tagMap.get(id) ?? id).join("; "),
        plansText,
        customer.currency,
        formatMoney(customer.paidMinor, customer.currency),
        formatMoney(customer.openMinor, customer.currency),
        formatMoney(customer.lateMinor, customer.currency),
        customer.nextDueOn ?? "",
        customer.lastPaidAt ? localDateOf(customer.lastPaidAt) : "",
        customer.notes,
        localDateOf(customer.updatedAt),
        localDateOf(customer.createdAt),
      ];
    });
    const filename = `crm-customers-${today}.csv`;
    downloadCsv(filename, headers, rows);
    toastManager.add({
      type: "success",
      title: gt`Exported ${{ count: sortedCustomers.length }} customers to ${{ file: filename }}`,
    });
  };

  const paymentFilterLabel = (value: PaymentFilterValue) => {
    switch (value) {
      case "late":
        return gt`Overdue`;
      case "week":
        return gt`Due within 7 days`;
      case "clear":
        return gt`Paid up`;
      case "never":
        return gt`Never paid`;
      default:
        return gt`All payment states`;
    }
  };

  return (
    <div className="min-w-0 space-y-3">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border bg-card px-3 py-2">
          <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            <T>Customers</T>
          </p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums">
            {sortedCustomers.length === customers.length ? (
              customers.length
            ) : (
              <T>
                <Var>{sortedCustomers.length}</Var> / <Var>{customers.length}</Var>
              </T>
            )}
          </p>
        </div>
        <div className="rounded-lg border bg-card px-3 py-2">
          <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            <T>Active plans</T>
          </p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums">{totalActivePlanCount}</p>
          {mrrTotals.length > 0 ? (
            <p className="truncate text-2xs text-muted-foreground tabular-nums">
              <T>
                MRR <Var>{formatCurrencyTotals(mrrTotals)}</Var>
              </T>
            </p>
          ) : null}
        </div>
        <div className="rounded-lg border bg-card px-3 py-2">
          <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            <T>Total paid</T>
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold tabular-nums">
            {formatCurrencyTotals(paidTotals)}
          </p>
        </div>
        <div className="rounded-lg border bg-card px-3 py-2">
          <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            <T>Open / Overdue</T>
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold tabular-nums">
            {formatCurrencyTotals(openTotals)}
          </p>
          {lateTotals.length > 0 ? (
            <p className="truncate text-2xs font-medium text-destructive tabular-nums">
              <T>
                Overdue <Var>{formatCurrencyTotals(lateTotals)}</Var>
              </T>
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1">
          <Input
            size="sm"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={gt`Search name, contact, email, domain, tag, or notes…`}
          />
        </div>
        <div className="w-36">
          <Select
            value={statusFilter}
            onValueChange={(value) => {
              if (typeof value === "string") setStatusFilter(value);
            }}
          >
            <SelectTrigger size="sm">
              <SelectValue>
                {statusFilter === ALL_VALUE
                  ? gt`All statuses`
                  : resolveStatusLabel(messages, overview, statusFilter)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL_VALUE}>
                <T>All statuses</T>
              </SelectItem>
              {overview.statuses.map((status) => (
                <SelectItem key={status.id} value={status.id}>
                  {resolveStatusLabel(messages, overview, status.id)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {overview.tags.length > 0 ? (
          <div className="w-36">
            <Select
              value={tagFilter}
              onValueChange={(value) => {
                if (typeof value === "string") setTagFilter(value);
              }}
            >
              <SelectTrigger size="sm">
                <SelectValue>
                  {tagFilter === ALL_VALUE ? gt`All tags` : (tagMap.get(tagFilter) ?? tagFilter)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_VALUE}>
                  <T>All tags</T>
                </SelectItem>
                {overview.tags.map((tag) => (
                  <SelectItem key={tag.id} value={tag.id}>
                    {tag.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}
        <div className="w-36">
          <Select
            value={ownerFilter}
            onValueChange={(value) => {
              if (typeof value === "string") setOwnerFilter(value);
            }}
          >
            <SelectTrigger size="sm">
              <SelectValue>
                {ownerFilter === ALL_VALUE
                  ? gt`All owners`
                  : ownerFilter === UNASSIGNED_VALUE
                    ? gt`Unassigned`
                    : botName(ownerFilter)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL_VALUE}>
                <T>All owners</T>
              </SelectItem>
              <SelectItem value={UNASSIGNED_VALUE}>
                <T>Unassigned</T>
              </SelectItem>
              {bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="w-40">
          <Select
            value={paymentFilter}
            onValueChange={(value) => {
              if (
                value === "all" ||
                value === "late" ||
                value === "week" ||
                value === "clear" ||
                value === "never"
              ) {
                setPaymentFilter(value);
              }
            }}
          >
            <SelectTrigger size="sm">
              <SelectValue>{paymentFilterLabel(paymentFilter)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">
                <T>All payment states</T>
              </SelectItem>
              <SelectItem value="late">
                <T>Overdue</T>
              </SelectItem>
              <SelectItem value="week">
                <T>Due within 7 days</T>
              </SelectItem>
              <SelectItem value="clear">
                <T>Paid up</T>
              </SelectItem>
              <SelectItem value="never">
                <T>Never paid</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>
        {activeFilterCount > 0 ? (
          <Button size="xs" variant="ghost" onClick={clearFilters}>
            <XIcon className="size-3" aria-hidden />
            <T>Clear</T>
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={sortedCustomers.length === 0}
          onClick={handleExportCsv}
        >
          <DownloadIcon className="size-3" aria-hidden />
          <T>Export CSV</T>
        </Button>
      </div>

      {loading && customers.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          <T>Loading customers…</T>
        </div>
      ) : sortedCustomers.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          {customers.length === 0 ? (
            <T>No customers yet. Add your first customer or connect Stripe.</T>
          ) : (
            <T>No customers match the current filters.</T>
          )}
        </div>
      ) : (
        <div className="max-h-[34rem] overflow-y-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("name")}
                  >
                    <T>Customer</T>
                    {renderSortIcon("name")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("contact")}
                  >
                    <T>Contact</T>
                    {renderSortIcon("contact")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("status")}
                  >
                    <T>Status</T>
                    {renderSortIcon("status")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("plan")}
                  >
                    <T>Plans</T>
                    {renderSortIcon("plan")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("owner")}
                  >
                    <T>Owner</T>
                    {renderSortIcon("owner")}
                  </button>
                </TableHead>
                <TableHead className="text-right">
                  <button
                    type="button"
                    className="ml-auto inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("paid")}
                  >
                    <T>Paid</T>
                    {renderSortIcon("paid")}
                  </button>
                </TableHead>
                <TableHead className="text-right">
                  <button
                    type="button"
                    className="ml-auto inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("open")}
                  >
                    <T>Open</T>
                    {renderSortIcon("open")}
                  </button>
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium"
                    onClick={() => toggleSort("updated")}
                  >
                    <T>Updated</T>
                    {renderSortIcon("updated")}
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
              {sortedCustomers.map((customer) => {
                const isSelected = selectedCustomerId === customer.id;
                const status = statusMap.get(customer.statusId);
                const customerPlans = activePlans(customer, today);
                const visibleTags = customer.tagIds
                  .map((id) => tagMap.get(id))
                  .filter((label): label is string => label !== undefined);
                return (
                  <TableRow
                    key={customer.id}
                    data-state={isSelected ? "selected" : undefined}
                    className="cursor-pointer"
                    onClick={() => onSelectCustomer(customer)}
                  >
                    <TableCell>
                      <div className="min-w-36 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-foreground">{customer.name}</span>
                          {pendingCustomerIds.has(customer.id) ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <span className="inline-flex text-warning-foreground">
                                    <BotIcon className="size-3" aria-hidden />
                                  </span>
                                }
                              />
                              <TooltipPopup>
                                <T>Pending bot proposal</T>
                              </TooltipPopup>
                            </Tooltip>
                          ) : null}
                          {customer.source ? (
                            <Badge variant="outline" size="sm">
                              {customer.source}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
                          <span>#{customer.number}</span>
                          {customer.domain ? <span>· {customer.domain}</span> : null}
                          {visibleTags.slice(0, 2).map((tagLabel) => (
                            <Badge key={tagLabel} variant="secondary" size="sm">
                              {tagLabel}
                            </Badge>
                          ))}
                          {visibleTags.length > 2 ? <span>+{visibleTags.length - 2}</span> : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="max-w-44 truncate">
                        {customer.contactName || customer.contactEmail || "-"}
                      </div>
                      {customer.contactName && customer.contactEmail ? (
                        <div className="max-w-44 truncate text-2xs text-muted-foreground">
                          {customer.contactEmail}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={toneToBadgeVariant(status?.tone)} size="sm">
                        {resolveStatusLabel(messages, overview, customer.statusId)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {customerPlans.length === 0 ? (
                        <span className="text-muted-foreground">-</span>
                      ) : (
                        <div className="max-w-44 truncate">
                          {customerPlans[0]
                            ? `${customerPlans[0].name} · ${resolvePlanPrice(
                                messages,
                                customerPlans[0].amountMinor,
                                customerPlans[0].every,
                                customer.currency,
                              )}`
                            : null}
                          {customerPlans.length > 1 ? ` +${customerPlans.length - 1}` : ""}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="text-muted-foreground">
                        {botName(customer.ownerAgentId)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="font-medium tabular-nums">
                        {customer.paidMinor > 0
                          ? formatMoney(customer.paidMinor, customer.currency)
                          : "-"}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {customer.lateMinor > 0 ? (
                        <span className="font-medium text-destructive tabular-nums">
                          {formatMoney(customer.lateMinor, customer.currency)}
                        </span>
                      ) : customer.openMinor > 0 ? (
                        <span className="tabular-nums">
                          {formatMoney(customer.openMinor, customer.currency)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="text-muted-foreground tabular-nums">
                        {formatShortDate(localDateOf(customer.updatedAt))}
                      </span>
                    </TableCell>
                    <TableCell className="text-right" onClick={(event) => event.stopPropagation()}>
                      <div className="inline-flex items-center gap-0.5">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={!canManage}
                          aria-label={gt`Edit customer`}
                          onClick={() => onEditCustomer(customer)}
                        >
                          <PencilIcon className="size-3.5" aria-hidden />
                        </Button>
                        {!customer.source ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={!canManage}
                            aria-label={gt`Delete customer`}
                            onClick={() => onDeleteCustomer(customer)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                      </div>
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
