import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotBot } from "@t3tools/contracts";
import {
  marketplaceItems,
  marketplaceResult,
  requestMarketplace,
  type MarketplaceAction,
  type MarketplaceProps,
  type MarketplaceState,
} from "@t3tools/shared/openbotMarketplace";
import { AsyncResult } from "effect/reactivity";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { BotIcon, SearchIcon, StoreIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { toastManager } from "../ui/toast";

type MarketItem = ReturnType<typeof marketplaceItems>[number];

interface GroupedListingCard {
  readonly key: string;
  readonly title: string;
  readonly lines: Array<{ readonly key: string; readonly text: string }>;
  readonly actions: Array<Extract<MarketItem, { kind: "button" }>>;
}

function splitMarketplaceItems(items: ReadonlyArray<MarketItem>, isListingPage: boolean) {
  if (!isListingPage) {
    return { controls: items, cards: [] as GroupedListingCard[] };
  }
  const controls: MarketItem[] = [];
  const cards: GroupedListingCard[] = [];
  let current: GroupedListingCard | null = null;
  for (const item of items) {
    if (item.kind === "text" && item.strong) {
      current = { key: item.key, title: item.text, lines: [], actions: [] };
      cards.push(current);
      continue;
    }
    if (current) {
      if (item.kind === "text") {
        current.lines.push({ key: item.key, text: item.text });
      } else if (item.kind === "button") {
        current.actions.push(item);
      } else {
        controls.push(item);
      }
      continue;
    }
    controls.push(item);
  }
  return { controls, cards };
}

type SelectableBot = Pick<OpenBotBot, "id" | "name"> & { readonly title?: string | null };

function SkillBotPickerDialog({
  skillName,
  bots,
  installing,
  onInstall,
  onClose,
}: {
  readonly skillName: string;
  readonly bots: readonly SelectableBot[];
  readonly installing: boolean;
  readonly onInstall: (botIds: readonly string[]) => Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlyArray<string>>(() =>
    bots.length === 1 ? [bots[0]!.id] : [],
  );

  const needle = search.trim().toLowerCase();
  const shown = needle
    ? bots.filter((bot) => `${bot.name} ${bot.title ?? ""}`.toLowerCase().includes(needle))
    : bots;
  const selectedSet = new Set(selectedIds);
  const allShownSelected = shown.length > 0 && shown.every((bot) => selectedSet.has(bot.id));

  const toggleBot = (botId: string, checked: boolean) => {
    setSelectedIds((current) => {
      if (checked) return current.includes(botId) ? current : [...current, botId];
      return current.filter((id) => id !== botId);
    });
  };

  const toggleAllShown = (checked: boolean) => {
    const shownIds = new Set(shown.map((bot) => bot.id));
    setSelectedIds((current) => {
      if (checked) {
        const next = new Set(current);
        for (const id of shownIds) next.add(id);
        return [...next];
      }
      return current.filter((id) => !shownIds.has(id));
    });
  };

  const singleBotName =
    selectedIds.length === 1 ? bots.find((bot) => bot.id === selectedIds[0])?.name : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !installing) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>
              Install <Var>{skillName}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose which bots should receive this skill.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {bots.length > 4 ? (
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={search}
                  disabled={installing}
                  aria-label={gt`Search bots`}
                  placeholder={gt`Search bots…`}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
            ) : null}

            {shown.length > 1 ? (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                <span className="flex items-center gap-2 font-medium">
                  <Checkbox
                    checked={allShownSelected}
                    disabled={installing}
                    onCheckedChange={(checked) => toggleAllShown(checked === true)}
                  />
                  <span>
                    {needle ? (
                      <T>
                        Select all matches (<Var>{shown.length}</Var>)
                      </T>
                    ) : (
                      <T>
                        Select all bots (<Var>{bots.length}</Var>)
                      </T>
                    )}
                  </span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {selectedIds.length}/{bots.length}
                </span>
              </label>
            ) : null}

            {shown.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                <T>No bots match your search.</T>
              </p>
            ) : (
              <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                {shown.map((bot) => {
                  const checked = selectedSet.has(bot.id);
                  return (
                    <li key={bot.id}>
                      <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-accent/40">
                        <Checkbox
                          checked={checked}
                          disabled={installing}
                          onCheckedChange={(next) => toggleBot(bot.id, next === true)}
                        />
                        <BotIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                        {bot.title?.trim() ? (
                          <Badge variant="outline" size="sm">
                            {bot.title.trim()}
                          </Badge>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={installing} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            disabled={installing || selectedIds.length === 0}
            onClick={() => void onInstall(selectedIds)}
          >
            {installing ? (
              <T>Installing…</T>
            ) : singleBotName ? (
              <T>
                Install on <Var>{singleBotName}</Var>
              </T>
            ) : selectedIds.length > 1 ? (
              gt`Install on ${plural(
                { count: selectedIds.length },
                {
                  one: part`${{ count: selectedIds.length }} bot`,
                  other: part`${{ count: selectedIds.length }} bots`,
                },
              )}`
            ) : (
              <T>Install</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotMarketplace(
  props: MarketplaceProps & {
    environmentId: EnvironmentId;
    onInstall?: () => void;
    defaultOpen?: boolean;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const request = useAtomCommand(serverEnvironment.openBotMarketplace);
  const liveBots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const availableBots: readonly SelectableBot[] =
    props.bots && props.bots.length > 0
      ? props.bots
      : props.incoming && props.incoming.bots.length > 0
        ? props.incoming.bots
        : liveBots;
  const run = async (input: MarketplaceAction) => {
    setErrorText(null);
    if (input._tag == "display") return setState(input.state);
    setBusy(true);
    const result = await requestMarketplace(
      input,
      !state || input._tag == "verify" ? props.incoming?.preview : undefined,
      (command) => request({ environmentId, input: command }),
    );
    setBusy(false);
    if (result._tag != "Success") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag == "installed" && !props.botId && props.onInstall)
      return props.onInstall();
    setState(marketplaceResult(state, input, result.value));
  };
  const installSkillOnBots = async (botIds: readonly string[]) => {
    if (!state || state.page._tag !== "skill" || botIds.length === 0) return;
    const skill = state.page;
    setErrorText(null);
    setBusy(true);
    const errors: string[] = [];
    let installedCount = 0;
    for (const targetBotId of botIds) {
      const result = await request({
        environmentId,
        input: {
          _tag: "installSkill",
          botId: targetBotId,
          skillId: skill.id,
          versionId: skill.versionId,
        },
      });
      if (result._tag === "Success") {
        installedCount += 1;
      } else {
        const botName = availableBots.find((bot) => bot.id === targetBotId)?.name ?? targetBotId;
        const detail = formatEnvironmentQueryError(result.cause, m);
        errors.push(`${botName}: ${detail}`);
      }
    }
    setBusy(false);
    setSkillPickerOpen(false);
    if (errors.length > 0) {
      setErrorText(errors.join(" · "));
    }
    if (installedCount > 0) {
      toastManager.add({
        type: "success",
        title: gt`Installed ${{ name: skill.name }} on ${plural(
          { count: installedCount },
          {
            one: part`${{ count: installedCount }} bot`,
            other: part`${{ count: installedCount }} bots`,
          },
        )}`,
      });
    }
  };
  const opened = useRef(false);
  const previewLink = useEffectEvent(() => {
    void run({ _tag: "account" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resume the inbound link or auto-open the marketplace when this host first grants access.
  useEffect(() => {
    if (opened.current || !allowed || (!props.incoming?.autoOpen && !props.defaultOpen)) return;
    opened.current = true;
    previewLink();
  }, [allowed, props.incoming?.autoOpen, props.defaultOpen]);
  if (!allowed) return null;

  const isListingPage = state?.page._tag === "skills" || state?.page._tag === "agents";
  const isShowingSignIn = Boolean(
    state?.page._tag === "account" && !state.page.email && state.showSignIn,
  );
  const activeSkillPage = state?.page._tag === "skill" ? state.page : null;
  const showMultiBotSkillInstall = Boolean(
    !props.botId && activeSkillPage && (!props.incoming || availableBots.length > 1),
  );
  const allItems = state ? marketplaceItems(state, props, m) : [];
  const { controls, cards } = splitMarketplaceItems(allItems, isListingPage);

  return (
    <section
      className="grid min-w-0 gap-2 rounded-lg border border-border/70 bg-muted/20 p-3"
      aria-busy={busy}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <StoreIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span>
              <T>OpenBot marketplace</T>
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {props.botId ? (
              <T>
                Optional: browse public skills or paste a link to install (no sign-in required).
              </T>
            ) : (
              <T>
                Optional: browse public bots and skills or paste a marketplace link to import (no
                sign-in required).
              </T>
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="shrink-0"
          disabled={busy}
          onClick={() => (state ? setState(null) : void run({ _tag: "account" }))}
        >
          {state ? <T>Collapse</T> : props.incoming ? <T>Preview</T> : <T>OpenBot marketplace</T>}
        </Button>
      </div>
      {state ? (
        <div
          key={state.page._tag}
          className="grid max-h-[28rem] min-w-0 gap-3 overflow-auto rounded-lg border border-border bg-background p-3"
        >
          {isShowingSignIn ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Sign in with your OpenBot account email only if you want to publish bots/skills or
                import private share links.
              </T>
            </p>
          ) : null}
          {errorText ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
            >
              {errorText}
            </p>
          ) : null}
          {controls.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {controls.map((item) => {
                if (item.kind == "field")
                  return (
                    <Input
                      key={item.type}
                      className="min-w-48 flex-1"
                      aria-label={item.label}
                      placeholder={item.label}
                      value={state.value}
                      maxLength={item.maxLength}
                      disabled={busy}
                      type={
                        item.type == "code" ? "password" : item.type == "email" ? "email" : "text"
                      }
                      autoComplete={item.type == "code" ? "one-time-code" : "off"}
                      onChange={(event) => setState({ ...state, value: event.target.value })}
                    />
                  );
                if (item.kind == "text")
                  return (
                    <p
                      key={item.key}
                      className={
                        item.strong
                          ? "w-full text-sm font-medium wrap-anywhere"
                          : "w-full text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere"
                      }
                    >
                      {item.text}
                    </p>
                  );
                return (
                  <Button
                    key={item.key}
                    type="button"
                    size="xs"
                    variant={item.primary ? "default" : "outline"}
                    disabled={busy || item.disabled}
                    onClick={() => void run(item.action)}
                  >
                    {item.label}
                  </Button>
                );
              })}
            </div>
          ) : null}

          {showMultiBotSkillInstall && activeSkillPage ? (
            <div className="flex flex-wrap items-center gap-2">
              {availableBots.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Create a bot first to install this skill.</T>
                </p>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  variant={props.incoming ? "outline" : "default"}
                  disabled={busy}
                  onClick={() => setSkillPickerOpen(true)}
                >
                  <BotIcon className="size-3.5" aria-hidden />
                  {props.incoming ? <T>Choose bots…</T> : <T>Install on bots…</T>}
                </Button>
              )}
            </div>
          ) : null}

          {cards.length > 0 ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {cards.map((card) => (
                <div
                  key={card.key}
                  className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 p-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="truncate text-sm font-medium">{card.title}</div>
                    {card.lines.map((line) => (
                      <p
                        key={line.key}
                        className="line-clamp-3 text-xs text-muted-foreground wrap-anywhere"
                      >
                        {line.text}
                      </p>
                    ))}
                  </div>
                  {card.actions.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {card.actions.map((action) => (
                        <Button
                          key={action.key}
                          type="button"
                          size="xs"
                          variant={action.primary ? "default" : "outline"}
                          disabled={busy || action.disabled}
                          onClick={() => void run(action.action)}
                        >
                          {action.label}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {skillPickerOpen && activeSkillPage ? (
        <SkillBotPickerDialog
          skillName={activeSkillPage.name}
          bots={availableBots}
          installing={busy}
          onInstall={installSkillOnBots}
          onClose={() => setSkillPickerOpen(false)}
        />
      ) : null}
    </section>
  );
}
