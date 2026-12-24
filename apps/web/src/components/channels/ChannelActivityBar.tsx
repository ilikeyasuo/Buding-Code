import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotChannelStepKind,
  OpenBotChannelThread,
  OpenBotChannelWorkStep,
} from "@t3tools/contracts/openbotChannels";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleStopIcon,
  FilePenLineIcon,
  GlobeIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { botLook, MemberAvatar } from "./ChannelAvatar";

function StepKindIcon(props: {
  readonly kind: OpenBotChannelStepKind;
  readonly className?: string;
}) {
  switch (props.kind) {
    case "thinking":
      return <BrainIcon aria-hidden className={props.className} />;
    case "command":
      return <TerminalIcon aria-hidden className={props.className} />;
    case "file_change":
      return <FilePenLineIcon aria-hidden className={props.className} />;
    case "file_search":
      return <SearchIcon aria-hidden className={props.className} />;
    case "web_search":
      return <GlobeIcon aria-hidden className={props.className} />;
    case "subagent":
      return <BotIcon aria-hidden className={props.className} />;
    case "tool":
      return <WrenchIcon aria-hidden className={props.className} />;
  }
}

function WorkStepRow(props: {
  readonly step: OpenBotChannelWorkStep;
  readonly botName: string | null;
  readonly isLatestRunning: boolean;
}) {
  const { step, botName, isLatestRunning } = props;
  return (
    <li className="flex flex-col text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
          {step.status === "running" ? (
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
          ) : step.status === "completed" ? (
            <CheckIcon aria-hidden className="size-3 text-muted-foreground" />
          ) : (
            <span aria-hidden className="size-1.5 rounded-full bg-destructive" />
          )}
        </span>
        <StepKindIcon
          kind={step.kind}
          className={cn(
            "size-3 shrink-0",
            step.status === "failed"
              ? "text-destructive"
              : isLatestRunning
                ? "text-foreground"
                : "text-muted-foreground",
          )}
        />
        {botName ? <span className="shrink-0 font-medium text-foreground">{botName}</span> : null}
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            step.status === "failed"
              ? "text-destructive"
              : isLatestRunning
                ? "font-medium text-foreground"
                : "text-muted-foreground",
          )}
        >
          {step.label}
        </span>
      </div>
      {step.error ? (
        <details className="ms-5 mt-1 text-xs">
          <summary className="cursor-pointer text-destructive">
            <T>Show error</T>
          </summary>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/60 p-2 font-mono text-2xs text-destructive">
            {step.error}
          </pre>
        </details>
      ) : null}
    </li>
  );
}

export function ChannelActivityBar(props: {
  readonly environmentId: EnvironmentId;
  readonly working: readonly string[];
  readonly workingSteps: readonly OpenBotChannelWorkStep[];
  readonly activeRuns: readonly string[];
  readonly bots: readonly OpenBotBot[];
  readonly threads?: ReadonlyArray<OpenBotChannelThread> | undefined;
  readonly stopping: boolean;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  if (
    props.working.length === 0 &&
    props.activeRuns.length === 0 &&
    props.workingSteps.length === 0
  ) {
    return null;
  }

  const nameOf = (id: string) => props.bots.find((bot) => bot.id === id)?.name ?? id;
  const isOpen = open && props.workingSteps.length > 0;
  const latestStep = props.workingSteps.at(-1) ?? null;
  let latestRunningId: string | null = null;
  for (let index = props.workingSteps.length - 1; index >= 0; index -= 1) {
    const step = props.workingSteps[index];
    if (step?.status === "running") {
      latestRunningId = step.id;
      break;
    }
  }
  const actorIds = new Set<string>([
    ...props.working,
    ...props.workingSteps.map((step) => step.agentId),
  ]);
  const multiWorker = actorIds.size > 1;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        {props.working.length > 0 ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
            <span className="inline-flex shrink-0 items-center -space-x-1">
              {props.working.slice(0, 4).map((agentId) => (
                <MemberAvatar
                  key={agentId}
                  id={agentId}
                  name={nameOf(agentId)}
                  {...botLook(props.environmentId, props.bots, agentId)}
                  className="size-4 rounded-full ring-1 ring-background text-3xs"
                />
              ))}
            </span>
            <span
              className={cn("min-w-0 truncate", latestStep ? "max-w-[45%] shrink-0" : "flex-1")}
            >
              {props.working.map((agentId, index) => {
                const threadId = props.threads?.find(
                  (thread) => thread.agentId == agentId,
                )?.threadId;
                return (
                  <Fragment key={agentId}>
                    {index > 0 ? ", " : null}
                    {threadId ? (
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId: props.environmentId, threadId }}
                        className="font-medium text-foreground underline-offset-2 hover:underline"
                      >
                        {nameOf(agentId)}
                      </Link>
                    ) : (
                      <span className="font-medium text-foreground">{nameOf(agentId)}</span>
                    )}
                  </Fragment>
                );
              })}{" "}
              {props.working.length === 1 ? (
                <T context="after a bot's name">is working</T>
              ) : (
                <T context="after several bots' names">are working</T>
              )}
            </span>
            {latestStep ? (
              <>
                <span aria-hidden className="shrink-0 text-muted-foreground/60">
                  ·
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {multiWorker ? `${nameOf(latestStep.agentId)}: ` : ""}
                  {latestStep.label}
                </span>
              </>
            ) : null}
          </div>
        ) : latestStep ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {multiWorker ? `${nameOf(latestStep.agentId)}: ` : ""}
              {latestStep.label}
            </span>
          </div>
        ) : (
          <span className="flex-1" />
        )}
        {props.workingSteps.length > 0 ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={isOpen}
            aria-label={isOpen ? gt`Hide steps` : gt`Show steps`}
            onClick={() => setOpen((current) => !current)}
          >
            <span className="tabular-nums">{props.workingSteps.length}</span>
            {isOpen ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
          </Button>
        ) : null}
        {props.activeRuns.length > 0 ? (
          <Button size="xs" variant="ghost-muted" disabled={props.stopping} onClick={props.onStop}>
            <CircleStopIcon aria-hidden />
            <T>Stop</T>
          </Button>
        ) : null}
      </div>
      {isOpen ? (
        <div
          role="region"
          aria-label={gt`Working steps`}
          className="max-h-56 overflow-y-auto rounded-lg border bg-card/60 px-2.5 py-2"
        >
          <ol className="flex flex-col gap-1.5">
            {props.workingSteps.map((step) => (
              <WorkStepRow
                key={step.id}
                step={step}
                botName={multiWorker ? nameOf(step.agentId) : null}
                isLatestRunning={step.id === latestRunningId}
              />
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
