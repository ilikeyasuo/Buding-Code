import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  MessageId,
  type OpenBotConversationSearchHit,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  CalendarClockIcon,
  FileTextIcon,
  FolderOpenIcon,
  HashIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  ListTodoIcon,
  LoaderCircleIcon,
  MailIcon,
  MessageSquareIcon,
  SearchIcon,
  StoreIcon,
  UsersIcon,
  WorkflowIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useOpenBotMessage } from "../chat/citationProcedure";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import {
  type OpenBotWorkspaceModal,
  openOpenBotWorkspaceModal,
} from "../sidebar/OpenBotWorkspaceModalsHost";
import { requestChannelMessageJump } from "./channelMessageJumpStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type ExtendedSearchHit =
  | OpenBotConversationSearchHit
  | {
      readonly kind: "file";
      readonly conversationId: string;
      readonly conversationTitle: string;
      readonly agentId: string | null;
      readonly messageId: string;
      readonly authorName: string;
      readonly text: string;
      readonly snippet: string;
      readonly createdAt: string;
    }
  | {
      readonly kind: "scheduled";
      readonly conversationId: string;
      readonly conversationTitle: string;
      readonly agentId: string | null;
      readonly messageId: string;
      readonly authorName: string;
      readonly text: string;
      readonly snippet: string;
      readonly createdAt: string;
    };

type HitKindFilter = "all" | ExtendedSearchHit["kind"];

const PAGE_LIMIT = 20;

function hitKey(hit: ExtendedSearchHit): string {
  return `${hit.kind}:${hit.conversationId}:${hit.messageId}`;
}

function renderHighlightedSnippet(snippet: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return snippet;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const parts = snippet.split(regex);
  if (parts.length <= 1) return snippet;
  const occurrences = new Map<string, number>();
  return parts.map((segment) => {
    const count = (occurrences.get(segment) ?? 0) + 1;
    occurrences.set(segment, count);
    const key = `${segment}:${count}`;
    if (segment.toLowerCase() === trimmed.toLowerCase()) {
      return (
        <mark key={key} className="rounded bg-primary/20 px-0.5 text-foreground">
          {segment}
        </mark>
      );
    }
    return <span key={key}>{segment}</span>;
  });
}

function kindMeta(
  kind: ExtendedSearchHit["kind"],
  gt: ReturnType<typeof useGT>,
): {
  readonly label: string;
  readonly variant: "info" | "secondary" | "warning" | "outline" | "success";
} {
  switch (kind) {
    case "channel":
      return { label: gt`Channel`, variant: "info" };
    case "dm":
      return { label: gt`DM`, variant: "secondary" };
    case "task":
      return { label: gt`Task`, variant: "warning" };
    case "file":
      return { label: gt`File`, variant: "outline" };
    case "scheduled":
      return { label: gt`Scheduled`, variant: "success" };
  }
}

export function OpenBotGlobalSearchContent({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const jumpDmMessage = useOpenBotMessage();
  const botDms = useBotDirectMessages();
  const runSearch = useAtomCommand(serverEnvironment.openbotConversationSearch, {
    reportFailure: false,
  });

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId>(environments[0]!.environmentId);
  const activeEnv =
    environments.find((env) => env.environmentId === selectedEnvId) ?? environments[0]!;
  const bots = AsyncResult.getOrElse(activeEnv.bots, () => null)?.bots ?? [];
  const activeBots = bots.filter((bot) => !bot.hiddenAt);
  const libraryResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId: activeEnv.environmentId, input: {} }),
  );
  const scheduledResult = useAtomValue(
    serverEnvironment.scheduledTasksLive({ environmentId: activeEnv.environmentId, input: {} }),
  );
  const librarySnapshot = AsyncResult.getOrElse(libraryResult, () => null);
  const scheduledSnapshot = AsyncResult.getOrElse(scheduledResult, () => null);

  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<HitKindFilter>("all");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hits, setHits] = useState<readonly OpenBotConversationSearchHit[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number>(0);
  const [hasSearched, setHasSearched] = useState(false);

  const effectiveBotId =
    selectedBotId !== "all" && activeBots.some((bot) => bot.id === selectedBotId)
      ? selectedBotId
      : "all";

  const executeSearch = async (options: {
    readonly searchQuery: string;
    readonly botId: string;
    readonly cursor: string | null;
    readonly append: boolean;
  }) => {
    const trimmed = options.searchQuery.trim();
    if (!trimmed) {
      setHits([]);
      setNextCursor(null);
      setTotal(0);
      setError(null);
      setHasSearched(false);
      return;
    }
    if (options.append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);

    const outcome = await runSearch({
      environmentId: activeEnv.environmentId,
      input: {
        query: trimmed,
        ...(options.botId !== "all" ? { agentId: options.botId } : {}),
        ...(options.cursor !== null ? { cursor: options.cursor } : {}),
        limit: PAGE_LIMIT,
      },
    });

    if (options.append) {
      setLoadingMore(false);
    } else {
      setLoading(false);
    }

    if (outcome._tag === "Failure") {
      setError(
        formatEnvironmentQueryError(outcome.cause, m) ?? gt`Could not search conversations.`,
      );
      return;
    }

    const result = outcome.value;
    setSubmittedQuery(trimmed);
    setHasSearched(true);
    setTotal(result.total);
    setNextCursor(result.nextCursor);
    setHits((current) => {
      if (!options.append) return result.results;
      const seen = new Set(current.map(hitKey));
      return [...current, ...result.results.filter((entry) => !seen.has(hitKey(entry)))];
    });
  };

  const handleOpenHit = (hit: ExtendedSearchHit) => {
    if (hit.kind === "file") {
      close();
      openOpenBotWorkspaceModal("library");
      return;
    }
    if (hit.kind === "scheduled") {
      close();
      void navigate({
        to: "/settings/scheduled-tasks",
        search: {
          environmentId: activeEnv.environmentId,
          taskId: ScheduledTaskId.make(hit.conversationId),
        },
      });
      return;
    }
    if (hit.kind === "channel") {
      if (hit.messageId) {
        requestChannelMessageJump(activeEnv.environmentId, hit.conversationId, hit.messageId);
      }
      close();
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: activeEnv.environmentId, channelId: hit.conversationId },
      });
      return;
    }
    if (hit.kind === "dm") {
      const threadId = ThreadId.make(hit.conversationId);
      if (hit.messageId) {
        jumpDmMessage({
          environmentId: activeEnv.environmentId,
          threadId,
          messageId: MessageId.make(hit.messageId),
        });
      }
      close();
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: activeEnv.environmentId,
          threadId,
        },
      });
      return;
    }
    openOpenBotWorkspaceModal("tasks", {
      tab: "agent-threads",
      taskId: hit.conversationId,
    });
  };

  const lowerNeedle = submittedQuery.trim().toLowerCase();
  const ownerNameById = new Map(
    (librarySnapshot?.storage.owners ?? []).map((owner) => [owner.ownerId, owner.label]),
  );
  const localFileHits: readonly ExtendedSearchHit[] =
    hasSearched && lowerNeedle
      ? (librarySnapshot?.entries ?? [])
          .filter((entry) => {
            if (effectiveBotId !== "all" && entry.ownerId !== effectiveBotId) return false;
            const hay =
              `${entry.name} ${entry.relativePath} ${ownerNameById.get(entry.ownerId) ?? entry.ownerId}`.toLowerCase();
            return hay.includes(lowerNeedle);
          })
          .slice(0, 20)
          .map((entry) => ({
            kind: "file" as const,
            conversationId: entry.id,
            conversationTitle: entry.name,
            agentId: entry.ownerId === "code" ? null : entry.ownerId,
            messageId: entry.id,
            authorName: ownerNameById.get(entry.ownerId) ?? entry.ownerId,
            text: entry.relativePath,
            snippet: entry.relativePath,
            createdAt: entry.updatedAt,
          }))
      : [];
  const localScheduledHits: readonly ExtendedSearchHit[] =
    hasSearched && lowerNeedle && effectiveBotId === "all"
      ? (scheduledSnapshot?.tasks ?? [])
          .filter((task) => {
            const hay = `${task.title} ${task.prompt} ${task.schedule.type}`.toLowerCase();
            return hay.includes(lowerNeedle);
          })
          .slice(0, 20)
          .map((task) => ({
            kind: "scheduled" as const,
            conversationId: task.id,
            conversationTitle: task.title,
            agentId: null,
            messageId: task.id,
            authorName: task.enabled ? gt`Scheduled · Enabled` : gt`Scheduled · Paused`,
            text: task.prompt,
            snippet: task.prompt,
            createdAt: task.updatedAt,
          }))
      : [];
  const allCombinedHits: readonly ExtendedSearchHit[] = [
    ...hits,
    ...localFileHits,
    ...localScheduledHits,
  ];
  const combinedTotal = total + localFileHits.length + localScheduledHits.length;
  const visibleHits =
    kindFilter === "all"
      ? allCombinedHits
      : allCombinedHits.filter((entry) => entry.kind === kindFilter);

  const liveNeedle = query.trim().toLowerCase();
  const workspaceQuickActions: ReadonlyArray<{
    readonly modal: OpenBotWorkspaceModal;
    readonly label: string;
    readonly keywords: string;
    readonly icon: typeof LayoutDashboardIcon;
  }> = [
    {
      modal: "dashboard",
      label: gt`Dashboard`,
      keywords: "dashboard cards pages widgets",
      icon: LayoutDashboardIcon,
    },
    {
      modal: "tasks",
      label: gt`Tasks`,
      keywords: "tasks threads triage dispatch",
      icon: ListTodoIcon,
    },
    {
      modal: "schedule",
      label: gt`Schedule & routines`,
      keywords: "schedule routines cron calendar",
      icon: CalendarClockIcon,
    },
    {
      modal: "workflows",
      label: gt`Workflows`,
      keywords: "workflows automation canvas nodes",
      icon: WorkflowIcon,
    },
    { modal: "email", label: gt`Email`, keywords: "email inbox mail drafts", icon: MailIcon },
    { modal: "crm", label: gt`CRM`, keywords: "crm customers payments stripe", icon: UsersIcon },
    {
      modal: "library",
      label: gt`File library`,
      keywords: "library files folders storage",
      icon: FolderOpenIcon,
    },
    {
      modal: "vault",
      label: gt`Vault`,
      keywords: "vault passwords secrets keys",
      icon: KeyRoundIcon,
    },
    {
      modal: "marketplace",
      label: gt`Marketplace`,
      keywords: "marketplace bots skills templates",
      icon: StoreIcon,
    },
  ];
  const matchingWorkspaceActions = liveNeedle
    ? workspaceQuickActions.filter(
        (action) =>
          action.label.toLowerCase().includes(liveNeedle) || action.keywords.includes(liveNeedle),
      )
    : workspaceQuickActions.slice(0, 6);
  const matchingDirectBots = activeBots
    .filter((bot) => {
      if (effectiveBotId !== "all" && bot.id !== effectiveBotId) return false;
      if (!liveNeedle) return true;
      return `${bot.name} ${bot.title}`.toLowerCase().includes(liveNeedle);
    })
    .slice(0, 6);
  const matchingRoutines = (scheduledSnapshot?.tasks ?? [])
    .filter((task) => {
      if (!liveNeedle) return true;
      return `${task.title} ${task.prompt}`.toLowerCase().includes(liveNeedle);
    })
    .slice(0, 5);

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void executeSearch({
            searchQuery: query,
            botId: effectiveBotId,
            cursor: null,
            append: false,
          });
        }}
      >
        <div className="min-w-52 flex-1">
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              autoFocus
              aria-label={gt`Search all bot and channel conversations`}
              placeholder={gt`Search messages across channels, DMs, and tasks…`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query.length > 0 ? (
              <InputGroupAddon align="inline-end">
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Clear search`}
                  onClick={() => {
                    setQuery("");
                    setSubmittedQuery("");
                    setHits([]);
                    setNextCursor(null);
                    setTotal(0);
                    setError(null);
                    setHasSearched(false);
                  }}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <Button type="submit" size="sm" disabled={loading || !query.trim()}>
          {loading ? <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden /> : null}
          <T>Search</T>
        </Button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        {environments.length > 1 ? (
          <Select
            value={activeEnv.environmentId}
            onValueChange={(value) => {
              if (value !== null) {
                setSelectedEnvId(value as EnvironmentId);
                setSelectedBotId("all");
                setHits([]);
                setNextCursor(null);
                setTotal(0);
                setHasSearched(false);
              }
            }}
          >
            <SelectTrigger size="sm" className="w-auto min-w-0" aria-label={gt`Environment`}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {environments.map((env) => (
                <SelectItem key={env.environmentId} value={env.environmentId}>
                  {env.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}

        <Select
          value={effectiveBotId}
          onValueChange={(value) => {
            if (value === null) return;
            setSelectedBotId(value);
            if (query.trim()) {
              void executeSearch({
                searchQuery: query,
                botId: value,
                cursor: null,
                append: false,
              });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-auto min-w-0" aria-label={gt`Filter by bot`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">
              <T>All bots</T>
            </SelectItem>
            {activeBots.map((bot) => (
              <SelectItem key={bot.id} value={bot.id}>
                {bot.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={gt`Filter by type`}
        >
          {(
            [
              { id: "all", label: gt`All` },
              { id: "channel", label: gt`Channels` },
              { id: "dm", label: gt`DMs` },
              { id: "task", label: gt`Tasks` },
              { id: "file", label: gt`Files` },
              { id: "scheduled", label: gt`Scheduled` },
            ] as const
          ).map((tab) => (
            <Button
              key={tab.id}
              type="button"
              size="xs"
              variant={kindFilter === tab.id ? "secondary" : "ghost"}
              aria-pressed={kindFilter === tab.id}
              onClick={() => setKindFilter(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {hasSearched ? (
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            <T>
              <Var>{combinedTotal}</Var> results
            </T>
          </span>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {!hasSearched ? (
        <div className="space-y-3">
          {matchingWorkspaceActions.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ZapIcon className="size-3" aria-hidden />
                <T>Quick workspace actions</T>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {matchingWorkspaceActions.map((action) => {
                  const Icon = action.icon;
                  return (
                    <Button
                      key={action.modal}
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        close();
                        openOpenBotWorkspaceModal(action.modal);
                      }}
                    >
                      <Icon className="size-3.5" aria-hidden />
                      <span>{action.label}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {matchingDirectBots.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <BotIcon className="size-3" aria-hidden />
                <T>Bots</T>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {matchingDirectBots.map((bot) => (
                  <button
                    key={bot.id}
                    type="button"
                    onClick={() => {
                      close();
                      void botDms.open(activeEnv.environmentId, bot);
                    }}
                    className="flex items-center gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent/50"
                  >
                    <BotIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">{bot.name}</span>
                      {bot.title ? (
                        <span className="block truncate text-2xs text-muted-foreground">
                          {bot.title}
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {matchingRoutines.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <CalendarClockIcon className="size-3" aria-hidden />
                <T>Routines</T>
              </div>
              <div className="space-y-1">
                {matchingRoutines.map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => {
                      close();
                      void navigate({
                        to: "/settings/scheduled-tasks",
                        search: {
                          environmentId: activeEnv.environmentId,
                          taskId: ScheduledTaskId.make(task.id),
                        },
                      });
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/50"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {task.title}
                    </span>
                    <Badge size="sm" variant={task.enabled ? "success" : "outline"}>
                      {task.enabled ? <T>Enabled</T> : <T>Paused</T>}
                    </Badge>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="rounded-lg border border-dashed border-border px-4 py-4 text-center text-xs text-muted-foreground">
            <T>
              Press Enter to search across channel messages, bot DMs, task threads, files, and
              routines.
            </T>
          </div>
        </div>
      ) : visibleHits.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
          <T>No matching conversations found.</T>
        </div>
      ) : (
        <ul className="max-h-[52vh] space-y-2 overflow-y-auto pr-1">
          {visibleHits.map((hit) => {
            const meta = kindMeta(hit.kind, gt);
            return (
              <li key={hitKey(hit)}>
                <button
                  type="button"
                  onClick={() => handleOpenHit(hit)}
                  className="w-full rounded-lg border border-border bg-background/70 p-3 text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant={meta.variant}>
                      {hit.kind === "channel" ? (
                        <HashIcon className="size-3" aria-hidden />
                      ) : hit.kind === "dm" ? (
                        <MessageSquareIcon className="size-3" aria-hidden />
                      ) : hit.kind === "file" ? (
                        <FileTextIcon className="size-3" aria-hidden />
                      ) : hit.kind === "scheduled" ? (
                        <CalendarClockIcon className="size-3" aria-hidden />
                      ) : (
                        <ListTodoIcon className="size-3" aria-hidden />
                      )}
                      <span>{meta.label}</span>
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                      {hit.conversationTitle}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatRelativeTimeLabel(hit.createdAt, undefined, m)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <BotIcon className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{hit.authorName}</span>
                  </div>
                  <p className="mt-1.5 line-clamp-3 text-xs text-foreground/90 wrap-anywhere">
                    {renderHighlightedSnippet(hit.snippet || hit.text, submittedQuery)}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {nextCursor !== null ? (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loadingMore}
            onClick={() =>
              void executeSearch({
                searchQuery: submittedQuery || query,
                botId: effectiveBotId,
                cursor: nextCursor,
                append: true,
              })
            }
          >
            {loadingMore ? <T>Loading…</T> : <T>Load more</T>}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default function OpenBotGlobalSearchModal({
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
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <SearchIcon className="size-4" aria-hidden />
              <T>Search conversations</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>Search across all channels, bot DMs, and agent task threads.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <OpenBotGlobalSearchContent environments={environments} close={close} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
