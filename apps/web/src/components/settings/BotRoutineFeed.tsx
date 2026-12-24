import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotRoutineFeedAction } from "@t3tools/contracts/openbotChannels";
import { calendarLinks, feedMessages as labels } from "@t3tools/shared/openbotRoutineFeed";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useMessages } from "gt-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type Props = { environmentId: EnvironmentId };
export function BotRoutineFeed({ environmentId }: Props) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotRoutineFeed.permissionAtom(environmentId),
  );
  if (!allowed) return null;
  return (
    <section className="grid min-w-0 gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {m(labels.title)}
      </Button>
      {open ? <FeedSettings key={environmentId} environmentId={environmentId} /> : null}
    </section>
  );
}

function FeedSettings({ environmentId }: Props) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.openbotRoutineFeed({ environmentId, input: {} }));
  const bots = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const change = useAtomCommand(serverEnvironment.changeOpenBotRoutineFeed);
  const [selection, setSelection] = useState("all");
  const [busy, setBusy] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (AsyncResult.isFailure(result)) return <p role="alert">{m(labels.failed)}</p>;
  if (!AsyncResult.isSuccess(result)) return <T>Loading…</T>;
  const { url } = result.value;
  const update = async (action: OpenBotRoutineFeedAction) => {
    if (
      url &&
      !(await requestConfirmDialog(
        m(action == "create" ? labels.confirmRotate : labels.confirmStop),
        { variant: "destructive" },
      ))
    )
      return;
    setBusy(true);
    await change({ environmentId, input: { action } });
    setBusy(false);
  };
  const links = url
    ? calendarLinks(url, AsyncResult.isSuccess(bots) ? bots.value.bots : [], selection, m)
    : null;
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">{m(links ? labels.privacy : labels.off)}</p>
      {links ? (
        <>
          <Select
            value={links.selected.id}
            onValueChange={(id) => {
              if (id) setSelection(id);
            }}
          >
            <SelectTrigger size="sm" aria-label={m(labels.filter)}>
              <SelectValue>{links.selected.title}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {links.options.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <div className="flex min-w-0 items-center gap-2">
            <Input
              readOnly
              aria-label={m(labels.url)}
              value={links.url}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => copyToClipboard(links.url)}
            >
              {isCopied ? <T>Copied</T> : m(labels.copy)}
            </Button>
          </div>
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void update("create")}
        >
          {m(links ? labels.rotate : labels.create)}
        </Button>
        {links ? (
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => void update("remove")}
          >
            {m(labels.stop)}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
