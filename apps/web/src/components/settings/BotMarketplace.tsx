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
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function BotMarketplace(
  props: MarketplaceProps & { environmentId: EnvironmentId; onInstall?: () => void },
) {
  const m = useMessages();
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const request = useAtomCommand(serverEnvironment.openBotMarketplace);
  const run = async (input: MarketplaceAction) => {
    if (input._tag == "display") return setState(input.state);
    setBusy(true);
    const result = await requestMarketplace(
      input,
      !state || input._tag == "verify" ? props.incoming?.preview : undefined,
      (command) => request({ environmentId, input: command }),
    );
    setBusy(false);
    if (result._tag != "Success") return;
    if (result.value._tag == "installed" && !props.botId && props.onInstall)
      return props.onInstall();
    setState(marketplaceResult(state, input, result.value));
  };
  const opened = useRef(false);
  const previewLink = useEffectEvent(() => {
    void run({ _tag: "account" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resume the inbound link when this host first grants access.
  useEffect(() => {
    if (opened.current || !allowed || !props.incoming?.autoOpen) return;
    opened.current = true;
    previewLink();
  }, [allowed, props.incoming?.autoOpen]);
  if (!allowed) return null;

  return (
    <section className="grid min-w-0 gap-2" aria-busy={busy}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => (state ? setState(null) : void run({ _tag: "account" }))}
      >
        {state ? <T>Collapse</T> : props.incoming ? <T>Preview</T> : <T>OpenBot marketplace</T>}
      </Button>
      {state ? (
        <div
          key={state.page._tag}
          className="flex max-h-80 min-w-0 flex-wrap items-center gap-2 overflow-auto rounded-lg border p-3"
        >
          {marketplaceItems(state, props, m).map((item) => {
            if (item.kind == "field")
              return (
                <Input
                  key={item.type}
                  aria-label={item.label}
                  placeholder={item.label}
                  value={state.value}
                  maxLength={item.maxLength}
                  disabled={busy}
                  type={item.type == "code" ? "password" : item.type == "email" ? "email" : "text"}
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
                size="sm"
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
    </section>
  );
}
