import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useMessages } from "gt-react";
import { ArrowUpRightIcon, ZapIcon } from "lucide-react";

import { useOpenBotEnvironments } from "../../state/botProjects";
import {
  GENERIC_BOT_STARTERS,
  GENERIC_BOT_WELCOME,
  matchBotRolePreset,
} from "../bots/botRolePresets";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";

/** Resolves the OpenBot bot owning `projectRef`, or null for ordinary code projects. */
export function useDraftProjectBot(
  projectRef: ScopedProjectRef | null,
): { readonly environmentId: EnvironmentId; readonly bot: OpenBotBot } | null {
  const environments = useOpenBotEnvironments();
  if (projectRef === null) return null;
  const env = environments.find((entry) => entry.environmentId === projectRef.environmentId);
  if (!env) return null;
  const list = AsyncResult.getOrElse(env.bots, () => null);
  const bot = list?.bots.find((candidate) => candidate.projectId === projectRef.projectId) ?? null;
  return bot ? { environmentId: env.environmentId, bot } : null;
}

export function BotDraftHeadline({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const m = useMessages();
  const preset = matchBotRolePreset(bot);
  const greeting = m(preset ? preset.welcomeGreeting : GENERIC_BOT_WELCOME);

  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-2.5 text-center">
      <MemberAvatar
        id={bot.id}
        name={bot.name}
        environmentId={environmentId}
        avatarUrl={bot.avatarUrl}
        avatarSeed={bot.avatarSeed}
        avatarHue={bot.avatarHue}
        className="size-14"
      />
      <div className="flex flex-wrap items-center justify-center gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">{bot.name}</h1>
        {bot.title.trim().length > 0 ? (
          <Badge variant="outline" size="sm">
            {bot.title}
          </Badge>
        ) : null}
      </div>
      <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">{greeting}</p>
    </div>
  );
}

export function BotDraftStarters({
  bot,
  disabled,
  onPickPrompt,
}: {
  readonly bot: OpenBotBot;
  readonly disabled?: boolean;
  readonly onPickPrompt: (prompt: string) => void;
}) {
  const m = useMessages();
  const preset = matchBotRolePreset(bot);
  const starters = preset ? preset.starters : GENERIC_BOT_STARTERS;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5 px-0.5 text-xs text-muted-foreground">
        <ZapIcon aria-hidden className="size-3.5 shrink-0" />
        <span>
          <T>Quick starters</T>
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {starters.map((starter) => (
          <button
            key={starter.id}
            type="button"
            disabled={disabled}
            onClick={() => onPickPrompt(m(starter.prompt))}
            className="group flex cursor-pointer flex-col gap-1 rounded-xl border border-border/70 bg-card/70 px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-xs font-medium text-foreground">{m(starter.label)}</span>
              <ArrowUpRightIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground"
              />
            </div>
            <span className="line-clamp-2 text-2xs leading-snug text-muted-foreground">
              {m(starter.description)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
