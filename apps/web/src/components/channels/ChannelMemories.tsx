import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_CHANNEL_MEMORY_MAX_LENGTH,
  type OpenBotChannel,
  type OpenBotChannelMemory,
  type OpenBotChannelMemoryInput,
} from "@t3tools/contracts/openbotChannels";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { ChevronRightIcon, PencilIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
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
import { Textarea } from "../ui/textarea";
import { reportChannelFailure } from "./ChannelDialog";

type MemoryChange = OpenBotChannelMemoryInput["change"];

function MemoryEditor(props: {
  readonly label: string;
  readonly initial: string;
  readonly saveLabel: string;
  readonly saving: boolean;
  readonly onSave: (text: string) => Promise<boolean>;
  readonly onCancel?: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(props.initial);
  const trimmed = text.trim();
  return (
    <form
      className="grid gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        // React bubbles a portaled submit into the channel settings form around the dialog.
        event.stopPropagation();
        if (trimmed.length === 0 || props.saving) return;
        if (await props.onSave(trimmed)) setText("");
      }}
    >
      <Textarea
        aria-label={props.label}
        placeholder={gt`A lasting fact or preference`}
        value={text}
        maxLength={OPENBOT_CHANNEL_MEMORY_MAX_LENGTH}
        rows={2}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        {props.onCancel ? (
          <Button type="button" size="sm" variant="outline" onClick={props.onCancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          disabled={trimmed.length === 0 || trimmed === props.initial || props.saving}
        >
          {props.saveLabel}
        </Button>
      </div>
    </form>
  );
}

function MemoryRow(props: {
  readonly memory: OpenBotChannelMemory;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly onChange: (change: MemoryChange, failure: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [editing, setEditing] = useState(false);
  const { memory } = props;

  const confirmDelete = async () => {
    const message = `${gt`Delete this memory?`}\n${gt`This permanently removes it from what the channel's bots remember.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await props.onChange({ _tag: "delete", memoryId: memory.id }, gt`Could not delete the memory.`);
  };

  if (editing && props.canEdit) {
    return (
      <li className="py-3">
        <MemoryEditor
          label={gt`Edit memory`}
          initial={memory.text}
          saveLabel={gt`Save`}
          saving={props.saving}
          onCancel={() => setEditing(false)}
          onSave={async (text) => {
            const saved = await props.onChange(
              { _tag: "update", memoryId: memory.id, text },
              gt`Could not update the memory.`,
            );
            if (saved) setEditing(false);
            return saved;
          }}
        />
      </li>
    );
  }

  return (
    <li className="group flex items-start gap-3 py-3">
      <div className="grid min-w-0 flex-1 gap-1">
        <p className="text-sm break-words whitespace-pre-wrap">{memory.text}</p>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Badge size="sm" variant={memory.origin === "automatic" ? "info" : "secondary"}>
            {memory.origin === "automatic" ? <T>Learned</T> : <T>Added by you</T>}
          </Badge>
          <span>{formatDateTimeTimestamp(memory.updatedAt, timestampFormat)}</span>
        </div>
      </div>
      {props.canEdit ? (
        <div className="flex shrink-0 gap-1">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Edit memory`}
            disabled={props.saving}
            onClick={() => setEditing(true)}
          >
            <PencilIcon aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Delete memory`}
            disabled={props.saving}
            onClick={() => void confirmDelete()}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** What the channel's bots remember: a settings row that opens the list to read and edit. */
export function ChannelMemories(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
}) {
  const gt = useGT();
  const result = useAtomValue(
    serverEnvironment.openbotChannelMemoriesLive({
      environmentId: props.environmentId,
      input: { channelId: props.channel.id },
    }),
  );
  const memories = AsyncResult.getOrElse(result, () => null)?.memories ?? null;
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotChannelMemory.permissionAtom(props.environmentId),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotChannelMemory, {
    reportFailure: false,
  });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const name = props.channel.name;

  const run = async (next: MemoryChange, failure: string) => {
    if (!canEdit) return false;
    setSaving(true);
    const outcome = await change({
      environmentId: props.environmentId,
      input: { channelId: props.channel.id, change: next },
    }).finally(() => setSaving(false));
    reportChannelFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const clearAll = async () => {
    const total = memories?.length ?? 0;
    const message = `${gt`Clear all memories?`}\n${gt`This permanently removes all ${{ total }} memories saved in ${{ name }}. The messages stay in the channel history.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await run({ _tag: "clear" }, gt`Could not clear the memories.`);
  };

  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (memories ?? []).filter((memory) => {
    const text = memory.text.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
  const count = memories?.length ?? 0;

  return (
    <>
      <button
        type="button"
        className="-mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={() => setOpen(true)}
      >
        <span className="grid gap-0.5">
          <span className="text-sm font-medium">
            <T>Memories</T>
          </span>
          <span className="text-xs text-muted-foreground">
            <T>What the bots here have learned and keep.</T>
          </span>
        </span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {memories === null ? null : (
            <T>
              <Var>{count}</Var> saved
            </T>
          )}
          <ChevronRightIcon aria-hidden className="size-4" />
        </span>
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Memories</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                The bots in <Var>{name}</Var> save what they learn here. You can add your own
                memories too.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              {canEdit ? (
                <MemoryEditor
                  label={gt`New memory`}
                  initial=""
                  saveLabel={gt`Add memory`}
                  saving={saving}
                  onSave={(text) => run({ _tag: "create", text }, gt`Could not save the memory.`)}
                />
              ) : null}
              {memories === null ? (
                <p className="text-sm text-muted-foreground" role="status">
                  <T>Loading memories…</T>
                </p>
              ) : memories.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No memories yet. The bots save what they learn in this channel here.</T>
                </p>
              ) : (
                <>
                  <InputGroup>
                    <InputGroupAddon>
                      <SearchIcon aria-hidden />
                    </InputGroupAddon>
                    <InputGroupInput
                      type="search"
                      aria-label={gt`Search memories`}
                      placeholder={gt`Search memories`}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </InputGroup>
                  {matches.length === 0 ? (
                    <p className="text-sm text-muted-foreground" role="status">
                      <T>No memories match.</T>
                    </p>
                  ) : (
                    <ul className="divide-y">
                      {matches.map((memory) => (
                        <MemoryRow
                          key={memory.id}
                          memory={memory}
                          canEdit={canEdit}
                          saving={saving}
                          onChange={run}
                        />
                      ))}
                    </ul>
                  )}
                  {canEdit && words.length === 0 ? (
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive-outline"
                        disabled={saving}
                        onClick={() => void clearAll()}
                      >
                        <T>Clear all memories</T>
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
