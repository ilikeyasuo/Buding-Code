import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmCustomer,
  OpenBotCrmOverview,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
  OpenBotCrmSource,
} from "@t3tools/contracts/openbotCrm";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowRightIcon,
  BotIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  ShieldIcon,
  SplitIcon,
  TagIcon,
  Trash2Icon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import type { CrmApplyOutcome } from "./CrmDialogs";
import {
  CRM_LIMITS,
  CRM_PRIVATE_FIELDS,
  CRM_PRIVATE_PARTS,
  CRM_TEXT_FIELDS,
  type CrmChange,
  type CrmPrivateField,
  type CrmProposedChange,
  formatTimestamp,
  isBuiltinStatusId,
  isSourceErrorCode,
  STRIPE_KEY_PAGE,
  STRIPE_KEY_PATTERN,
  toneToBadgeVariant,
} from "./crmHelpers";
import {
  type CrmLookupContext,
  formatProposalDetails,
  PRIVATE_FIELD_LABELS,
  resolveStatusLabel,
  SOURCE_ERROR_LABELS,
} from "./crmLabels";

function renderProposalIcon(kind: CrmProposedChange["kind"] | "unknown") {
  switch (kind) {
    case "customer-create":
      return <UserPlusIcon className="size-4 shrink-0 text-primary" aria-hidden />;
    case "customer-update":
      return <PencilIcon className="size-4 shrink-0 text-primary" aria-hidden />;
    case "customer-tags":
      return <TagIcon className="size-4 shrink-0 text-primary" aria-hidden />;
    case "plan-create":
    case "plan-update":
    case "plan-end":
      return <RepeatIcon className="size-4 shrink-0 text-primary" aria-hidden />;
    case "payment-create":
    case "payment-update":
      return <CalendarClockIcon className="size-4 shrink-0 text-primary" aria-hidden />;
    case "payment-paid":
      return <CheckCircle2Icon className="size-4 shrink-0 text-primary" aria-hidden />;
    case "payment-split":
      return <SplitIcon className="size-4 shrink-0 text-primary" aria-hidden />;
    default:
      return <PencilIcon className="size-4 shrink-0 text-primary" aria-hidden />;
  }
}

export function CrmProposalsView({
  overview,
  customers,
  payments,
  bots,
  canManage,
  onSelectCustomerId,
  onDecideProposal,
}: {
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly payments: readonly OpenBotCrmPayment[];
  readonly bots: readonly OpenBotBot[];
  readonly canManage: boolean;
  readonly onSelectCustomerId: (customerId: string) => void;
  readonly onDecideProposal: (proposal: OpenBotCrmProposal, approve: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [search, setSearch] = useState("");

  const lookupCtx: CrmLookupContext = { overview, customers, payments, bots };
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;

  const sortedProposals = [...overview.proposals].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  const needle = search.trim().toLowerCase();

  const items = sortedProposals
    .map((proposal) => ({
      proposal,
      formatted: formatProposalDetails(messages, lookupCtx, proposal),
    }))
    .filter(({ proposal, formatted }) => {
      if (needle.length === 0) return true;
      const hay = [
        formatted.headline,
        formatted.customerName ?? "",
        proposal.reason,
        botName(proposal.agentId),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });

  if (overview.proposals.length === 0) {
    return (
      <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
        <T>No pending bot proposals.</T>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {overview.proposals.length > 3 ? (
        <Input
          size="sm"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={gt`Filter proposals by bot, customer, or reason…`}
        />
      ) : null}

      {items.length === 0 ? (
        <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
          <T>No proposals match your search.</T>
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map(({ proposal, formatted }) => {
            const hasPrevious = formatted.rows.some((row) => row.previous !== undefined);
            return (
              <div key={proposal.id} className="space-y-2.5 rounded-lg border bg-card p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <div className="mt-0.5">{renderProposalIcon(formatted.kind)}</div>
                    <div className="min-w-0 space-y-1">
                      <h4 className="text-sm font-medium text-foreground">{formatted.headline}</h4>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <Badge variant="secondary" size="sm">
                          <BotIcon className="size-3" aria-hidden />
                          <span>{botName(proposal.agentId)}</span>
                        </Badge>
                        {formatted.customerId && formatted.customerName ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              if (formatted.customerId) onSelectCustomerId(formatted.customerId);
                            }}
                          >
                            {formatted.customerName}
                          </Button>
                        ) : null}
                        <span>· {formatTimestamp(proposal.createdAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canManage}
                      onClick={() => onDecideProposal(proposal, false)}
                    >
                      <XIcon className="size-3" aria-hidden />
                      <T>Reject</T>
                    </Button>
                    <Button
                      size="xs"
                      disabled={!canManage}
                      onClick={() => onDecideProposal(proposal, true)}
                    >
                      <CheckIcon className="size-3" aria-hidden />
                      <T>Approve</T>
                    </Button>
                  </div>
                </div>

                {proposal.reason ? (
                  <p className="rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
                    {proposal.reason}
                  </p>
                ) : null}

                {formatted.rows.length > 0 ? (
                  <div className="overflow-hidden rounded-md border">
                    <div className="divide-y text-xs">
                      {formatted.rows.map((row) => (
                        <div
                          key={`${row.field}-${row.next}`}
                          className="grid grid-cols-[minmax(96px,140px)_minmax(0,1fr)] items-start gap-2 px-2.5 py-1.5"
                        >
                          <span className="font-medium text-muted-foreground">{row.field}</span>
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5 wrap-anywhere">
                            {hasPrevious && row.previous !== undefined ? (
                              <>
                                <span className="text-muted-foreground line-through">
                                  {row.previous}
                                </span>
                                <ArrowRightIcon
                                  className="size-3 shrink-0 text-muted-foreground"
                                  aria-hidden
                                />
                              </>
                            ) : null}
                            <span className="font-medium text-foreground">{row.next}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function CrmSettingsPanel({
  overview,
  customers,
  bots,
  canManage,
  onApply,
}: {
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly bots: readonly OpenBotBot[];
  readonly canManage: boolean;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
}) {
  const gt = useGT();
  const messages = useMessages();

  const [newStatusLabel, setNewStatusLabel] = useState("");
  const [renamingStatusId, setRenamingStatusId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingStatusId, setDeletingStatusId] = useState<string | null>(null);
  const [replaceWithId, setReplaceWithId] = useState<string>("customer");

  const [newTagLabel, setNewTagLabel] = useState("");
  const [botSearch, setBotSearch] = useState("");

  const statusCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();
  for (const customer of customers) {
    statusCounts.set(customer.statusId, (statusCounts.get(customer.statusId) ?? 0) + 1);
    for (const tagId of customer.tagIds) {
      tagCounts.set(tagId, (tagCounts.get(tagId) ?? 0) + 1);
    }
  }

  const handleCreateStatus = async () => {
    const label = newStatusLabel.trim();
    if (!label || !canManage) return;
    const outcome = await onApply({ kind: "status-create", label });
    if (outcome.ok) setNewStatusLabel("");
  };

  const handleRenameStatus = async (statusId: string) => {
    const label = renameDraft.trim();
    if (!label || !canManage) return;
    const outcome = await onApply({ kind: "status-rename", statusId, label });
    if (outcome.ok) {
      setRenamingStatusId(null);
      setRenameDraft("");
    }
  };

  const handleConfirmDeleteStatus = async (statusId: string) => {
    if (!canManage || !replaceWithId || replaceWithId === statusId) return;
    const statusName = resolveStatusLabel(messages, overview, statusId);
    const replacementName = resolveStatusLabel(messages, overview, replaceWithId);
    const confirmed = await requestConfirmDialog(
      gt`Delete status "${{ name: statusName }}" and reassign its customers to "${{ target: replacementName }}"?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const outcome = await onApply({
      kind: "status-delete",
      statusId,
      replaceWith: replaceWithId,
    });
    if (outcome.ok) setDeletingStatusId(null);
  };

  const handleCreateTag = async () => {
    const label = newTagLabel.trim();
    if (!label || !canManage) return;
    const outcome = await onApply({ kind: "tag-create", label });
    if (outcome.ok) setNewTagLabel("");
  };

  const handleDeleteTag = (tagId: string, label: string) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Delete tag "${{ label }}"? It will be removed from all customers.`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void onApply({ kind: "tag-delete", tagId });
    });
  };

  const privateSet = new Set<string>(overview.privateFields);
  const togglePrivateField = (field: CrmPrivateField, hidden: boolean) => {
    const kept = overview.privateFields.filter((item): item is CrmPrivateField => item !== field);
    const next = hidden ? [...kept, field] : kept;
    void onApply({ kind: "private-fields", fields: next });
  };

  const setAllPrivate = (hidden: boolean) => {
    void onApply({
      kind: "private-fields",
      fields: hidden ? [...CRM_PRIVATE_FIELDS] : [],
    });
  };

  const agentAccessSet = new Set(overview.agentIds);
  const toggleBotAccess = (botId: string, allowed: boolean) => {
    const kept = overview.agentIds.filter((id) => id !== botId);
    const next = allowed ? [...kept, botId] : kept;
    void onApply({ kind: "agent-access", agentIds: next });
  };

  const setAllBotAccess = (allowed: boolean) => {
    void onApply({
      kind: "agent-access",
      agentIds: allowed ? bots.map((bot) => bot.id) : [],
    });
  };

  const botNeedle = botSearch.trim().toLowerCase();
  const visibleBots = [...bots]
    .filter((bot) => botNeedle.length === 0 || bot.name.toLowerCase().includes(botNeedle))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="space-y-5">
      {/* Per-Agent CRM Access */}
      <section className="space-y-3 rounded-lg border p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5">
              <ShieldIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <h4 className="text-sm font-semibold">
                <T>Per-bot CRM access</T>
              </h4>
              <Badge variant="secondary" size="sm">
                <T>
                  <Var>{overview.agentIds.length}</Var> / <Var>{bots.length}</Var>
                </T>
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Choose which bots can read non-private CRM data and submit proposed changes for
                review.
              </T>
            </p>
          </div>
          {bots.length > 0 ? (
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || overview.agentIds.length === bots.length}
                onClick={() => setAllBotAccess(true)}
              >
                <T>Grant all</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={!canManage || overview.agentIds.length === 0}
                onClick={() => setAllBotAccess(false)}
              >
                <T>Revoke all</T>
              </Button>
            </div>
          ) : null}
        </div>

        {bots.length > 5 ? (
          <Input
            size="sm"
            value={botSearch}
            onChange={(event) => setBotSearch(event.target.value)}
            placeholder={gt`Search bots…`}
          />
        ) : null}

        {visibleBots.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No bots found in this environment.</T>
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {visibleBots.map((bot) => {
              const allowed = agentAccessSet.has(bot.id);
              return (
                <div
                  key={bot.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                    <BotIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">{bot.name}</span>
                  </div>
                  <Switch
                    checked={allowed}
                    disabled={!canManage}
                    onCheckedChange={(checked) => toggleBotAccess(bot.id, checked)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Private Fields Visibility */}
      <section className="space-y-3 rounded-lg border p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5">
              <LockIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <h4 className="text-sm font-semibold">
                <T>Private fields (hidden from bots)</T>
              </h4>
              <Badge variant="secondary" size="sm">
                {overview.privateFields.length}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Toggle any field on to hide it from bots. You can always view and edit all fields.
              </T>
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage || overview.privateFields.length === CRM_PRIVATE_FIELDS.length}
              onClick={() => setAllPrivate(true)}
            >
              <T>Hide all</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={!canManage || overview.privateFields.length === 0}
              onClick={() => setAllPrivate(false)}
            >
              <T>Show all</T>
            </Button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <p className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>Customer fields</T>
            </p>
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {CRM_TEXT_FIELDS.map((field) => (
                <div
                  key={field}
                  className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                >
                  <span>{messages(PRIVATE_FIELD_LABELS[field])}</span>
                  <Switch
                    checked={privateSet.has(field)}
                    disabled={!canManage}
                    onCheckedChange={(checked) => togglePrivateField(field, checked)}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>CRM sections</T>
            </p>
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {CRM_PRIVATE_PARTS.map((field) => (
                <div
                  key={field}
                  className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                >
                  <span>{messages(PRIVATE_FIELD_LABELS[field])}</span>
                  <Switch
                    checked={privateSet.has(field)}
                    disabled={!canManage}
                    onCheckedChange={(checked) => togglePrivateField(field, checked)}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Custom Statuses CRUD */}
      <section className="space-y-3 rounded-lg border p-3.5">
        <div className="space-y-0.5">
          <h4 className="text-sm font-semibold">
            <T>Statuses</T>
          </h4>
          <p className="text-xs text-muted-foreground">
            <T>
              Built-in statuses cannot be deleted. Custom statuses can be renamed or deleted with a
              replacement status.
            </T>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Input
              size="sm"
              maxLength={CRM_LIMITS.label}
              value={newStatusLabel}
              disabled={!canManage}
              onChange={(event) => setNewStatusLabel(event.target.value)}
              placeholder={gt`New custom status (e.g. Trial, VIP, Paused)…`}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleCreateStatus();
                }
              }}
            />
          </div>
          <Button
            size="xs"
            disabled={!canManage || !newStatusLabel.trim()}
            onClick={() => void handleCreateStatus()}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>Add status</T>
          </Button>
        </div>

        <div className="divide-y rounded-md border">
          {overview.statuses.map((status) => {
            const builtin = isBuiltinStatusId(status.id);
            const labelText = resolveStatusLabel(messages, overview, status.id);
            const count = statusCounts.get(status.id) ?? 0;
            const isRenaming = renamingStatusId === status.id;
            const isDeleting = deletingStatusId === status.id;
            const replacementCandidates = overview.statuses.filter((item) => item.id !== status.id);
            return (
              <div key={status.id} className="space-y-2 p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant={toneToBadgeVariant(status.tone)}>{labelText}</Badge>
                    <span className="text-muted-foreground">
                      <T>
                        <Var>{count}</Var> customers
                      </T>
                    </span>
                    {builtin ? (
                      <Badge variant="outline" size="sm">
                        <T>Built-in</T>
                      </Badge>
                    ) : null}
                  </div>
                  {!builtin && canManage ? (
                    <div className="flex items-center gap-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setDeletingStatusId(null);
                          setRenamingStatusId(isRenaming ? null : status.id);
                          setRenameDraft(labelText);
                        }}
                      >
                        <PencilIcon className="size-3" aria-hidden />
                        <T>Rename</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setRenamingStatusId(null);
                          if (isDeleting) {
                            setDeletingStatusId(null);
                          } else {
                            setDeletingStatusId(status.id);
                            setReplaceWithId(replacementCandidates[0]?.id ?? "customer");
                          }
                        }}
                      >
                        <Trash2Icon className="size-3" aria-hidden />
                        <T>Delete</T>
                      </Button>
                    </div>
                  ) : null}
                </div>

                {isRenaming ? (
                  <div className="flex items-center gap-1.5">
                    <Input
                      size="sm"
                      maxLength={CRM_LIMITS.label}
                      value={renameDraft}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleRenameStatus(status.id);
                        }
                      }}
                    />
                    <Button
                      size="xs"
                      disabled={!renameDraft.trim()}
                      onClick={() => void handleRenameStatus(status.id)}
                    >
                      <T>Save</T>
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setRenamingStatusId(null)}>
                      <T>Cancel</T>
                    </Button>
                  </div>
                ) : null}

                {isDeleting ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 p-2">
                    <span className="text-muted-foreground">
                      <T>Move customers to:</T>
                    </span>
                    <div className="w-40">
                      <Select
                        value={replaceWithId}
                        onValueChange={(value) => {
                          if (typeof value === "string") setReplaceWithId(value);
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {resolveStatusLabel(messages, overview, replaceWithId)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {replacementCandidates.map((candidate) => (
                            <SelectItem key={candidate.id} value={candidate.id}>
                              {resolveStatusLabel(messages, overview, candidate.id)}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <Button
                      size="xs"
                      variant="destructive"
                      onClick={() => void handleConfirmDeleteStatus(status.id)}
                    >
                      <T>Confirm delete</T>
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setDeletingStatusId(null)}>
                      <T>Cancel</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* Tags CRUD */}
      <section className="space-y-3 rounded-lg border p-3.5">
        <div className="space-y-0.5">
          <h4 className="text-sm font-semibold">
            <T>Tags</T>
          </h4>
          <p className="text-xs text-muted-foreground">
            <T>Organize customers into segments that you can filter and export.</T>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Input
              size="sm"
              maxLength={CRM_LIMITS.tag}
              value={newTagLabel}
              disabled={!canManage}
              onChange={(event) => setNewTagLabel(event.target.value)}
              placeholder={gt`New tag label…`}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleCreateTag();
                }
              }}
            />
          </div>
          <Button
            size="xs"
            disabled={!canManage || !newTagLabel.trim()}
            onClick={() => void handleCreateTag()}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>Add tag</T>
          </Button>
        </div>

        {overview.tags.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No tags created yet.</T>
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {overview.tags.map((tag) => {
              const count = tagCounts.get(tag.id) ?? 0;
              return (
                <div
                  key={tag.id}
                  className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs"
                >
                  <span className="font-medium">{tag.label}</span>
                  <span className="text-2xs text-muted-foreground tabular-nums">({count})</span>
                  {canManage ? (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Delete tag`}
                      onClick={() => handleDeleteTag(tag.id, tag.label)}
                    >
                      <XIcon className="size-3" aria-hidden />
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function CrmSourcesPanel({
  sources,
  canManage,
  busy,
  onConnectStripe,
  onSyncSource,
  onDisconnectSource,
}: {
  readonly sources: readonly OpenBotCrmSource[];
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onConnectStripe: (key: string) => Promise<boolean>;
  readonly onSyncSource: (sourceId: string) => void;
  readonly onDisconnectSource: (source: OpenBotCrmSource) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [stripeKey, setStripeKey] = useState("");

  const trimmedKey = stripeKey.trim();
  const keyValid = STRIPE_KEY_PATTERN.test(trimmedKey);

  const handleConnect = async () => {
    if (!keyValid || busy || !canManage) return;
    const ok = await onConnectStripe(trimmedKey);
    if (ok) setStripeKey("");
  };

  return (
    <div className="space-y-3">
      {sources.map((source) => {
        const hasSkipped =
          source.skipped.currency > 0 || source.skipped.interval > 0 || source.skipped.limit > 0;
        return (
          <div key={source.id} className="space-y-2.5 rounded-lg border bg-card p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                  <span>{source.accountLabel || gt`Stripe`}</span>
                  <Badge
                    variant={
                      source.state === "error"
                        ? "destructive"
                        : source.state === "syncing"
                          ? "info"
                          : "success"
                    }
                    size="sm"
                  >
                    {source.state === "error" ? (
                      <T>Error</T>
                    ) : source.state === "syncing" ? (
                      <T>Syncing</T>
                    ) : (
                      <T>Connected</T>
                    )}
                  </Badge>
                  {source.testMode ? (
                    <Badge variant="warning" size="sm">
                      <T>Test mode</T>
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Key <Var>{source.keyHint}</Var>
                  </T>
                  {source.syncedAt ? (
                    <>
                      {" · "}
                      <T>
                        Last synced <Var>{formatTimestamp(source.syncedAt)}</Var>
                      </T>
                    </>
                  ) : (
                    <>
                      {" · "}
                      <T>Never synced</T>
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage || busy || source.state === "syncing"}
                  onClick={() => onSyncSource(source.id)}
                >
                  <RefreshCwIcon className="size-3" aria-hidden />
                  <T>Sync now</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canManage || busy}
                  onClick={() => onDisconnectSource(source)}
                >
                  <T>Disconnect</T>
                </Button>
              </div>
            </div>

            {source.state === "error" && source.errorCode && isSourceErrorCode(source.errorCode) ? (
              <p
                role="alert"
                className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
              >
                {messages(SOURCE_ERROR_LABELS[source.errorCode])}
              </p>
            ) : null}

            {hasSkipped ? (
              <div className="flex flex-wrap gap-2 text-2xs text-muted-foreground">
                {source.skipped.currency > 0 ? (
                  <span>
                    <T>
                      Skipped (unsupported currency): <Var>{source.skipped.currency}</Var>
                    </T>
                  </span>
                ) : null}
                {source.skipped.interval > 0 ? (
                  <span>
                    <T>
                      Skipped (unsupported interval): <Var>{source.skipped.interval}</Var>
                    </T>
                  </span>
                ) : null}
                {source.skipped.limit > 0 ? (
                  <span>
                    <T>
                      Skipped (row limit): <Var>{source.skipped.limit}</Var>
                    </T>
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}

      {sources.length === 0 ? (
        <div className="space-y-3 rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-0.5">
              <p className="text-sm font-medium">
                <T>Connect Stripe</T>
              </p>
              <p className="text-xs text-muted-foreground">
                <T>
                  Paste a restricted read-only Stripe API key (rk_live_… or rk_test_…) to sync
                  customers, subscriptions, and invoices automatically.
                </T>
              </p>
            </div>
            <a
              href={STRIPE_KEY_PAGE}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <ExternalLinkIcon className="size-3" aria-hidden />
              <T>Create Stripe key</T>
            </a>
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={255}
                value={stripeKey}
                onChange={(event) => setStripeKey(event.target.value)}
                placeholder={gt`rk_live_… or rk_test_…`}
              />
            </div>
            <Button
              size="sm"
              disabled={!canManage || busy || !keyValid}
              onClick={() => void handleConnect()}
            >
              <T>Connect</T>
            </Button>
          </div>
          {trimmedKey.length > 0 && !keyValid ? (
            <p className="text-xs text-muted-foreground">
              <T>Key must start with rk_live_ or rk_test_ followed by alphanumeric characters.</T>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
