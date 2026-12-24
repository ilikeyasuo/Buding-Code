import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useLocale, Var } from "gt-react";
import { CalendarClockIcon, PauseIcon, PlayIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { openOpenBotWorkspaceModal } from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard, type OpenBotCardStatus } from "./OpenBotChatCard";
import type { OpenBotRoutineCardData } from "./parseOpenBotChatCards";

export interface RoutineChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly data: OpenBotRoutineCardData;
  readonly botId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
}

const EMPTY_ROUTINE_RESULT_ATOM = Atom.make<null>(null).pipe(
  Atom.withLabel("openbot-routine-card-empty"),
);

function formatNextRun(
  raw: string | null | undefined,
  locale: string,
  timeZone?: string,
): string | null {
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }
}

export function RoutineChatCard({ environmentId, data, botId, channelId }: RoutineChatCardProps) {
  const gt = useGT();
  const locale = useLocale();
  const initialChannelId = data.channelId ?? channelId ?? null;
  const initialBotId = data.agentId ?? botId ?? null;
  const initialTarget = initialChannelId
    ? { channelId: initialChannelId }
    : initialBotId
      ? { botId: initialBotId }
      : null;

  const routinesResult = useAtomValue(
    initialTarget
      ? serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: initialTarget })
      : EMPTY_ROUTINE_RESULT_ATOM,
  );
  const canManage = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    label: "update routine",
    reportFailure: false,
  });

  const [localActive, setLocalActive] = useState<boolean | null>(null);
  const [busyAction, setBusyAction] = useState<"toggle" | "test" | null>(null);
  const [statusMessage, setStatusMessage] = useState<OpenBotCardStatus | undefined>(undefined);

  const liveEntry =
    routinesResult && AsyncResult.isSuccess(routinesResult)
      ? routinesResult.value.routines.find((entry) => entry.id === data.routineId)
      : undefined;

  const routineName = liveEntry?.name ?? data.routineName;
  const active = localActive ?? liveEntry?.active ?? data.active ?? true;
  const timezone = liveEntry?.timezone ?? data.timezone;
  const nextRunFormatted = formatNextRun(
    liveEntry?.trigger.nextRunAt ?? data.nextRunAt,
    locale,
    timezone,
  );

  const targetPayload = initialTarget;

  const handleToggleActive = async () => {
    if (!targetPayload || !canManage || busyAction !== null) return;
    const nextActive = !active;
    setBusyAction("toggle");
    setStatusMessage({ kind: "busy", text: gt`Saving…` });
    const result = await changeRoutine({
      environmentId,
      input: {
        ...targetPayload,
        change: {
          _tag: "update",
          routineId: data.routineId,
          active: nextActive,
        },
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setLocalActive(nextActive);
      setStatusMessage({
        kind: "done",
        text: nextActive ? gt`Routine enabled` : gt`Routine paused`,
      });
      return;
    }
    setStatusMessage({ kind: "error", text: gt`Could not update routine status.` });
  };

  const handleTestRun = async () => {
    if (!targetPayload || !canManage || busyAction !== null) return;
    setBusyAction("test");
    setStatusMessage({ kind: "busy", text: gt`Triggering routine…` });
    const result = await changeRoutine({
      environmentId,
      input: {
        ...targetPayload,
        change: {
          _tag: "test",
          routineId: data.routineId,
        },
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setStatusMessage({ kind: "done", text: gt`Test run started` });
      toastManager.add({
        type: "success",
        title: gt`Started test run for "${{ name: routineName }}"`,
      });
      return;
    }
    setStatusMessage({ kind: "error", text: gt`Could not trigger routine.` });
  };

  const footerStatus: OpenBotCardStatus | undefined =
    statusMessage ??
    (nextRunFormatted && active
      ? {
          kind: "note",
          text: timezone
            ? gt`Next run: ${{ when: nextRunFormatted }} · ${{ timezone }}`
            : gt`Next run: ${{ when: nextRunFormatted }}`,
        }
      : !active
        ? { kind: "note", text: gt`Paused` }
        : undefined);

  return (
    <OpenBotChatCard
      icon={<CalendarClockIcon className="size-4" />}
      eyebrow={
        data.action === "updated" ? (
          <T>Routine updated</T>
        ) : data.action === "created" ? (
          <T>Routine created</T>
        ) : (
          (data.action ?? "")
        )
      }
      title={routineName}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge size="sm" variant={active ? "success" : "secondary"}>
            {active ? <T>Active</T> : <T>Paused</T>}
          </Badge>
          {data.scheduleLabel ? (
            <Badge size="sm" variant="outline">
              {data.scheduleLabel}
            </Badge>
          ) : null}
          {data.cron ? (
            <span className="font-mono text-2xs text-muted-foreground">{data.cron}</span>
          ) : null}
        </div>
      }
      onOpen={() => openOpenBotWorkspaceModal("schedule")}
      openLabel={gt`Open schedule for ${{ name: routineName }}`}
      status={footerStatus}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {timezone ? (
            <T>
              Timezone: <Var>{timezone}</Var>
            </T>
          ) : null}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {targetPayload ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || busyAction !== null}
                onClick={() => void handleToggleActive()}
              >
                {busyAction === "toggle" ? (
                  <Spinner className="size-3" />
                ) : active ? (
                  <PauseIcon aria-hidden />
                ) : (
                  <PlayIcon aria-hidden />
                )}
                {active ? <T>Pause</T> : <T>Enable</T>}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={!canManage || busyAction !== null}
                onClick={() => void handleTestRun()}
              >
                {busyAction === "test" ? <Spinner className="size-3" /> : <ZapIcon aria-hidden />}
                <T>Test run</T>
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </OpenBotChatCard>
  );
}
