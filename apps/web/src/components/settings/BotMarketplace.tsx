import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  marketplaceItems,
  marketplaceResult,
  requestMarketplace,
  type MarketplaceAction,
  type MarketplaceProps,
  type MarketplaceState,
} from "@t3tools/shared/openbotMarketplace";
import { useMessages, T } from "gt-react";
import { StoreIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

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

export function BotMarketplace(
  props: MarketplaceProps & {
    environmentId: EnvironmentId;
    onInstall?: () => void;
    defaultOpen?: boolean;
  },
) {
  const m = useMessages();
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const request = useAtomCommand(serverEnvironment.openBotMarketplace);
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
                Optional: browse public bots or paste a marketplace link to import (no sign-in
                required).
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
    </section>
  );
}
