import { useAtomValue } from "@effect/atom-react";
import type { OpenBotBot } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { part, plural, T, useGT, useLocale, Var } from "gt-react";
import {
  BotIcon,
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Clock3Icon,
  CopyIcon,
  DownloadIcon,
  FlameIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  RotateCcwIcon,
  Share2Icon,
  TrophyIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup } from "../ui/dialog";
import { toastManager } from "../ui/toast";

interface WrappedAgentMetric {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly environmentId: OpenBotEnvironment["environmentId"];
  readonly avatarUrl: string | null;
  readonly avatarHue: OpenBotBot["avatarHue"];
  readonly avatarSeed?: string | undefined;
  readonly threads: number;
}

type WrappedProfileKind =
  | "automator"
  | "dynamicDuo"
  | "teamCaptain"
  | "nightOwl"
  | "earlyBird"
  | "weekendBuilder"
  | "regular";

interface WrappedSummary {
  readonly serverLabel: string;
  readonly totalThreads: number;
  readonly totalChannels: number;
  readonly totalBots: number;
  readonly activeDays: number;
  readonly longestStreak: number;
  readonly busiestDayLabel: string | null;
  readonly busiestDayCount: number;
  readonly peakHour: number;
  readonly weekendShare: number;
  readonly topAgents: readonly WrappedAgentMetric[];
  readonly leadShare: number;
  readonly routineCount: number;
  readonly routineRuns: number;
  readonly profile: WrappedProfileKind;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function computeLongestStreak(dayKeys: ReadonlySet<string>): number {
  if (dayKeys.size === 0) return 0;
  const sorted = [...dayKeys].toSorted();
  let best = 1;
  let current = 1;
  for (let index = 1; index < sorted.length; index += 1) {
    const prev = Date.parse(`${sorted[index - 1]}T00:00:00Z`);
    const next = Date.parse(`${sorted[index]}T00:00:00Z`);
    if (next - prev === 86_400_000) {
      current += 1;
      if (current > best) best = current;
    } else {
      current = 1;
    }
  }
  return best;
}

function resolveProfile(input: {
  readonly routineRuns: number;
  readonly totalBots: number;
  readonly leadShare: number;
  readonly peakHour: number;
  readonly weekendShare: number;
}): WrappedProfileKind {
  if (input.routineRuns >= 10) return "automator";
  if (input.totalBots >= 4 && input.leadShare < 0.5) return "teamCaptain";
  if (input.totalBots >= 1 && input.leadShare >= 0.65) return "dynamicDuo";
  if (input.weekendShare >= 0.35) return "weekendBuilder";
  if (input.peakHour >= 22 || input.peakHour < 6) return "nightOwl";
  if (input.peakHour >= 5 && input.peakHour < 10) return "earlyBird";
  return "regular";
}

function useEnvironmentRoutineTotals(environments: readonly OpenBotEnvironment[]) {
  const [range] = useState(() => {
    const to = new Date();
    // Server enforces INPUT_LIMITS.routineCalendarDays = 44; stay within window.
    const from = new Date(to.getTime() - 42 * 86_400_000);
    return { from: from.toISOString(), to: to.toISOString() };
  });
  const totalsAtom = Atom.make((get) => {
    let routineCount = 0;
    let routineRuns = 0;
    for (const env of environments) {
      const calendarResult = get(
        serverEnvironment.openbotRoutineCalendar({
          environmentId: env.environmentId,
          input: range,
        }),
      );
      const data = AsyncResult.getOrElse(calendarResult, () => null);
      if (data) {
        routineCount += data.routines.length;
        routineRuns += data.runs.length;
      }
    }
    return { routineCount, routineRuns };
  });
  return useAtomValue(totalsAtom);
}

function buildWrappedSummary(
  environments: readonly OpenBotEnvironment[],
  threads: ReturnType<typeof useQuietThreadShells>,
  routineTotals: { readonly routineCount: number; readonly routineRuns: number },
  locale: string,
  gt: ReturnType<typeof useGT>,
): WrappedSummary {
  const envIds = new Set(environments.map((env) => env.environmentId));
  const botByProject = new Map<string, WrappedAgentMetric>();
  let totalChannels = 0;

  for (const env of environments) {
    const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
    const channels = (AsyncResult.getOrElse(env.channels, () => null)?.channels ?? []).filter(
      (ch) => !ch.archived,
    );
    totalChannels += channels.length;
    for (const bot of bots) {
      botByProject.set(`${env.environmentId}:${bot.projectId}`, {
        id: bot.id,
        name: bot.name,
        title: bot.title,
        environmentId: env.environmentId,
        avatarUrl: bot.avatarUrl,
        avatarHue: bot.avatarHue,
        avatarSeed: bot.avatarSeed,
        threads: 0,
      });
    }
  }

  const dayCounts = new Map<string, number>();
  const hourCounts = Array.from({ length: 24 }, () => 0);
  const agentThreadCounts = new Map<string, number>();
  let weekendEvents = 0;
  let totalThreads = 0;

  for (const thread of threads) {
    if (!envIds.has(thread.environmentId)) continue;
    const projectKey = `${thread.environmentId}:${thread.projectId}`;
    const agent = botByProject.get(projectKey);
    if (!agent) continue;
    totalThreads += 1;
    agentThreadCounts.set(projectKey, (agentThreadCounts.get(projectKey) ?? 0) + 1);
    const parsed = new Date(thread.updatedAt);
    if (!Number.isNaN(parsed.getTime())) {
      const dayKey = parsed.toISOString().slice(0, 10);
      dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);
      const hour = parsed.getHours();
      hourCounts[hour] = (hourCounts[hour] ?? 0) + 1;
      const dow = parsed.getDay();
      if (dow === 0 || dow === 6) weekendEvents += 1;
    }
  }

  const topAgents = [...botByProject.entries()]
    .map(([key, agent]) => ({ ...agent, threads: agentThreadCounts.get(key) ?? 0 }))
    .toSorted((left, right) => right.threads - left.threads || left.name.localeCompare(right.name));

  let busiestKey: string | null = null;
  let busiestDayCount = 0;
  for (const [key, count] of dayCounts.entries()) {
    if (count > busiestDayCount) {
      busiestKey = key;
      busiestDayCount = count;
    }
  }

  const peakHour = hourCounts.reduce(
    (best, count, hour) => (count > (hourCounts[best] ?? 0) ? hour : best),
    10,
  );
  const totalBotThreads = topAgents.reduce((sum, entry) => sum + entry.threads, 0);
  const leadShare =
    totalBotThreads > 0 && topAgents[0] ? topAgents[0].threads / totalBotThreads : 0;
  const weekendShare = totalThreads > 0 ? weekendEvents / totalThreads : 0;
  const busiestDayLabel = busiestKey
    ? new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(
        new Date(`${busiestKey}T12:00:00Z`),
      )
    : null;

  const fallbackWorkspaceLabel = gt`Workspace`;
  const multiWorkspaceLabel = gt`${{ count: environments.length }} workspaces`;

  return {
    serverLabel:
      environments.length === 1
        ? (environments[0]?.label ?? fallbackWorkspaceLabel)
        : multiWorkspaceLabel,
    totalThreads,
    totalChannels,
    totalBots: topAgents.length,
    activeDays: dayCounts.size,
    longestStreak: computeLongestStreak(new Set(dayCounts.keys())),
    busiestDayLabel,
    busiestDayCount,
    peakHour,
    weekendShare,
    topAgents: topAgents.slice(0, 5),
    leadShare,
    routineCount: routineTotals.routineCount,
    routineRuns: routineTotals.routineRuns,
    profile: resolveProfile({
      routineRuns: routineTotals.routineRuns,
      totalBots: topAgents.length,
      leadShare,
      peakHour,
      weekendShare,
    }),
  };
}

function downloadShareCardPng(summary: WrappedSummary, profileTitle: string, peakHourText: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
  grad.addColorStop(0, "#111827");
  grad.addColorStop(0.55, "#1e1b4b");
  grad.addColorStop(1, "#0f172a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.beginPath();
  ctx.roundRect(64, 64, 952, 1222, 40);
  ctx.fill();

  ctx.fillStyle = "#a5b4fc";
  ctx.font = "600 30px system-ui, -apple-system, sans-serif";
  ctx.fillText("OPENBOT WRAPPED", 120, 150);

  ctx.fillStyle = "#ffffff";
  ctx.font = "700 68px system-ui, -apple-system, sans-serif";
  ctx.fillText(profileTitle, 120, 250);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "400 32px system-ui, -apple-system, sans-serif";
  ctx.fillText(summary.serverLabel, 120, 310);

  const stats: ReadonlyArray<readonly [string, string]> = [
    ["BOTS", String(summary.totalBots)],
    ["CONVERSATIONS", String(summary.totalThreads)],
    ["ACTIVE DAYS", String(summary.activeDays)],
    ["LONGEST STREAK", `${summary.longestStreak}d`],
    ["ROUTINES", String(summary.routineCount)],
    ["PEAK HOUR", peakHourText],
  ];
  stats.forEach(([label, value], index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = 120 + col * 430;
    const y = 420 + row * 190;
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.roundRect(x, y, 390, 150, 24);
    ctx.fill();
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 22px system-ui, -apple-system, sans-serif";
    ctx.fillText(label, x + 28, y + 48);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 54px system-ui, -apple-system, sans-serif";
    ctx.fillText(value, x + 28, y + 118);
  });

  if (summary.topAgents[0]) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 24px system-ui, -apple-system, sans-serif";
    ctx.fillText("TOP BOT", 120, 1055);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 48px system-ui, -apple-system, sans-serif";
    ctx.fillText(summary.topAgents[0].name, 120, 1118);
  }

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "openbot-wrapped.png";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

const SLIDE_IDS = ["intro", "activity", "roster", "automation", "rhythm", "reveal"] as const;
const SLIDE_DURATION_MS = 6500;

export default function WrappedDialog({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const ownerWindow = useOwnerWindow();
  const threads = useQuietThreadShells();
  const routineTotals = useEnvironmentRoutineTotals(environments);
  const summary = buildWrappedSummary(environments, threads, routineTotals, locale, gt);
  const [slideIndex, setSlideIndex] = useState(0);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());

  const totalSlides = SLIDE_IDS.length;
  const activeSlide = SLIDE_IDS[slideIndex] ?? "intro";

  const goPrev = () => setSlideIndex((current) => Math.max(0, current - 1));
  const goNext = () => setSlideIndex((current) => Math.min(totalSlides - 1, current + 1));
  const replay = () => {
    setSlideIndex(0);
    setPlaying(!prefersReducedMotion());
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-advance Wrapped story slides while playing and support Left/Right arrow navigation.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSlideIndex((current) => Math.max(0, current - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setSlideIndex((current) => Math.min(totalSlides - 1, current + 1));
      } else if (event.key === " ") {
        if (
          event.target instanceof Element &&
          event.target.closest(
            'button,a,input,textarea,select,[role="button"],[contenteditable="true"]',
          )
        ) {
          return;
        }
        event.preventDefault();
        setPlaying((current) => !current);
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown);
  }, [ownerWindow, totalSlides]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Advance Wrapped story timer when playback is active and not on the final share slide.
  useEffect(() => {
    if (!playing || slideIndex >= totalSlides - 1) return;
    const timer = ownerWindow.setTimeout(() => {
      setSlideIndex((current) => Math.min(totalSlides - 1, current + 1));
    }, SLIDE_DURATION_MS);
    return () => ownerWindow.clearTimeout(timer);
  }, [ownerWindow, playing, slideIndex, totalSlides]);

  const peakHourText = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2026, 0, 1, summary.peakHour)));

  const profileTitle = (() => {
    switch (summary.profile) {
      case "automator":
        return gt`The Automator`;
      case "dynamicDuo":
        return gt`Dynamic Duo`;
      case "teamCaptain":
        return gt`Team Captain`;
      case "nightOwl":
        return gt`Night Owl`;
      case "earlyBird":
        return gt`Early Bird`;
      case "weekendBuilder":
        return gt`Weekend Builder`;
      case "regular":
        return gt`Steady Builder`;
    }
  })();

  const profileLine = (() => {
    switch (summary.profile) {
      case "automator":
        return gt`Your routines keep work moving even when you step away.`;
      case "dynamicDuo":
        return gt`You found a go-to bot and built real momentum together.`;
      case "teamCaptain":
        return gt`You coordinate a whole roster of bots across channels and tasks.`;
      case "nightOwl":
        return gt`Your sharpest sessions kick in after everyone else signs off.`;
      case "earlyBird":
        return gt`You start early and ship before the day heats up.`;
      case "weekendBuilder":
        return gt`Weekends are when your best ideas come to life.`;
      case "regular":
        return gt`Consistent daily sessions keep your workspace moving forward.`;
    }
  })();

  const copySummary = async () => {
    const lines = [
      `OpenBot Wrapped: ${summary.serverLabel}`,
      `${profileTitle}: ${profileLine}`,
      `${gt`Bots`}: ${summary.totalBots} · ${gt`Channels`}: ${summary.totalChannels} · ${gt`Conversations`}: ${summary.totalThreads}`,
      `${gt`Active days`}: ${summary.activeDays} · ${gt`Longest streak`}: ${summary.longestStreak}d · ${gt`Peak hour`}: ${peakHourText}`,
      summary.topAgents[0] ? `${gt`Top bot`}: ${summary.topAgents[0].name}` : "",
    ].filter(Boolean);
    await navigator.clipboard.writeText(lines.join("\n")).catch(() => undefined);
    toastManager.add({ type: "success", title: gt`Recap summary copied` });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-xl" showCloseButton={false}>
        <DialogPanel>
          <div className="flex min-h-[28rem] flex-col justify-between gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground">
            <div className="space-y-4">
              <div
                className="flex items-center gap-1.5"
                role="tablist"
                aria-label={gt`Recap slides`}
              >
                {SLIDE_IDS.map((id, index) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={index === slideIndex}
                    aria-label={gt`Slide ${{ number: index + 1 }}`}
                    onClick={() => setSlideIndex(index)}
                    className="h-1 flex-1 rounded-full bg-muted transition-colors hover:bg-muted-foreground/40"
                  >
                    <span
                      className={
                        index <= slideIndex
                          ? "block h-full w-full rounded-full bg-primary"
                          : "block h-full w-0 rounded-full bg-primary"
                      }
                    />
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <TrophyIcon className="size-3.5 text-primary" aria-hidden />
                  <span className="text-foreground">
                    <T>Wrapped Recap</T>
                  </span>
                  <span aria-hidden>·</span>
                  <span className="truncate">{summary.serverLabel}</span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={playing ? gt`Pause recap` : gt`Play recap`}
                    onClick={() => setPlaying((current) => !current)}
                  >
                    {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Close recap`}
                    onClick={close}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              </div>
            </div>

            <div className="my-4 flex flex-1 flex-col justify-center gap-4">
              {activeSlide === "intro" ? (
                <div className="space-y-3">
                  <Badge variant="secondary">
                    <T>Workspace highlights</T>
                  </Badge>
                  <h2 className="text-3xl font-bold tracking-tight">
                    <T>Your OpenBot Wrapped is ready.</T>
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    <T>
                      A snapshot of how you and your bots worked together across{" "}
                      <Var>{summary.totalBots}</Var> bots, <Var>{summary.totalChannels}</Var>{" "}
                      channels, and <Var>{summary.totalThreads}</Var> conversations.
                    </T>
                  </p>
                </div>
              ) : activeSlide === "activity" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <FlameIcon className="size-4 text-primary" aria-hidden />
                    <T>Momentum & streak</T>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border bg-muted/40 p-4">
                      <div className="text-3xl font-bold tabular-nums">{summary.activeDays}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Active days</T>
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/40 p-4">
                      <div className="text-3xl font-bold tabular-nums">
                        {gt`${{ days: summary.longestStreak }}d`}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Longest streak</T>
                      </div>
                    </div>
                  </div>
                  {summary.busiestDayLabel ? (
                    <p className="text-sm text-muted-foreground">
                      <T>
                        Your busiest day was <Var>{summary.busiestDayLabel}</Var> with{" "}
                        <Var>{summary.busiestDayCount}</Var> active conversations.
                      </T>
                    </p>
                  ) : null}
                </div>
              ) : activeSlide === "roster" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <BotIcon className="size-4 text-primary" aria-hidden />
                    <T>Top bots</T>
                  </div>
                  {summary.topAgents.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      <T>Start chatting with a bot to build your roster highlights.</T>
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {summary.topAgents.map((agent, index) => (
                        <li
                          key={`${agent.environmentId}:${agent.id}`}
                          className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2"
                        >
                          <span className="w-5 text-xs font-semibold text-muted-foreground tabular-nums">
                            #{index + 1}
                          </span>
                          <MemberAvatar
                            id={agent.id}
                            name={agent.name}
                            environmentId={agent.environmentId}
                            avatarUrl={agent.avatarUrl}
                            avatarHue={agent.avatarHue}
                            avatarSeed={agent.avatarSeed}
                            className="size-8 rounded-lg text-xs"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold">{agent.name}</div>
                            {agent.title ? (
                              <div className="truncate text-xs text-muted-foreground">
                                {agent.title}
                              </div>
                            ) : null}
                          </div>
                          <span className="text-xs font-medium text-muted-foreground tabular-nums">
                            {gt`${plural(
                              { count: agent.threads },
                              {
                                one: part`${{ count: agent.threads }} chat`,
                                other: part`${{ count: agent.threads }} chats`,
                              },
                            )}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : activeSlide === "automation" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <RepeatIcon className="size-4 text-primary" aria-hidden />
                    <T>Routines & automation</T>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border bg-muted/40 p-4">
                      <div className="text-3xl font-bold tabular-nums">{summary.routineCount}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Scheduled routines</T>
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/40 p-4">
                      <div className="text-3xl font-bold tabular-nums">{summary.routineRuns}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Runs in last 42 days</T>
                      </div>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {summary.routineRuns > 0 ? (
                      <T>Your scheduled routines handled recurring work automatically.</T>
                    ) : (
                      <T>Schedule a bot routine to automate recurring briefs and checks.</T>
                    )}
                  </p>
                </div>
              ) : activeSlide === "rhythm" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <Clock3Icon className="size-4 text-primary" aria-hidden />
                    <T>Daily rhythm</T>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-5">
                    <div className="text-xs text-muted-foreground">
                      <T>Peak hour</T>
                    </div>
                    <div className="mt-1 text-4xl font-bold tabular-nums">{peakHourText}</div>
                    <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                      <CalendarDaysIcon className="size-3.5" aria-hidden />
                      <T>
                        <Var>{Math.round(summary.weekendShare * 100)}</Var>% of activity happened on
                        weekends
                      </T>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <Share2Icon className="size-4 text-primary" aria-hidden />
                    <T>Your builder profile</T>
                  </div>
                  <h2 className="text-3xl font-bold tracking-tight">{profileTitle}</h2>
                  <p className="text-sm text-muted-foreground">{profileLine}</p>
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      onClick={() => downloadShareCardPng(summary, profileTitle, peakHourText)}
                    >
                      <DownloadIcon aria-hidden />
                      <T>Download card (PNG)</T>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void copySummary()}
                    >
                      <CopyIcon aria-hidden />
                      <T>Copy summary</T>
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={replay}>
                      <RotateCcwIcon aria-hidden />
                      <T>Replay</T>
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border pt-3">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={slideIndex === 0}
                onClick={goPrev}
              >
                <ChevronLeftIcon aria-hidden />
                <T>Previous</T>
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                {slideIndex + 1} / {totalSlides}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={slideIndex >= totalSlides - 1}
                onClick={goNext}
              >
                <T>Next</T>
                <ChevronRightIcon aria-hidden />
              </Button>
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
