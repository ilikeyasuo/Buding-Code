import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmCustomer,
  OpenBotCrmMethod,
  OpenBotCrmOverview,
} from "@t3tools/contracts/openbotCrm";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  BotIcon,
  Columns3Icon,
  DownloadIcon,
  FilterIcon,
  LinkIcon,
  LockIcon,
  MergeIcon,
  PencilIcon,
  SheetIcon,
  TableIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { toastManager } from "../../ui/toast";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { CrmColumnsMenu, CrmSheet } from "./CrmSheet";
import {
  activePlans,
  CRM_METHODS,
  type CrmChange,
  type CrmPrivateField,
  type CrmTextField,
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
import {
  filterCount,
  filterRows,
  majorUnits,
  moveColumn,
  orderColumns,
  placeColumn,
  readCustomerSheetState,
  saveCustomerSheetState,
  type SheetColumn,
  type SheetRange,
  type SheetState,
  sortRows,
  visibleColumns as getVisibleSheetColumns,
} from "./crmSheetModel";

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
  readonly duplicateGroupCount?: number;
  readonly onSelectCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onEditCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onDeleteCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onApplyChange?: (change: CrmChange) => Promise<unknown> | void;
  readonly onOpenDuplicates?: () => void;
  readonly onMergeSelected?: (customerIds: readonly string[]) => void;
}

function InlineEditableTextCell({
  value,
  placeholder,
  disabled,
  multiline = false,
  mono = false,
  icon = null,
  onCommit,
}: {
  readonly value: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly multiline?: boolean;
  readonly mono?: boolean;
  readonly icon?: React.ReactNode;
  readonly onCommit: (nextValue: string) => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  if (editing) {
    const finish = () => {
      setEditing(false);
      const trimmed = draft.trim();
      if (trimmed !== value) {
        onCommit(trimmed);
      }
    };
    return (
      <div data-sheet-interactive onClick={(event) => event.stopPropagation()}>
        <Input
          size="sm"
          autoFocus
          value={draft}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={finish}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              finish();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraft(value);
              setEditing(false);
            }
          }}
        />
      </div>
    );
  }

  return (
    <div
      data-sheet-interactive={!disabled ? "" : undefined}
      onDoubleClick={(event) => {
        if (disabled) return;
        event.stopPropagation();
        setDraft(value);
        setEditing(true);
      }}
      className="group/cell flex min-h-6 items-center justify-between gap-1"
    >
      <span
        className={
          multiline
            ? "line-clamp-2 max-w-60 text-muted-foreground"
            : mono
              ? "truncate font-mono text-2xs text-muted-foreground"
              : "flex min-w-0 items-center gap-1 truncate text-muted-foreground"
        }
      >
        {icon}
        <span className="truncate">{value || ""}</span>
      </span>
      {!disabled ? (
        <span className="opacity-0 transition-opacity group-hover/cell:opacity-100 focus-within:opacity-100">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Edit inline`}
            onClick={(event) => {
              event.stopPropagation();
              setDraft(value);
              setEditing(true);
            }}
          >
            <PencilIcon className="size-2.5" aria-hidden="true" />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

interface CustomerSheetCellContext {
  readonly overview: OpenBotCrmOverview;
  readonly bots: readonly OpenBotBot[];
  readonly today: string;
  readonly canManage: boolean;
  readonly hasApplyChange: boolean;
  readonly pendingCustomerIds: ReadonlySet<string>;
  readonly tagMap: ReadonlyMap<string, string>;
  readonly statusMap: ReadonlyMap<string, OpenBotCrmOverview["statuses"][number]>;
  readonly botName: (id: string | null) => string;
  readonly onSelectCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onEditCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onDeleteCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onInlineText: (customer: OpenBotCrmCustomer, field: CrmTextField, next: string) => void;
  readonly onInlineStatus: (customer: OpenBotCrmCustomer, statusId: string) => void;
  readonly onInlineOwner: (customer: OpenBotCrmCustomer, ownerAgentId: string | null) => void;
  readonly onInlineMethod: (customer: OpenBotCrmCustomer, method: OpenBotCrmMethod | null) => void;
}

function CustomerSheetCell({
  row,
  columnId,
  context,
}: {
  readonly row: OpenBotCrmCustomer;
  readonly columnId: string;
  readonly context: CustomerSheetCellContext;
}) {
  const gt = useGT();
  const messages = useMessages();
  const editable = context.canManage && context.hasApplyChange;

  switch (columnId) {
    case "name":
      return (
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              context.onSelectCustomer(row);
            }}
            className="truncate text-left font-medium text-foreground hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {row.name}
          </button>
          <span className="shrink-0 text-2xs text-muted-foreground">#{row.number}</span>
          {context.pendingCustomerIds.has(row.id) ? (
            <BotIcon className="size-3 shrink-0 text-warning-foreground" aria-hidden="true" />
          ) : null}
          {row.source ? (
            <Badge variant="outline" size="sm">
              {row.source}
            </Badge>
          ) : null}
        </div>
      );
    case "status": {
      const status = context.statusMap.get(row.statusId);
      const label = resolveStatusLabel(messages, context.overview, row.statusId);
      if (!editable) {
        return (
          <Badge variant={toneToBadgeVariant(status?.tone)} size="sm">
            {label}
          </Badge>
        );
      }
      return (
        <div data-sheet-interactive onClick={(event) => event.stopPropagation()}>
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Change status for ${{ name: row.name }}`}
                  className="inline-flex rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                >
                  <Badge variant={toneToBadgeVariant(status?.tone)} size="sm">
                    {label}
                  </Badge>
                </button>
              }
            />
            <MenuPopup align="start">
              {context.overview.statuses.map((option) => (
                <MenuItem key={option.id} onClick={() => context.onInlineStatus(row, option.id)}>
                  {resolveStatusLabel(messages, context.overview, option.id)}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>
      );
    }
    case "nextDue": {
      if (!row.nextDueOn) return null;
      const isOverdue = daysBetween(context.today, row.nextDueOn) < 0;
      return (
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
                {resolveDueLabel(messages, row.nextDueOn, context.today)}
              </span>
            }
          />
          <TooltipPopup>{formatShortDate(row.nextDueOn)}</TooltipPopup>
        </Tooltip>
      );
    }
    case "paid":
      return row.paidMinor > 0 ? formatMoney(row.paidMinor, row.currency) : null;
    case "open":
      return row.openMinor > 0 ? (
        <span className={row.lateMinor > 0 ? "font-medium text-destructive" : ""}>
          {formatMoney(row.openMinor, row.currency)}
        </span>
      ) : null;
    case "late":
      return row.lateMinor > 0 ? (
        <span className="font-medium text-destructive">
          {formatMoney(row.lateMinor, row.currency)}
        </span>
      ) : null;
    case "plan": {
      const plans = activePlans(row, context.today);
      if (plans.length === 0) return null;
      return (
        <span className="truncate text-foreground">
          {plans
            .map(
              (item) =>
                `${item.name} (${resolvePlanPrice(messages, item.amountMinor, item.every, row.currency)})`,
            )
            .join(", ")}
        </span>
      );
    }
    case "method": {
      const label = row.method ? resolveMethodLabel(messages, row.method) : "";
      if (!editable) {
        return <span className="text-muted-foreground">{label}</span>;
      }
      return (
        <div data-sheet-interactive onClick={(event) => event.stopPropagation()}>
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Change payment method for ${{ name: row.name }}`}
                  className="min-h-6 w-full truncate rounded px-1 text-left text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                >
                  {label || "-"}
                </button>
              }
            />
            <MenuPopup align="start">
              <MenuItem onClick={() => context.onInlineMethod(row, null)}>
                <T>None</T>
              </MenuItem>
              {CRM_METHODS.map((method) => (
                <MenuItem key={method} onClick={() => context.onInlineMethod(row, method)}>
                  {resolveMethodLabel(messages, method)}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>
      );
    }
    case "tags":
      return (
        <div className="flex flex-wrap items-center gap-1">
          {row.tagIds.map((id) => {
            const tagLabel = context.tagMap.get(id);
            return tagLabel ? (
              <Badge key={id} variant="secondary" size="sm">
                {tagLabel}
              </Badge>
            ) : null;
          })}
        </div>
      );
    case "owner": {
      const label = context.botName(row.ownerAgentId);
      if (!editable) {
        return <span className="truncate text-muted-foreground">{label}</span>;
      }
      return (
        <div data-sheet-interactive onClick={(event) => event.stopPropagation()}>
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Change owner bot for ${{ name: row.name }}`}
                  className="min-h-6 w-full truncate rounded px-1 text-left text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                >
                  {label}
                </button>
              }
            />
            <MenuPopup align="start">
              <MenuItem onClick={() => context.onInlineOwner(row, null)}>
                <T>Unassigned</T>
              </MenuItem>
              {context.bots.map((bot) => (
                <MenuItem key={bot.id} onClick={() => context.onInlineOwner(row, bot.id)}>
                  {bot.name}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>
      );
    }
    case "lastPaid":
      return row.lastPaidAt ? (
        <span className="text-muted-foreground tabular-nums">
          {formatShortDate(localDateOf(row.lastPaidAt))}
        </span>
      ) : null;
    case "contactName":
      return (
        <InlineEditableTextCell
          value={row.contactName}
          placeholder={gt`Contact name`}
          disabled={!editable}
          onCommit={(next) => context.onInlineText(row, "contactName", next)}
        />
      );
    case "contactEmail":
      return (
        <InlineEditableTextCell
          value={row.contactEmail}
          placeholder={gt`Contact email`}
          disabled={!editable}
          onCommit={(next) => context.onInlineText(row, "contactEmail", next)}
        />
      );
    case "domain":
      return (
        <InlineEditableTextCell
          value={row.domain}
          placeholder={gt`Domain`}
          disabled={!editable}
          icon={
            row.domain ? (
              <LinkIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : null
          }
          onCommit={(next) => context.onInlineText(row, "domain", next)}
        />
      );
    case "phone":
      return (
        <InlineEditableTextCell
          value={row.phone}
          placeholder={gt`Phone`}
          disabled={!editable}
          onCommit={(next) => context.onInlineText(row, "phone", next)}
        />
      );
    case "billingEmail":
      return (
        <InlineEditableTextCell
          value={row.billingEmail}
          placeholder={gt`Billing email`}
          disabled={!editable}
          onCommit={(next) => context.onInlineText(row, "billingEmail", next)}
        />
      );
    case "taxId":
      return (
        <InlineEditableTextCell
          value={row.taxId}
          placeholder={gt`Tax ID`}
          disabled={!editable}
          mono
          onCommit={(next) => context.onInlineText(row, "taxId", next)}
        />
      );
    case "address":
      return (
        <InlineEditableTextCell
          value={row.address}
          placeholder={gt`Address`}
          disabled={!editable}
          onCommit={(next) => context.onInlineText(row, "address", next)}
        />
      );
    case "stripeCustomerId":
      return (
        <InlineEditableTextCell
          value={row.stripeCustomerId}
          placeholder={gt`Stripe customer ID`}
          disabled={!editable || row.source !== null}
          mono
          onCommit={(next) => context.onInlineText(row, "stripeCustomerId", next)}
        />
      );
    case "notes":
      return (
        <InlineEditableTextCell
          value={row.notes}
          placeholder={gt`Notes`}
          disabled={!editable}
          multiline
          onCommit={(next) => context.onInlineText(row, "notes", next)}
        />
      );
    default:
      return null;
  }
}

function CustomerSheetAction({
  row,
  context,
}: {
  readonly row: OpenBotCrmCustomer;
  readonly context: CustomerSheetCellContext;
}) {
  const gt = useGT();
  return (
    <div
      data-sheet-interactive
      className="inline-flex items-center gap-0.5"
      onClick={(event) => event.stopPropagation()}
    >
      <Button
        size="icon-xs"
        variant="ghost"
        disabled={!context.canManage}
        aria-label={gt`Edit customer`}
        onClick={() => context.onEditCustomer(row)}
      >
        <PencilIcon className="size-3.5" aria-hidden />
      </Button>
      {!row.source ? (
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={!context.canManage}
          aria-label={gt`Delete customer`}
          onClick={() => context.onDeleteCustomer(row)}
        >
          <Trash2Icon className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

export function CrmCustomersTable({
  overview,
  customers,
  bots,
  loading,
  canManage,
  selectedCustomerId,
  duplicateGroupCount = 0,
  onSelectCustomer,
  onEditCustomer,
  onDeleteCustomer,
  onApplyChange,
  onOpenDuplicates,
  onMergeSelected,
}: CrmCustomersTableProps) {
  const gt = useGT();
  const messages = useMessages();
  const today = todayIso();

  const [viewMode, setViewMode] = useState<"sheet" | "table">("sheet");
  const [sheetState, setSheetState] = useState<SheetState>(readCustomerSheetState);
  const [pickedIds, setPickedIds] = useState<readonly string[]>([]);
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

  const updateSheetState = (updater: (current: SheetState) => SheetState) => {
    setSheetState((current) => {
      const next = updater(current);
      saveCustomerSheetState(next);
      return next;
    });
  };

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

  const handleExportCsv = (rowsToExport: readonly OpenBotCrmCustomer[] = sortedCustomers) => {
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
    const rows = rowsToExport.map((customer) => {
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
      title: gt`Exported ${{ count: rowsToExport.length }} customers to ${{ file: filename }}`,
    });
  };

  const applyInlineTextField = (
    customer: OpenBotCrmCustomer,
    field: CrmTextField,
    nextValue: string,
  ) => {
    if (!canManage || !onApplyChange) return;
    if (field === "name" && nextValue.trim().length === 0) return;
    void onApplyChange({
      kind: "customer-update",
      customerId: customer.id,
      patch: { [field]: nextValue },
      baseRevision: customer.revision,
    });
  };

  const applyInlineStatus = (customer: OpenBotCrmCustomer, statusId: string) => {
    if (!canManage || !onApplyChange || customer.statusId === statusId) return;
    void onApplyChange({
      kind: "customer-update",
      customerId: customer.id,
      patch: { statusId },
      baseRevision: customer.revision,
    });
  };

  const applyInlineOwner = (customer: OpenBotCrmCustomer, ownerAgentId: string | null) => {
    if (!canManage || !onApplyChange || customer.ownerAgentId === ownerAgentId) return;
    void onApplyChange({
      kind: "customer-update",
      customerId: customer.id,
      patch: { ownerAgentId },
      baseRevision: customer.revision,
    });
  };

  const applyInlineMethod = (customer: OpenBotCrmCustomer, method: OpenBotCrmMethod | null) => {
    if (!canManage || !onApplyChange || customer.method === method) return;
    void onApplyChange({
      kind: "customer-update",
      customerId: customer.id,
      patch: { method },
      baseRevision: customer.revision,
    });
  };

  const formatSheetSums = (
    rows: readonly OpenBotCrmCustomer[],
    getMinor: (customer: OpenBotCrmCustomer) => number,
  ) => {
    const totals = totalsByCurrency(rows, getMinor, (customer) => customer.currency);
    return totals.length > 0 ? totals.map((item) => formatMoney(item.minor, item.currency)) : ["–"];
  };

  const sheetColumns: readonly SheetColumn<OpenBotCrmCustomer>[] = [
    {
      id: "name",
      field: "name",
      label: gt`Customer`,
      width: 220,
      sort: { kind: "text", value: (row) => row.name },
      text: (row) => `${row.name} #${row.number}`,
      total: (rows) => ({ label: gt`Count`, lines: [String(rows.length)] }),
    },
    {
      id: "status",
      field: "status",
      label: gt`Status`,
      width: 135,
      sort: { kind: "number", value: (row) => statusIndexMap.get(row.statusId) ?? 999 },
      text: (row) => resolveStatusLabel(messages, overview, row.statusId),
      total: (rows) => ({
        label: gt`Leads`,
        lines: [String(rows.filter((row) => row.statusId === "lead").length)],
      }),
    },
    {
      id: "nextDue",
      field: "dates",
      label: gt`Next due`,
      width: 135,
      sort: { kind: "date", value: (row) => row.nextDueOn },
      filter: "none",
      text: (row) => row.nextDueOn ?? "",
      total: (rows) => ({
        label: gt`This week`,
        lines: [
          String(
            rows.filter((row) => {
              if (!row.nextDueOn) return false;
              const diff = daysBetween(today, row.nextDueOn);
              return diff >= 0 && diff <= 7;
            }).length,
          ),
        ],
      }),
    },
    {
      id: "paid",
      field: "amounts",
      label: gt`Paid`,
      width: 115,
      numeric: true,
      sort: { kind: "number", value: (row) => row.paidMinor || null },
      filter: { range: (row) => majorUnits(row.paidMinor, row.currency) },
      text: (row) => (row.paidMinor > 0 ? formatMoney(row.paidMinor, row.currency) : ""),
      total: (rows) => ({ label: gt`Sum`, lines: formatSheetSums(rows, (row) => row.paidMinor) }),
    },
    {
      id: "open",
      field: "amounts",
      label: gt`Open`,
      width: 115,
      numeric: true,
      sort: { kind: "number", value: (row) => row.openMinor || null },
      filter: { range: (row) => majorUnits(row.openMinor, row.currency) },
      text: (row) => (row.openMinor > 0 ? formatMoney(row.openMinor, row.currency) : ""),
      total: (rows) => ({ label: gt`Sum`, lines: formatSheetSums(rows, (row) => row.openMinor) }),
    },
    {
      id: "late",
      field: "amounts",
      label: gt`Overdue`,
      width: 115,
      numeric: true,
      sort: { kind: "number", value: (row) => row.lateMinor || null },
      filter: { range: (row) => majorUnits(row.lateMinor, row.currency) },
      text: (row) => (row.lateMinor > 0 ? formatMoney(row.lateMinor, row.currency) : ""),
      total: (rows) => ({
        label: gt`Late`,
        lines: [String(rows.filter((row) => row.lateMinor > 0).length)],
      }),
    },
    {
      id: "plan",
      field: "plans",
      label: gt`Plans`,
      width: 210,
      sort: { kind: "number", value: (row) => planMrr(row) || null },
      text: (row) =>
        activePlans(row, today)
          .map((item) => item.name)
          .join(", "),
      total: (rows) => ({
        label: gt`Per month`,
        lines: formatSheetSums(rows, planMrr),
      }),
    },
    {
      id: "method",
      field: "method",
      label: gt`Method`,
      width: 130,
      sort: {
        kind: "text",
        value: (row) => (row.method ? resolveMethodLabel(messages, row.method) : null),
      },
      text: (row) => (row.method ? resolveMethodLabel(messages, row.method) : ""),
    },
    {
      id: "tags",
      field: "tags",
      label: gt`Tags`,
      width: 180,
      sort: { kind: "text", value: (row) => tagMap.get(row.tagIds[0] ?? "") ?? null },
      text: (row) => row.tagIds.map((id) => tagMap.get(id) ?? "").join("; "),
    },
    {
      id: "owner",
      field: "owner",
      label: gt`Owner`,
      width: 145,
      sort: { kind: "text", value: (row) => botName(row.ownerAgentId) },
      text: (row) => botName(row.ownerAgentId),
    },
    {
      id: "lastPaid",
      field: "dates",
      label: gt`Last paid`,
      width: 115,
      sort: { kind: "date", value: (row) => (row.lastPaidAt ? localDateOf(row.lastPaidAt) : null) },
      filter: "none",
      text: (row) => (row.lastPaidAt ? localDateOf(row.lastPaidAt) : ""),
    },
    {
      id: "contactName",
      field: "contactName",
      label: gt`Contact name`,
      width: 165,
      sort: { kind: "text", value: (row) => row.contactName || null },
      text: (row) => row.contactName,
    },
    {
      id: "contactEmail",
      field: "contactEmail",
      label: gt`Contact email`,
      width: 205,
      sort: { kind: "text", value: (row) => row.contactEmail || null },
      text: (row) => row.contactEmail,
    },
    {
      id: "domain",
      field: "domain",
      label: gt`Domain`,
      width: 175,
      sort: { kind: "text", value: (row) => row.domain || null },
      text: (row) => row.domain,
    },
    {
      id: "phone",
      field: "phone",
      label: gt`Phone`,
      width: 145,
      sort: { kind: "text", value: (row) => row.phone || null },
      text: (row) => row.phone,
    },
    {
      id: "billingEmail",
      field: "billingEmail",
      label: gt`Billing email`,
      width: 205,
      sort: { kind: "text", value: (row) => row.billingEmail || null },
      text: (row) => row.billingEmail,
    },
    {
      id: "taxId",
      field: "taxId",
      label: gt`Tax ID`,
      width: 140,
      sort: { kind: "text", value: (row) => row.taxId || null },
      text: (row) => row.taxId,
    },
    {
      id: "address",
      field: "address",
      label: gt`Address`,
      width: 220,
      sort: { kind: "text", value: (row) => row.address || null },
      text: (row) => row.address,
    },
    {
      id: "stripeCustomerId",
      field: "stripeCustomerId",
      label: gt`Stripe ID`,
      width: 180,
      sort: { kind: "text", value: (row) => row.stripeCustomerId || null },
      text: (row) => row.stripeCustomerId,
    },
    {
      id: "notes",
      field: "notes",
      label: gt`Notes`,
      width: 240,
      sort: { kind: "text", value: (row) => row.notes || null },
      text: (row) => row.notes,
    },
  ];

  const sheetCellContext: CustomerSheetCellContext = {
    overview,
    bots,
    today,
    canManage,
    hasApplyChange: Boolean(onApplyChange),
    pendingCustomerIds,
    tagMap,
    statusMap,
    botName,
    onSelectCustomer,
    onEditCustomer,
    onDeleteCustomer,
    onInlineText: applyInlineTextField,
    onInlineStatus: applyInlineStatus,
    onInlineOwner: applyInlineOwner,
    onInlineMethod: applyInlineMethod,
  };

  const orderedSheetColumns = orderColumns(sheetColumns, sheetState.order);
  const shownSheetColumns = getVisibleSheetColumns(orderedSheetColumns, sheetState.hidden);
  const sheetRows = sortRows(
    filterRows(filteredCustomers, shownSheetColumns, sheetState.find, sheetState.range),
    sheetColumns,
    sheetState.sort,
  );
  const sheetFilterCount = filterCount(shownSheetColumns, sheetState.find, sheetState.range);
  const customerIdSet = new Set(customers.map((customer) => customer.id));
  const validPickedIds = pickedIds.filter((id) => customerIdSet.has(id));
  const pickedCustomers = sheetRows.filter((row) => validPickedIds.includes(row.id));

  const handleExportSheetCsv = (rowsToExport: readonly OpenBotCrmCustomer[] = sheetRows) => {
    const headers = shownSheetColumns.map((column) => column.label);
    const rows = rowsToExport.map((row) => shownSheetColumns.map((column) => column.text(row)));
    const filename = `crm-customers-${today}.csv`;
    downloadCsv(filename, headers, rows);
    toastManager.add({
      type: "success",
      title: gt`Exported ${{ count: rowsToExport.length }} customers to ${{ file: filename }}`,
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
        <ToggleGroup
          aria-label={gt`Customers layout`}
          variant="segmented"
          value={[viewMode]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "sheet" || value === "table") setViewMode(value);
          }}
        >
          <Toggle value="sheet" title={gt`Sheet view`}>
            <SheetIcon className="size-3" aria-hidden="true" />
            <T>Sheet</T>
          </Toggle>
          <Toggle value="table" title={gt`Table view`}>
            <TableIcon className="size-3" aria-hidden="true" />
            <T>Table</T>
          </Toggle>
        </ToggleGroup>
        {duplicateGroupCount > 0 && onOpenDuplicates ? (
          <Button size="xs" variant="outline" onClick={onOpenDuplicates}>
            <MergeIcon className="size-3" aria-hidden="true" />
            <T>Duplicates</T>
            <Badge variant="warning" size="sm">
              {duplicateGroupCount}
            </Badge>
          </Button>
        ) : null}
        {viewMode === "sheet" ? (
          <CrmColumnsMenu
            columns={orderedSheetColumns}
            hidden={sheetState.hidden}
            moved={sheetState.order.length > 0}
            isPrivate={(field) => privateFieldSet.has(field)}
            onChange={(hidden) => updateSheetState((prev) => ({ ...prev, hidden }))}
            onResetOrder={() => updateSheetState((prev) => ({ ...prev, order: [] }))}
          />
        ) : (
          <>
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
          </>
        )}
        {activeFilterCount + (viewMode === "sheet" ? sheetFilterCount : 0) > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              clearFilters();
              updateSheetState((prev) => ({ ...prev, find: {}, range: {} }));
            }}
          >
            <XIcon className="size-3" aria-hidden />
            <T>Clear</T>
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={(viewMode === "sheet" ? sheetRows.length : sortedCustomers.length) === 0}
          onClick={() => (viewMode === "sheet" ? handleExportSheetCsv() : handleExportCsv())}
        >
          <DownloadIcon className="size-3" aria-hidden />
          <T>Export CSV</T>
        </Button>
      </div>

      {viewMode === "sheet" && validPickedIds.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
          <span className="font-medium text-foreground">
            {gt`${plural(
              { count: validPickedIds.length },
              {
                one: part`${{ count: validPickedIds.length }} customer selected`,
                other: part`${{ count: validPickedIds.length }} customers selected`,
              },
            )}`}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {validPickedIds.length >= 2 && onMergeSelected ? (
              <Button
                size="xs"
                variant="secondary"
                disabled={!canManage}
                onClick={() => onMergeSelected(validPickedIds)}
              >
                <MergeIcon className="size-3" aria-hidden="true" />
                <T>Merge selected</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={pickedCustomers.length === 0}
              onClick={() => handleExportSheetCsv(pickedCustomers)}
            >
              <DownloadIcon className="size-3" aria-hidden="true" />
              <T>Export selected</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setPickedIds([])}>
              <XIcon className="size-3" aria-hidden="true" />
              <T>Clear selection</T>
            </Button>
          </div>
        </div>
      ) : null}

      {loading && customers.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          <T>Loading customers…</T>
        </div>
      ) : viewMode === "sheet" ? (
        <CrmSheet
          label={gt`Customers`}
          columns={shownSheetColumns}
          rows={sheetRows}
          rowId={(row) => row.id}
          cellContext={sheetCellContext}
          CellComponent={CustomerSheetCell}
          sort={sheetState.sort}
          widths={sheetState.widths}
          onSort={(sort) => updateSheetState((prev) => ({ ...prev, sort }))}
          onHide={(id) =>
            updateSheetState((prev) => ({
              ...prev,
              hidden: prev.hidden.includes(id) ? prev.hidden : [...prev.hidden, id],
            }))
          }
          onMove={(id, step) =>
            updateSheetState((prev) => ({
              ...prev,
              order: moveColumn(
                orderedSheetColumns.map((column) => column.id),
                shownSheetColumns.map((column) => column.id),
                id,
                step,
              ),
            }))
          }
          onPlace={(id, target, after) =>
            updateSheetState((prev) => ({
              ...prev,
              order: placeColumn(
                orderedSheetColumns.map((column) => column.id),
                id,
                target,
                after,
              ),
            }))
          }
          onWidth={(id, width) =>
            updateSheetState((prev) => {
              const nextWidths = { ...prev.widths };
              if (width === null) delete nextWidths[id];
              else nextWidths[id] = width;
              return { ...prev, widths: nextWidths };
            })
          }
          find={sheetState.find}
          range={sheetState.range}
          onFind={(id, text) =>
            updateSheetState((prev) => {
              const nextFind = { ...prev.find };
              if (text === "") delete nextFind[id];
              else nextFind[id] = text;
              return { ...prev, find: nextFind };
            })
          }
          onRange={(id, nextRange: SheetRange | null) =>
            updateSheetState((prev) => {
              const nextRanges = { ...prev.range };
              if (nextRange === null) delete nextRanges[id];
              else nextRanges[id] = nextRange;
              return { ...prev, range: nextRanges };
            })
          }
          onClearFilters={() => updateSheetState((prev) => ({ ...prev, find: {}, range: {} }))}
          onOpen={(id) => {
            const found = customers.find((customer) => customer.id === id);
            if (found) onSelectCustomer(found);
          }}
          current={(row) => row.id === selectedCustomerId}
          isPrivate={(field) => privateFieldSet.has(field)}
          canManagePrivate={Boolean(canManage && onApplyChange)}
          onPrivate={(field, isPrivateNow) => {
            if (!canManage || !onApplyChange) return;
            const kept = overview.privateFields.filter(
              (entry): entry is CrmPrivateField => entry !== field,
            );
            const next = isPrivateNow ? [...kept, field] : kept;
            void onApplyChange({ kind: "private-fields", fields: next });
          }}
          pick={{
            ids: validPickedIds,
            label: (row) => row.name,
            onChange: setPickedIds,
          }}
          action={{
            label: gt`Actions`,
            width: 72,
            Component: CustomerSheetAction,
          }}
          empty={
            <p className="text-sm text-muted-foreground">
              {customers.length === 0 ? (
                <T>No customers yet. Add your first customer or connect Stripe.</T>
              ) : (
                <T>No customers match the current filters.</T>
              )}
            </p>
          }
        />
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
