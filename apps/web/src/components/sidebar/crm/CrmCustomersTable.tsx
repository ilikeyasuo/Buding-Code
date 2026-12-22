import type { OpenBotBot, OpenBotCrmCustomer, OpenBotCrmOverview } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  BotIcon,
  Columns3Icon,
  DownloadIcon,
  FilterIcon,
  LockIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Menu, MenuPopup, MenuTrigger } from "../../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import {
  activePlans,
  type CrmChange,
  type CrmPrivateField,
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
import {
  resolveDueLabel,
  resolveMethodLabel,
  resolvePlanPrice,
  resolveStatusLabel,
} from "./crmLabels";

type CustomerSortKey =
  | "name"
  | "contact"
  | "status"
  | "plan"
  | "nextDue"
  | "owner"
  | "paid"
  | "open"
  | "late"
  | "lastPaid"
  | "method"
  | "tags"
  | "domain"
  | "phone"
  | "billingEmail"
  | "taxId"
  | "address"
  | "stripeCustomerId"
  | "notes"
  | "updated";

type CustomerColumnId =
  | "name"
  | "contact"
  | "status"
  | "plan"
  | "nextDue"
  | "owner"
  | "paid"
  | "open"
  | "late"
  | "lastPaid"
  | "method"
  | "tags"
  | "domain"
  | "phone"
  | "billingEmail"
  | "taxId"
  | "address"
  | "stripeCustomerId"
  | "notes"
  | "updated";

type PaymentFilterValue = "all" | "late" | "week" | "clear" | "never";

const ALL_VALUE = "__all__";
const UNASSIGNED_VALUE = "__unassigned__";

const DEFAULT_VISIBLE_COLUMNS: ReadonlyArray<CustomerColumnId> = [
  "name",
  "contact",
  "status",
  "plan",
  "nextDue",
  "owner",
  "paid",
  "open",
  "lastPaid",
  "updated",
];

const ALL_COLUMNS: ReadonlyArray<{
  readonly id: CustomerColumnId;
  readonly defaultWidth: number;
  readonly align?: "right";
  readonly privateField?: CrmPrivateField;
  readonly locked?: boolean;
}> = [
  { id: "name", defaultWidth: 210, locked: true },
  { id: "contact", defaultWidth: 185, privateField: "contactEmail" },
  { id: "status", defaultWidth: 115, privateField: "status" },
  { id: "plan", defaultWidth: 185, privateField: "plans" },
  { id: "nextDue", defaultWidth: 135, privateField: "dates" },
  { id: "owner", defaultWidth: 120, privateField: "owner" },
  { id: "paid", defaultWidth: 105, align: "right", privateField: "amounts" },
  { id: "open", defaultWidth: 105, align: "right", privateField: "amounts" },
  { id: "late", defaultWidth: 105, align: "right", privateField: "amounts" },
  { id: "lastPaid", defaultWidth: 115, privateField: "dates" },
  { id: "method", defaultWidth: 120, privateField: "method" },
  { id: "tags", defaultWidth: 170, privateField: "tags" },
  { id: "domain", defaultWidth: 165, privateField: "domain" },
  { id: "phone", defaultWidth: 140, privateField: "phone" },
  { id: "billingEmail", defaultWidth: 185, privateField: "billingEmail" },
  { id: "taxId", defaultWidth: 130, privateField: "taxId" },
  { id: "address", defaultWidth: 200, privateField: "address" },
  { id: "stripeCustomerId", defaultWidth: 170, privateField: "stripeCustomerId" },
  { id: "notes", defaultWidth: 200, privateField: "notes" },
  { id: "updated", defaultWidth: 110, privateField: "dates" },
];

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
  readonly onApplyChange?: (change: CrmChange) => Promise<unknown> | void;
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
  onApplyChange,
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
  const [visibleColumns, setVisibleColumns] =
    useState<ReadonlyArray<CustomerColumnId>>(DEFAULT_VISIBLE_COLUMNS);
  const [columnWidths, setColumnWidths] = useState<
    Readonly<Partial<Record<CustomerColumnId, number>>>
  >({});
  const [showColumnFilters, setShowColumnFilters] = useState(false);
  const [columnFilters, setColumnFilters] = useState<
    Readonly<Partial<Record<CustomerColumnId, string>>>
  >({});

  const pendingCustomerIds = new Set(
    overview.proposals.map((item) => item.customerId).filter((id): id is string => id !== null),
  );
  const privateFieldSet = new Set<string>(overview.privateFields);
  const tagMap = new Map(overview.tags.map((tag) => [tag.id, tag.label]));
  const statusIndexMap = new Map(overview.statuses.map((item, idx) => [item.id, idx]));
  const statusMap = new Map(overview.statuses.map((item) => [item.id, item]));
  const botName = (id: string | null) =>
    id ? (bots.find((bot) => bot.id === id)?.name ?? id) : gt`Unassigned`;

  const columnLabel = (id: CustomerColumnId): string => {
    switch (id) {
      case "name":
        return gt`Customer`;
      case "contact":
        return gt`Contact`;
      case "status":
        return gt`Status`;
      case "plan":
        return gt`Plans`;
      case "nextDue":
        return gt`Next due`;
      case "owner":
        return gt`Owner`;
      case "paid":
        return gt`Paid`;
      case "open":
        return gt`Open`;
      case "late":
        return gt`Overdue`;
      case "lastPaid":
        return gt`Last paid`;
      case "method":
        return gt`Method`;
      case "tags":
        return gt`Tags`;
      case "domain":
        return gt`Domain`;
      case "phone":
        return gt`Phone`;
      case "billingEmail":
        return gt`Billing email`;
      case "taxId":
        return gt`Tax ID`;
      case "address":
        return gt`Address`;
      case "stripeCustomerId":
        return gt`Stripe ID`;
      case "notes":
        return gt`Notes`;
      case "updated":
        return gt`Last activity`;
    }
  };

  const toggleColumnVisibility = (id: CustomerColumnId) => {
    if (id === "name") return;
    setVisibleColumns((current) =>
      current.includes(id)
        ? current.filter((col) => col !== id)
        : ALL_COLUMNS.map((col) => col.id).filter(
            (colId) => colId === id || current.includes(colId),
          ),
    );
  };

  const toggleColumnPrivate = (field: CrmPrivateField) => {
    if (!canManage || !onApplyChange) return;
    const isCurrentlyPrivate = privateFieldSet.has(field);
    const kept = overview.privateFields.filter(
      (entry): entry is CrmPrivateField => entry !== field,
    );
    const next = isCurrentlyPrivate ? kept : [...kept, field];
    void onApplyChange({ kind: "private-fields", fields: next });
  };

  const beginColumnResize = (
    event: React.PointerEvent<HTMLDivElement>,
    columnId: CustomerColumnId,
    defaultWidth: number,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = columnWidths[columnId] ?? defaultWidth;

    const onMove = (moveEvent: PointerEvent) => {
      const nextWidth = Math.max(80, Math.min(520, startWidth + (moveEvent.clientX - startX)));
      setColumnWidths((prev) => ({ ...prev, [columnId]: nextWidth }));
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const toggleSort = (key: CustomerSortKey) => {
    if (sortKey === key) {
      setSortDesc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortDesc(
        key === "paid" ||
          key === "open" ||
          key === "late" ||
          key === "plan" ||
          key === "lastPaid" ||
          key === "updated",
      );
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

  const columnTextValue = (customer: OpenBotCrmCustomer, col: CustomerColumnId): string => {
    switch (col) {
      case "name":
        return `${customer.name} #${customer.number} ${customer.domain}`;
      case "contact":
        return `${customer.contactName} ${customer.contactEmail}`;
      case "status":
        return resolveStatusLabel(messages, overview, customer.statusId);
      case "plan":
        return activePlans(customer, today)
          .map((plan) => plan.name)
          .join(" ");
      case "nextDue":
        return customer.nextDueOn ?? "";
      case "owner":
        return botName(customer.ownerAgentId);
      case "paid":
        return customer.paidMinor > 0 ? formatMoney(customer.paidMinor, customer.currency) : "";
      case "open":
        return customer.lateMinor > 0
          ? formatMoney(customer.lateMinor, customer.currency)
          : customer.openMinor > 0
            ? formatMoney(customer.openMinor, customer.currency)
            : "";
      case "late":
        return customer.lateMinor > 0 ? formatMoney(customer.lateMinor, customer.currency) : "";
      case "lastPaid":
        return customer.lastPaidAt ? localDateOf(customer.lastPaidAt) : "";
      case "method":
        return resolveMethodLabel(messages, customer.method);
      case "tags":
        return customer.tagIds.map((id) => tagMap.get(id) ?? "").join(" ");
      case "domain":
        return customer.domain;
      case "phone":
        return customer.phone;
      case "billingEmail":
        return customer.billingEmail;
      case "taxId":
        return customer.taxId;
      case "address":
        return customer.address;
      case "stripeCustomerId":
        return customer.stripeCustomerId;
      case "notes":
        return customer.notes;
      case "updated":
        return localDateOf(customer.updatedAt);
    }
  };

  const needle = search.trim().toLowerCase();
  const activeColumnFilterEntries = Object.entries(columnFilters).filter(
    ([, val]) => typeof val === "string" && val.trim().length > 0,
  ) as Array<[CustomerColumnId, string]>;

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

    for (const [colId, filterValue] of activeColumnFilterEntries) {
      if (
        !columnTextValue(customer, colId).toLowerCase().includes(filterValue.trim().toLowerCase())
      ) {
        return false;
      }
    }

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
      case "nextDue":
        return sign * (a.nextDueOn ?? "9999-12-31").localeCompare(b.nextDueOn ?? "9999-12-31");
      case "owner":
        return sign * botName(a.ownerAgentId).localeCompare(botName(b.ownerAgentId));
      case "paid":
        return sign * (a.paidMinor - b.paidMinor);
      case "open":
        return sign * (a.lateMinor - b.lateMinor || a.openMinor - b.openMinor);
      case "late":
        return sign * (a.lateMinor - b.lateMinor);
      case "lastPaid":
        return sign * (a.lastPaidAt ?? "").localeCompare(b.lastPaidAt ?? "");
      case "method":
        return (
          sign *
          resolveMethodLabel(messages, a.method).localeCompare(
            resolveMethodLabel(messages, b.method),
          )
        );
      case "tags": {
        const aTag = a.tagIds.map((id) => tagMap.get(id) ?? "").join(" ");
        const bTag = b.tagIds.map((id) => tagMap.get(id) ?? "").join(" ");
        return sign * aTag.localeCompare(bTag);
      }
      case "domain":
        return sign * a.domain.localeCompare(b.domain);
      case "phone":
        return sign * a.phone.localeCompare(b.phone);
      case "billingEmail":
        return sign * a.billingEmail.localeCompare(b.billingEmail);
      case "taxId":
        return sign * a.taxId.localeCompare(b.taxId);
      case "address":
        return sign * a.address.localeCompare(b.address);
      case "stripeCustomerId":
        return sign * a.stripeCustomerId.localeCompare(b.stripeCustomerId);
      case "notes":
        return sign * a.notes.localeCompare(b.notes);
      case "updated":
        return sign * a.updatedAt.localeCompare(b.updatedAt);
    }
  });

  const activeFilterCount =
    (statusFilter !== ALL_VALUE ? 1 : 0) +
    (tagFilter !== ALL_VALUE ? 1 : 0) +
    (ownerFilter !== ALL_VALUE ? 1 : 0) +
    (paymentFilter !== "all" ? 1 : 0) +
    (needle.length > 0 ? 1 : 0) +
    activeColumnFilterEntries.length;

  const clearFilters = () => {
    setSearch("");
    setStatusFilter(ALL_VALUE);
    setTagFilter(ALL_VALUE);
    setOwnerFilter(ALL_VALUE);
    setPaymentFilter("all");
    setColumnFilters({});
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
  const dueThisWeekCount = sortedCustomers.filter((customer) => {
    if (!customer.nextDueOn) return false;
    const diff = daysBetween(today, customer.nextDueOn);
    return diff >= 0 && diff <= 7;
  }).length;
  const leadCount = sortedCustomers.filter((customer) => customer.statusId === "lead").length;
  const lateCustomerCount = sortedCustomers.filter((customer) => customer.lateMinor > 0).length;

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

  const shownColumns = ALL_COLUMNS.filter((col) => visibleColumns.includes(col.id));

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
        <Button
          size="xs"
          variant={
            showColumnFilters || activeColumnFilterEntries.length > 0 ? "secondary" : "outline"
          }
          aria-pressed={showColumnFilters}
          onClick={() => setShowColumnFilters((open) => !open)}
        >
          <FilterIcon className="size-3" aria-hidden />
          <T>Column filters</T>
        </Button>
        <Menu>
          <MenuTrigger
            render={
              <Button size="xs" variant="outline">
                <Columns3Icon className="size-3" aria-hidden />
                <T>Columns</T>
              </Button>
            }
          />
          <MenuPopup align="end" className="w-56">
            <div className="space-y-1 p-1.5">
              {ALL_COLUMNS.map((col) => {
                const checked = visibleColumns.includes(col.id);
                const isPrivate =
                  col.privateField !== undefined && privateFieldSet.has(col.privateField);
                return (
                  <label
                    key={col.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-muted/60"
                  >
                    <span className="flex items-center gap-2">
                      <Checkbox
                        checked={checked}
                        disabled={col.locked}
                        onCheckedChange={() => toggleColumnVisibility(col.id)}
                      />
                      <span>{columnLabel(col.id)}</span>
                    </span>
                    {isPrivate ? (
                      <LockIcon className="size-3 text-muted-foreground" aria-hidden />
                    ) : null}
                  </label>
                );
              })}
            </div>
          </MenuPopup>
        </Menu>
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
        <div className="max-h-[34rem] overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                {shownColumns.map((col) => {
                  const width = columnWidths[col.id] ?? col.defaultWidth;
                  const isPrivate =
                    col.privateField !== undefined && privateFieldSet.has(col.privateField);
                  return (
                    <TableHead
                      key={col.id}
                      style={{ width: `${width}px`, minWidth: `${Math.min(width, 90)}px` }}
                      className={`relative select-none ${col.align === "right" ? "text-right" : ""}`}
                    >
                      <div
                        className={`flex items-center gap-1 ${col.align === "right" ? "justify-end" : ""}`}
                      >
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 font-medium"
                          onClick={() => toggleSort(col.id)}
                        >
                          <span>{columnLabel(col.id)}</span>
                          {renderSortIcon(col.id)}
                        </button>
                        {col.privateField ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  disabled={!canManage || !onApplyChange}
                                  aria-label={
                                    isPrivate
                                      ? gt`${{ field: columnLabel(col.id) }} is hidden from bots (click to unlock)`
                                      : gt`Mark ${{ field: columnLabel(col.id) }} private from bots`
                                  }
                                  onClick={() =>
                                    col.privateField && toggleColumnPrivate(col.privateField)
                                  }
                                  className={`inline-flex rounded p-0.5 transition-opacity ${
                                    isPrivate
                                      ? "text-warning-foreground opacity-100"
                                      : "text-muted-foreground/40 opacity-60 hover:opacity-100"
                                  }`}
                                >
                                  <LockIcon className="size-3" aria-hidden />
                                </button>
                              }
                            />
                            <TooltipPopup>
                              {isPrivate ? (
                                <T>Private field (hidden from bots)</T>
                              ) : (
                                <T>Visible to allowed bots. Click to mark private.</T>
                              )}
                            </TooltipPopup>
                          </Tooltip>
                        ) : null}
                      </div>
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={gt`Resize ${{ column: columnLabel(col.id) }} column`}
                        onPointerDown={(event) =>
                          beginColumnResize(event, col.id, col.defaultWidth)
                        }
                        className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize hover:bg-primary/40"
                      />
                    </TableHead>
                  );
                })}
                <TableHead className="w-20 text-right">
                  <span className="sr-only">
                    <T>Actions</T>
                  </span>
                </TableHead>
              </TableRow>
              {showColumnFilters ? (
                <TableRow>
                  {shownColumns.map((col) => (
                    <TableHead key={`filter:${col.id}`}>
                      <div className="py-1">
                        <Input
                          size="sm"
                          aria-label={gt`Filter ${{ column: columnLabel(col.id) }}`}
                          placeholder={gt`Filter…`}
                          value={columnFilters[col.id] ?? ""}
                          onChange={(event) =>
                            setColumnFilters((prev) => ({
                              ...prev,
                              [col.id]: event.target.value,
                            }))
                          }
                        />
                      </div>
                    </TableHead>
                  ))}
                  <TableHead />
                </TableRow>
              ) : null}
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
                    {shownColumns.map((col) => {
                      if (col.id === "name") {
                        return (
                          <TableCell key={col.id}>
                            <div className="min-w-32 space-y-0.5">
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
                                {visibleTags.length > 2 ? (
                                  <span>+{visibleTags.length - 2}</span>
                                ) : null}
                              </div>
                            </div>
                          </TableCell>
                        );
                      }
                      if (col.id === "contact") {
                        return (
                          <TableCell key={col.id}>
                            <div className="max-w-44 truncate">
                              {customer.contactName || customer.contactEmail || ""}
                            </div>
                            {customer.contactName && customer.contactEmail ? (
                              <div className="max-w-44 truncate text-2xs text-muted-foreground">
                                {customer.contactEmail}
                              </div>
                            ) : null}
                          </TableCell>
                        );
                      }
                      if (col.id === "status") {
                        return (
                          <TableCell key={col.id}>
                            <Badge variant={toneToBadgeVariant(status?.tone)} size="sm">
                              {resolveStatusLabel(messages, overview, customer.statusId)}
                            </Badge>
                          </TableCell>
                        );
                      }
                      if (col.id === "plan") {
                        return (
                          <TableCell key={col.id}>
                            {customerPlans.length === 0 ? null : (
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
                        );
                      }
                      if (col.id === "nextDue") {
                        const isOverdue =
                          customer.nextDueOn !== null && daysBetween(today, customer.nextDueOn) < 0;
                        return (
                          <TableCell key={col.id}>
                            {customer.nextDueOn ? (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <span
                                      className={
                                        isOverdue
                                          ? "font-medium text-destructive tabular-nums"
                                          : "text-muted-foreground tabular-nums"
                                      }
                                    >
                                      {resolveDueLabel(messages, customer.nextDueOn, today)}
                                    </span>
                                  }
                                />
                                <TooltipPopup>{formatShortDate(customer.nextDueOn)}</TooltipPopup>
                              </Tooltip>
                            ) : null}
                          </TableCell>
                        );
                      }
                      if (col.id === "owner") {
                        return (
                          <TableCell key={col.id}>
                            <span className="text-muted-foreground">
                              {botName(customer.ownerAgentId)}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "paid") {
                        return (
                          <TableCell key={col.id} className="text-right">
                            <span className="font-medium tabular-nums">
                              {customer.paidMinor > 0
                                ? formatMoney(customer.paidMinor, customer.currency)
                                : ""}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "open") {
                        return (
                          <TableCell key={col.id} className="text-right">
                            {customer.lateMinor > 0 ? (
                              <span className="font-medium text-destructive tabular-nums">
                                {formatMoney(customer.lateMinor, customer.currency)}
                              </span>
                            ) : customer.openMinor > 0 ? (
                              <span className="tabular-nums">
                                {formatMoney(customer.openMinor, customer.currency)}
                              </span>
                            ) : null}
                          </TableCell>
                        );
                      }
                      if (col.id === "late") {
                        return (
                          <TableCell key={col.id} className="text-right">
                            {customer.lateMinor > 0 ? (
                              <span className="font-medium text-destructive tabular-nums">
                                {formatMoney(customer.lateMinor, customer.currency)}
                              </span>
                            ) : null}
                          </TableCell>
                        );
                      }
                      if (col.id === "lastPaid") {
                        return (
                          <TableCell key={col.id}>
                            <span className="text-muted-foreground tabular-nums">
                              {customer.lastPaidAt
                                ? formatShortDate(localDateOf(customer.lastPaidAt))
                                : ""}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "method") {
                        return (
                          <TableCell key={col.id}>
                            <span className="text-muted-foreground">
                              {customer.method ? resolveMethodLabel(messages, customer.method) : ""}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "tags") {
                        return (
                          <TableCell key={col.id}>
                            <div className="flex flex-wrap items-center gap-1">
                              {visibleTags.map((tagLabel) => (
                                <Badge key={tagLabel} variant="secondary" size="sm">
                                  {tagLabel}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                        );
                      }
                      if (col.id === "domain") {
                        return (
                          <TableCell key={col.id}>
                            <span className="truncate text-muted-foreground">
                              {customer.domain}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "phone") {
                        return (
                          <TableCell key={col.id}>
                            <span className="truncate text-muted-foreground">{customer.phone}</span>
                          </TableCell>
                        );
                      }
                      if (col.id === "billingEmail") {
                        return (
                          <TableCell key={col.id}>
                            <span className="truncate text-muted-foreground">
                              {customer.billingEmail}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "taxId") {
                        return (
                          <TableCell key={col.id}>
                            <span className="font-mono text-xs text-muted-foreground">
                              {customer.taxId}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "address") {
                        return (
                          <TableCell key={col.id}>
                            <span className="max-w-52 truncate text-muted-foreground">
                              {customer.address}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "stripeCustomerId") {
                        return (
                          <TableCell key={col.id}>
                            <span className="font-mono text-xs text-muted-foreground">
                              {customer.stripeCustomerId}
                            </span>
                          </TableCell>
                        );
                      }
                      if (col.id === "notes") {
                        return (
                          <TableCell key={col.id}>
                            <span className="line-clamp-2 max-w-52 text-xs text-muted-foreground">
                              {customer.notes}
                            </span>
                          </TableCell>
                        );
                      }
                      return (
                        <TableCell key={col.id}>
                          <span className="text-muted-foreground tabular-nums">
                            {formatShortDate(localDateOf(customer.updatedAt))}
                          </span>
                        </TableCell>
                      );
                    })}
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
            <tfoot className="border-t bg-muted/35 font-medium">
              <TableRow>
                {shownColumns.map((col) => {
                  if (col.id === "name") {
                    return (
                      <TableCell key={col.id}>
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>Count</T>
                          </span>{" "}
                          <span>{sortedCustomers.length}</span>
                        </span>
                      </TableCell>
                    );
                  }
                  if (col.id === "nextDue") {
                    return (
                      <TableCell key={col.id}>
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>This week</T>
                          </span>{" "}
                          <span>{dueThisWeekCount}</span>
                        </span>
                      </TableCell>
                    );
                  }
                  if (col.id === "status") {
                    return (
                      <TableCell key={col.id}>
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>Leads</T>
                          </span>{" "}
                          <span>{leadCount}</span>
                        </span>
                      </TableCell>
                    );
                  }
                  if (col.id === "plan") {
                    return (
                      <TableCell key={col.id}>
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>Per month</T>
                          </span>{" "}
                          <span>{formatCurrencyTotals(mrrTotals)}</span>
                        </span>
                      </TableCell>
                    );
                  }
                  if (col.id === "paid") {
                    return (
                      <TableCell key={col.id} className="text-right">
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>Sum</T>
                          </span>{" "}
                          <span>{formatCurrencyTotals(paidTotals)}</span>
                        </span>
                      </TableCell>
                    );
                  }
                  if (col.id === "open") {
                    return (
                      <TableCell key={col.id} className="text-right">
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>Sum</T>
                          </span>{" "}
                          <span>{formatCurrencyTotals(openTotals)}</span>
                        </span>
                      </TableCell>
                    );
                  }
                  if (col.id === "late") {
                    return (
                      <TableCell key={col.id} className="text-right">
                        <span className="tabular-nums">
                          <span className="text-2xs uppercase text-muted-foreground">
                            <T>Late</T>
                          </span>{" "}
                          <span className={lateCustomerCount > 0 ? "text-destructive" : ""}>
                            {lateCustomerCount}
                          </span>
                        </span>
                      </TableCell>
                    );
                  }
                  return <TableCell key={col.id} />;
                })}
                <TableCell />
              </TableRow>
            </tfoot>
          </Table>
        </div>
      )}
    </div>
  );
}
