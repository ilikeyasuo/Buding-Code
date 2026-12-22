import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  MessageId,
  type OpenBotConversationSearchHit,
  type OpenBotLibraryEntry,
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
  PaperclipIcon,
  SearchIcon,
  StoreIcon,
  UsersIcon,
  WorkflowIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "../../lib/utils";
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
      readonly kind: "channel-match";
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
      readonly kind: "file";
      readonly conversationId: string;
      readonly conversationTitle: string;
      readonly agentId: string | null;
      readonly messageId: string;
      readonly authorName: string;
      readonly text: string;
      readonly snippet: string;
      readonly createdAt: string;
      readonly isAttachment?: boolean;
      readonly jumpTarget?: {
        readonly conversationKind: "channel" | "dm";
        readonly conversationId: string;
        readonly messageId: string;
      };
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
      readonly source: "openbot-routine" | "scheduled-task";
    };

type HitKindFilter = "all" | "channel" | "dm" | "task" | "file" | "scheduled";

const PAGE_LIMIT = 20;
const SEARCH_DEBOUNCE_MS = 150;

function hitKey(hit: ExtendedSearchHit): string {
  return `${hit.kind}:${hit.conversationId}:${hit.messageId}`;
}

function renderHighlightedSnippet(snippet: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return snippet;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const regex = new RegExp(`(${escaped})`, "giu");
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
  hit: ExtendedSearchHit,
  gt: ReturnType<typeof useGT>,
): {
  readonly label: string;
  readonly variant: "info" | "secondary" | "warning" | "outline" | "success";
} {
  switch (hit.kind) {
    case "channel":
    case "channel-match":
      return { label: gt`Channel`, variant: "info" };
    case "dm":
      return { label: gt`DM`, variant: "secondary" };
    case "task":
      return { label: gt`Task`, variant: "warning" };
    case "file":
      return {
        label: hit.isAttachment ? gt`Attachment` : gt`File`,
        variant: "outline",
      };
    case "scheduled":
      return {
        label: hit.source === "openbot-routine" ? gt`Routine` : gt`Scheduled`,
        variant: "success",
      };
  }
}

function matchesKindFilter(hit: ExtendedSearchHit, filter: HitKindFilter): boolean {
  if (filter === "all") return true;
  if (filter === "channel") return hit.kind === "channel" || hit.kind === "channel-match";
  return hit.kind === filter;
}

function buildRoutineCalendarInput(): { readonly from: string; readonly to: string } {
  const now = Date.now();
  return {
    from: new Date(now - 86_400_000).toISOString(),
    to: new Date(now + 30 * 86_400_000).toISOString(),
  };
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
  const runLibraryAction = useAtomCommand(serverEnvironment.openbotLibraryAction, {
    reportFailure: false,
  });

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId>(environments[0]!.environmentId);
  const [routineCalendarInput] = useState(buildRoutineCalendarInput);
  const activeEnv =
    environments.find((env) => env.environmentId === selectedEnvId) ?? environments[0]!;
  const bots = AsyncResult.getOrElse(activeEnv.bots, () => null)?.bots ?? [];
  const activeBots = bots.filter((bot) => !bot.hiddenAt);
  const allChannels = AsyncResult.getOrElse(activeEnv.channels, () => null)?.channels ?? [];
  const activeChannels = allChannels.filter((channel) => !channel.archived);
  const libraryResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId: activeEnv.environmentId, input: {} }),
  );
  const scheduledResult = useAtomValue(
    serverEnvironment.scheduledTasksLive({ environmentId: activeEnv.environmentId, input: {} }),
  );
  const routineCalendarResult = useAtomValue(
    serverEnvironment.openbotRoutineCalendar({
      environmentId: activeEnv.environmentId,
      input: routineCalendarInput,
    }),
  );
  const librarySnapshot = AsyncResult.getOrElse(libraryResult, () => null);
  const scheduledSnapshot = AsyncResult.getOrElse(scheduledResult, () => null);
  const routineCalendar = AsyncResult.getOrElse(routineCalendarResult, () => null);

  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<HitKindFilter>("all");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hits, setHits] = useState<readonly OpenBotConversationSearchHit[]>([]);
  const [remoteFileEntries, setRemoteFileEntries] = useState<readonly OpenBotLibraryEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number>(0);
  const [hasSearched, setHasSearched] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const searchSeqRef = useRef(0);
  const listContainerRef = useRef<HTMLUListElement | null>(null);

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
    const seq = ++searchSeqRef.current;
    if (!trimmed) {
      setSubmittedQuery("");
      setHits([]);
      setRemoteFileEntries([]);
      setNextCursor(null);
      setTotal(0);
      setError(null);
      setLoading(false);
      setLoadingMore(false);
      setHasSearched(false);
      setActiveIndex(0);
      return;
    }
    if (options.append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);

    const [outcome, libraryOutcome] = await Promise.all([
      runSearch({
        environmentId: activeEnv.environmentId,
        input: {
          query: trimmed,
          ...(options.botId !== "all" ? { agentId: options.botId } : {}),
          ...(options.cursor !== null ? { cursor: options.cursor } : {}),
          limit: PAGE_LIMIT,
        },
      }),
      options.append
        ? Promise.resolve(null)
        : runLibraryAction({
            environmentId: activeEnv.environmentId,
            input: {
              _tag: "search",
              query: trimmed,
              ...(options.botId !== "all" ? { ownerId: options.botId } : {}),
              limit: 25,
            },
          }),
    ]);

    if (searchSeqRef.current !== seq) return;

    if (options.append) {
      setLoadingMore(false);
    } else {
      setLoading(false);
    }

    if (
      libraryOutcome !== null &&
      libraryOutcome._tag === "Success" &&
      libraryOutcome.value._tag === "search"
    ) {
      setRemoteFileEntries(libraryOutcome.value.result.entries);
    } else if (!options.append) {
      setRemoteFileEntries([]);
    }

    if (outcome._tag === "Failure") {
      setError(
        formatEnvironmentQueryError(outcome.cause, m) ?? gt`Could not search conversations.`,
      );
      setSubmittedQuery(trimmed);
      setHasSearched(true);
      return;
    }

    const result = outcome.value;
    setSubmittedQuery(trimmed);
    setHasSearched(true);
    setTotal(result.total);
    setNextCursor(result.nextCursor);
    if (!options.append) {
      setActiveIndex(0);
    }
    setHits((current) => {
      if (!options.append) return result.results;
      const seen = new Set(current.map(hitKey));
      return [...current, ...result.results.filter((entry) => !seen.has(hitKey(entry)))];
    });
  };

  const runLiveSearch = useEffectEvent(
    (searchQuery: string, botId: string, _environmentId: EnvironmentId) => {
      void executeSearch({
        searchQuery,
        botId,
        cursor: null,
        append: false,
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce live server conversation & file search as the user types or changes filters.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const timer = window.setTimeout(() => {
      runLiveSearch(trimmed, effectiveBotId, activeEnv.environmentId);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, effectiveBotId, activeEnv.environmentId]);

  const handleOpenHit = (hit: ExtendedSearchHit) => {
    if (hit.kind === "channel-match") {
      close();
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: activeEnv.environmentId, channelId: hit.conversationId },
      });
      return;
    }
    if (hit.kind === "file") {
      if (hit.jumpTarget) {
        if (hit.jumpTarget.conversationKind === "channel") {
          requestChannelMessageJump(
            activeEnv.environmentId,
            hit.jumpTarget.conversationId,
            hit.jumpTarget.messageId,
          );
          close();
          void navigate({
            to: "/channels/$environmentId/$channelId",
            params: {
              environmentId: activeEnv.environmentId,
              channelId: hit.jumpTarget.conversationId,
            },
          });
          return;
        }
        const threadId = ThreadId.make(hit.jumpTarget.conversationId);
        jumpDmMessage({
          environmentId: activeEnv.environmentId,
          threadId,
          messageId: MessageId.make(hit.jumpTarget.messageId),
        });
        close();
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: activeEnv.environmentId, threadId },
        });
        return;
      }
      close();
      openOpenBotWorkspaceModal("library", { itemId: hit.conversationId });
      return;
    }
    if (hit.kind === "scheduled") {
      close();
      if (hit.source === "openbot-routine") {
        openOpenBotWorkspaceModal("schedule", { itemId: hit.conversationId });
        return;
      }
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

  const botNameById = new Map(activeBots.map((bot) => [bot.id, bot.name]));
  const channelById = new Map(activeChannels.map((channel) => [channel.id, channel]));
  const ownerNameById = new Map(
    (librarySnapshot?.storage.owners ?? []).map((owner) => [owner.ownerId, owner.label]),
  );

  const liveNeedle = query.trim().toLowerCase();
  const activeNeedle = (submittedQuery || query).trim().toLowerCase();
  const isSearching = liveNeedle.length > 0;

  const channelNameHits: readonly ExtendedSearchHit[] = isSearching
    ? activeChannels
        .filter((channel) => {
          if (
            effectiveBotId !== "all" &&
            !channel.members.some((member) => member.agentId === effectiveBotId)
          ) {
            return false;
          }
          const hay = `${channel.name} ${channel.title}`.toLowerCase();
          return hay.includes(activeNeedle);
        })
        .slice(0, 15)
        .map((channel) => ({
          kind: "channel-match" as const,
          conversationId: channel.id,
          conversationTitle: channel.name,
          agentId: null,
          messageId: `channel:${channel.id}`,
          authorName: gt`Channel · ${{ count: channel.members.length }} members`,
          text: channel.title || channel.name,
          snippet: channel.title || channel.name,
          createdAt: channel.createdAt,
        }))
    : [];

  const combinedLibraryEntries: OpenBotLibraryEntry[] = [];
  const seenLibraryIds = new Set<string>();
  for (const entry of remoteFileEntries) {
    if (seenLibraryIds.has(entry.id)) continue;
    seenLibraryIds.add(entry.id);
    combinedLibraryEntries.push(entry);
  }
  for (const entry of librarySnapshot?.entries ?? []) {
    if (seenLibraryIds.has(entry.id)) continue;
    if (effectiveBotId !== "all" && entry.ownerId !== effectiveBotId) continue;
    const hay =
      `${entry.name} ${entry.relativePath} ${ownerNameById.get(entry.ownerId) ?? entry.ownerId}`.toLowerCase();
    if (!activeNeedle || !hay.includes(activeNeedle)) continue;
    seenLibraryIds.add(entry.id);
    combinedLibraryEntries.push(entry);
  }

  const attachmentMessageHits: ExtendedSearchHit[] = [];
  const seenAttachmentKeys = new Set<string>();
  if (isSearching) {
    for (const hit of hits) {
      if (hit.kind !== "channel" && hit.kind !== "dm") continue;
      for (const match of hit.text.matchAll(/\[attachment:([^\]|]+)(?:\|([^\]]*))?\]/giu)) {
        const attachmentName = (match[2] || match[1] || "").trim();
        if (attachmentName && attachmentName.toLowerCase().includes(activeNeedle)) {
          const dedupeKey = `${hit.kind}:${hit.conversationId}:${hit.messageId}:${attachmentName}`;
          if (!seenAttachmentKeys.has(dedupeKey)) {
            seenAttachmentKeys.add(dedupeKey);
            attachmentMessageHits.push({
              kind: "file",
              conversationId: `${hit.conversationId}:${attachmentName}`,
              conversationTitle: attachmentName,
              agentId: hit.agentId,
              messageId: hit.messageId,
              authorName: `${hit.authorName} · ${hit.conversationTitle}`,
              text: hit.snippet || hit.text,
              snippet: hit.snippet || hit.text,
              createdAt: hit.createdAt,
              isAttachment: true,
              jumpTarget: {
                conversationKind: hit.kind,
                conversationId: hit.conversationId,
                messageId: hit.messageId,
              },
            });
          }
        }
      }
    }
  }

  const localFileHits: readonly ExtendedSearchHit[] = isSearching
    ? [
        ...attachmentMessageHits,
        ...combinedLibraryEntries.slice(0, 25).map((entry) => ({
          kind: "file" as const,
          conversationId: entry.id,
          conversationTitle: entry.name,
          agentId: entry.ownerId === "code" ? null : entry.ownerId,
          messageId: entry.id,
          authorName:
            ownerNameById.get(entry.ownerId) ?? botNameById.get(entry.ownerId) ?? entry.ownerId,
          text: entry.relativePath,
          snippet: entry.relativePath,
          createdAt: entry.updatedAt,
          isAttachment: entry.source === "attachment",
        })),
      ]
    : [];

  const openBotRoutineHits: readonly ExtendedSearchHit[] = isSearching
    ? (routineCalendar?.routines ?? [])
        .filter((routine) => {
          if (effectiveBotId !== "all") {
            if (routine.owner.kind === "agent" && routine.owner.agentId !== effectiveBotId) {
              return false;
            }
            if (routine.owner.kind === "channel") {
              const ch = channelById.get(routine.owner.channelId);
              if (!ch || !ch.members.some((member) => member.agentId === effectiveBotId)) {
                return false;
              }
            }
          }
          const ownerLabel =
            routine.owner.kind === "agent"
              ? (botNameById.get(routine.owner.agentId) ?? routine.owner.agentId)
              : `#${channelById.get(routine.owner.channelId)?.name ?? routine.owner.channelId}`;
          const hay = `${routine.name} ${ownerLabel} ${routine.timezone}`.toLowerCase();
          return hay.includes(activeNeedle);
        })
        .slice(0, 20)
        .map((routine) => {
          const ownerLabel =
            routine.owner.kind === "agent"
              ? (botNameById.get(routine.owner.agentId) ?? routine.owner.agentId)
              : `#${channelById.get(routine.owner.channelId)?.name ?? routine.owner.channelId}`;
          return {
            kind: "scheduled" as const,
            conversationId: routine.id,
            conversationTitle: routine.name,
            agentId: routine.owner.kind === "agent" ? routine.owner.agentId : null,
            messageId: `routine:${routine.id}`,
            authorName: routine.active
              ? gt`${{ owner: ownerLabel }} · Active`
              : gt`${{ owner: ownerLabel }} · Paused`,
            text: routine.timezone,
            snippet: `${ownerLabel} · ${routine.timezone}`,
            createdAt: new Date().toISOString(),
            source: "openbot-routine" as const,
          };
        })
    : [];

  const localScheduledHits: readonly ExtendedSearchHit[] =
    isSearching && effectiveBotId === "all"
      ? (scheduledSnapshot?.tasks ?? [])
          .filter((task) => {
            const hay = `${task.title} ${task.prompt} ${task.schedule.type}`.toLowerCase();
            return hay.includes(activeNeedle);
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
            source: "scheduled-task" as const,
          }))
      : [];

  const allCombinedHits: readonly ExtendedSearchHit[] = [
    ...channelNameHits,
    ...hits,
    ...localFileHits,
    ...openBotRoutineHits,
    ...localScheduledHits,
  ];
  const combinedTotal =
    channelNameHits.length +
    total +
    localFileHits.length +
    openBotRoutineHits.length +
    localScheduledHits.length;
  const visibleHits = allCombinedHits.filter((entry) => matchesKindFilter(entry, kindFilter));
  const clampedActiveIndex =
    visibleHits.length === 0 ? 0 : Math.min(activeIndex, visibleHits.length - 1);

  const scrollActiveResultIntoView = (index: number) => {
    const element = listContainerRef.current?.querySelector<HTMLElement>(
      `[data-search-result-index="${index}"]`,
    );
    element?.scrollIntoView({ block: "nearest" });
  };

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
  const matchingWorkspaceActions = workspaceQuickActions.slice(0, 6);
  const matchingDirectBots = activeBots
    .filter((bot) => effectiveBotId === "all" || bot.id === effectiveBotId)
    .slice(0, 6);
  const matchingBrowseChannels = activeChannels
    .filter(
      (channel) =>
        effectiveBotId === "all" ||
        channel.members.some((member) => member.agentId === effectiveBotId),
    )
    .slice(0, 6);
  const matchingOpenBotRoutines = (routineCalendar?.routines ?? [])
    .filter((routine) => {
      if (effectiveBotId === "all") return true;
      if (routine.owner.kind === "agent") return routine.owner.agentId === effectiveBotId;
      const ch = channelById.get(routine.owner.channelId);
      return ch ? ch.members.some((member) => member.agentId === effectiveBotId) : false;
    })
    .slice(0, 5);
  const matchingScheduledTasks =
    effectiveBotId === "all" ? (scheduledSnapshot?.tasks ?? []).slice(0, 5) : [];

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (isSearching && visibleHits.length > 0) {
            const target = visibleHits[clampedActiveIndex];
            if (target) {
              handleOpenHit(target);
              return;
            }
          }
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
              {loading ? (
                <LoaderCircleIcon
                  className="size-3.5 animate-spin text-muted-foreground"
                  aria-hidden
                />
              ) : (
                <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
              )}
            </InputGroupAddon>
            <InputGroupInput
              autoFocus
              aria-label={gt`Search all bot and channel conversations`}
              placeholder={gt`Search channels, messages, files, attachments, and routines…`}
              value={query}
              onChange={(event) => {
                const nextValue = event.target.value;
                setQuery(nextValue);
                setActiveIndex(0);
                if (!nextValue.trim()) {
                  searchSeqRef.current += 1;
                  setSubmittedQuery("");
                  setHits([]);
                  setRemoteFileEntries([]);
                  setNextCursor(null);
                  setTotal(0);
                  setError(null);
                  setLoading(false);
                  setLoadingMore(false);
                  setHasSearched(false);
                }
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || !isSearching || visibleHits.length === 0) {
                  return;
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  const next = (clampedActiveIndex + 1) % visibleHits.length;
                  setActiveIndex(next);
                  scrollActiveResultIntoView(next);
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  const next = (clampedActiveIndex - 1 + visibleHits.length) % visibleHits.length;
                  setActiveIndex(next);
                  scrollActiveResultIntoView(next);
                }
              }}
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
                    setRemoteFileEntries([]);
                    setNextCursor(null);
                    setTotal(0);
                    setError(null);
                    setHasSearched(false);
                    setActiveIndex(0);
                  }}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <Button type="submit" size="sm" disabled={loading || !query.trim()}>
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
                setRemoteFileEntries([]);
                setNextCursor(null);
                setTotal(0);
                setHasSearched(false);
                setActiveIndex(0);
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
            setActiveIndex(0);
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
              { id: "scheduled", label: gt`Routines` },
            ] as const
          ).map((tab) => (
            <Button
              key={tab.id}
              type="button"
              size="xs"
              variant={kindFilter === tab.id ? "secondary" : "ghost"}
              aria-pressed={kindFilter === tab.id}
              onClick={() => {
                setKindFilter(tab.id);
                setActiveIndex(0);
              }}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {isSearching && hasSearched ? (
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

      {!isSearching ? (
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

          {matchingBrowseChannels.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <HashIcon className="size-3" aria-hidden />
                <T>Channels</T>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {matchingBrowseChannels.map((channel) => (
                  <button
                    key={channel.id}
                    type="button"
                    onClick={() => {
                      close();
                      void navigate({
                        to: "/channels/$environmentId/$channelId",
                        params: {
                          environmentId: activeEnv.environmentId,
                          channelId: channel.id,
                        },
                      });
                    }}
                    className="flex items-center gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent/50"
                  >
                    <HashIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">
                        {channel.name}
                      </span>
                      {channel.title ? (
                        <span className="block truncate text-2xs text-muted-foreground">
                          {channel.title}
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))}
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

          {matchingOpenBotRoutines.length > 0 || matchingScheduledTasks.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <CalendarClockIcon className="size-3" aria-hidden />
                <T>Routines</T>
              </div>
              <div className="space-y-1">
                {matchingOpenBotRoutines.map((routine) => (
                  <button
                    key={routine.id}
                    type="button"
                    onClick={() => {
                      close();
                      openOpenBotWorkspaceModal("schedule", { itemId: routine.id });
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/50"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {routine.name}
                    </span>
                    <Badge size="sm" variant={routine.active ? "success" : "outline"}>
                      {routine.active ? <T>Active</T> : <T>Paused</T>}
                    </Badge>
                  </button>
                ))}
                {matchingScheduledTasks.map((task) => (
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
              Start typing to search across channels, messages, bot DMs, task threads, files,
              attachments, and routines.
            </T>
          </div>
        </div>
      ) : visibleHits.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
          {loading ? <T>Searching…</T> : <T>No matching conversations found.</T>}
        </div>
      ) : (
        <ul
          ref={listContainerRef}
          role="listbox"
          aria-label={gt`Search results`}
          className="max-h-[52vh] space-y-2 overflow-y-auto pr-1"
        >
          {visibleHits.map((hit, index) => {
            const meta = kindMeta(hit, gt);
            const isActive = index === clampedActiveIndex;
            return (
              <li
                key={hitKey(hit)}
                role="option"
                aria-selected={isActive}
                data-search-result-index={index}
              >
                <button
                  type="button"
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => handleOpenHit(hit)}
                  className={cn(
                    "w-full rounded-lg border p-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                    isActive
                      ? "border-ring bg-accent/70"
                      : "border-border bg-background/70 hover:bg-accent/50",
                  )}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant={meta.variant}>
                      {hit.kind === "channel" || hit.kind === "channel-match" ? (
                        <HashIcon className="size-3" aria-hidden />
                      ) : hit.kind === "dm" ? (
                        <MessageSquareIcon className="size-3" aria-hidden />
                      ) : hit.kind === "file" ? (
                        hit.isAttachment ? (
                          <PaperclipIcon className="size-3" aria-hidden />
                        ) : (
                          <FileTextIcon className="size-3" aria-hidden />
                        )
                      ) : hit.kind === "scheduled" ? (
                        <CalendarClockIcon className="size-3" aria-hidden />
                      ) : (
                        <ListTodoIcon className="size-3" aria-hidden />
                      )}
                      <span>{meta.label}</span>
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                      {renderHighlightedSnippet(hit.conversationTitle, submittedQuery || query)}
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
                    {renderHighlightedSnippet(hit.snippet || hit.text, submittedQuery || query)}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {isSearching && nextCursor !== null ? (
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
            <T>Search across all channels, bot DMs, files, routines, and agent task threads.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <OpenBotGlobalSearchContent environments={environments} close={close} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
