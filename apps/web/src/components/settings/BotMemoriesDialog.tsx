import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  OPENBOT_BOT_MEMORY_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotBotMemory,
  type OpenBotBotMemoryInclusion,
  type OpenBotBotMemoryInput,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { getMessages, msg, T, useGT, Var } from "gt-react";
import { PencilIcon, PinIcon, PinOffIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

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
import { toastManager } from "../ui/toast";

type MemoryChange = OpenBotBotMemoryInput["change"];

interface BotMemoriesRequest {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}

const useBotMemoriesRequest = create<{ request: BotMemoriesRequest | null }>(() => ({
  request: null,
}));

export function openBotMemoriesDialog(request: BotMemoriesRequest) {
  useBotMemoriesRequest.setState({ request });
}

function reportMemoryFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  void getMessages().then((m) =>
    toastManager.add({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : m(msg("The bot request failed.")),
    }),
  );
}

function formatByteBudget(bytes: number, budget: number): string {
  const kb = (value: number) => `${(value / 1024).toFixed(1)} KB`;
  return `${kb(bytes)} / ${kb(budget)}`;
}

function BotMemoryEditor(props: {
  readonly label: string;
  readonly initial: string;
  readonly initialInclusion?: OpenBotBotMemoryInclusion;
  readonly showInclusionPicker?: boolean;
  readonly saveLabel: string;
  readonly saving: boolean;
  readonly onSave: (text: string, inclusion: OpenBotBotMemoryInclusion) => Promise<boolean>;
  readonly onCancel?: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(props.initial);
  const [inclusion, setInclusion] = useState<OpenBotBotMemoryInclusion>(
    props.initialInclusion ?? "essential",
  );
  const trimmed = text.trim();
  return (
    <form
      className="grid gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (trimmed.length === 0 || props.saving) return;
        if (await props.onSave(trimmed, inclusion)) setText("");
      }}
    >
      <Textarea
        aria-label={props.label}
        placeholder={gt`A lasting fact or preference`}
        value={text}
        maxLength={OPENBOT_BOT_MEMORY_MAX_LENGTH}
        rows={2}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {props.showInclusionPicker ? (
          <div className="flex items-center gap-1" role="group" aria-label={gt`Memory inclusion`}>
            <Button
              type="button"
              size="xs"
              variant={inclusion === "essential" ? "secondary" : "ghost"}
              aria-pressed={inclusion === "essential"}
              onClick={() => setInclusion("essential")}
            >
              <PinIcon aria-hidden />
              <T>Always included</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={inclusion === "searchable" ? "secondary" : "ghost"}
              aria-pressed={inclusion === "searchable"}
              onClick={() => setInclusion("searchable")}
            >
              <SearchIcon aria-hidden />
              <T>Searchable</T>
            </Button>
          </div>
        ) : (
          <span />
        )}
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
      </div>
    </form>
  );
}

function BotMemoryRow(props: {
  readonly memory: OpenBotBotMemory;
  readonly saving: boolean;
  readonly onChange: (change: MemoryChange, failure: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [editing, setEditing] = useState(false);
  const { memory } = props;
  const essential = memory.inclusion === "essential";

  if (editing) {
    return (
      <li className="py-3">
        <BotMemoryEditor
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
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge size="sm" variant={essential ? "default" : "outline"}>
            {essential ? <T>Always included</T> : <T>Searchable</T>}
          </Badge>
          <Badge size="sm" variant={memory.origin === "automatic" ? "info" : "secondary"}>
            {memory.origin === "automatic" ? <T>Learned</T> : <T>Added by you</T>}
          </Badge>
          {memory.userControlled ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={props.saving}
              onClick={() =>
                void props.onChange(
                  {
                    _tag: "set-inclusion",
                    memoryId: memory.id,
                    inclusion: "automatic",
                    ...(memory.revision === undefined ? {} : { expectedRevision: memory.revision }),
                  },
                  gt`Could not update memory inclusion.`,
                )
              }
            >
              <T>Let the bot choose</T>
            </Button>
          ) : null}
          <span>{formatDateTimeTimestamp(memory.updatedAt, timestampFormat)}</span>
        </div>
      </div>
      <div className="flex shrink-0 gap-1">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={essential ? gt`Make searchable only` : gt`Always include in prompts`}
          disabled={props.saving}
          onClick={() =>
            void props.onChange(
              {
                _tag: "set-inclusion",
                memoryId: memory.id,
                inclusion: essential ? "searchable" : "essential",
                ...(memory.revision === undefined ? {} : { expectedRevision: memory.revision }),
              },
              gt`Could not update memory inclusion.`,
            )
          }
        >
          {essential ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
        </Button>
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
          onClick={() =>
            void props.onChange(
              { _tag: "delete", memoryId: memory.id },
              gt`Could not delete the memory.`,
            )
          }
        >
          <Trash2Icon aria-hidden />
        </Button>
      </div>
    </li>
  );
}

function BotMemoriesModal({
  request,
  onClose,
}: {
  readonly request: BotMemoriesRequest;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, bot } = request;
  const result = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({
      environmentId,
      input: { botId: bot.id },
    }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = snapshot?.memories ?? null;
  const change = useAtomCommand(serverEnvironment.changeOpenBotBotMemory, {
    reportFailure: false,
  });
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const run = async (next: MemoryChange, failure: string) => {
    setSaving(true);
    const outcome = await change({
      environmentId,
      input: { botId: bot.id, change: next },
    }).finally(() => setSaving(false));
    reportMemoryFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const clearAll = async () => {
    const total = memories?.length ?? 0;
    const message = `${gt`Clear all memories?`}\n${gt`This permanently removes all ${{ total }} memories saved for ${{ name: bot.name }}.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await run({ _tag: "clear" }, gt`Could not clear the memories.`);
  };

  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (memories ?? []).filter((memory) => {
    const text = memory.text.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              <Var>{bot.name}</Var> memories
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Always-included memories are sent with every turn. Searchable memories are retrieved
              when relevant.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {snapshot !== null ? (
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  <T>Always-included budget</T>
                </span>
                <span className="tabular-nums">
                  {formatByteBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
                </span>
              </div>
            ) : null}
            <BotMemoryEditor
              label={gt`New memory`}
              initial=""
              showInclusionPicker
              saveLabel={gt`Add memory`}
              saving={saving}
              onSave={(text, inclusion) =>
                run({ _tag: "create", text, inclusion }, gt`Could not save the memory.`)
              }
            />
            {memories === null ? (
              <p className="text-sm text-muted-foreground" role="status">
                <T>Loading memories…</T>
              </p>
            ) : memories.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>No memories yet. Save facts and preferences this bot should remember.</T>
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
                      <BotMemoryRow
                        key={memory.id}
                        memory={memory}
                        saving={saving}
                        onChange={run}
                      />
                    ))}
                  </ul>
                )}
                {words.length === 0 ? (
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
  );
}

/** Mounted once at the app root (inside BotDialogHost) so Settings and Sidebar can open it. */
export function BotMemoriesDialogHost() {
  const request = useBotMemoriesRequest((state) => state.request);
  if (request === null) return null;
  return (
    <BotMemoriesModal
      key={`${request.environmentId}:${request.bot.id}`}
      request={request}
      onClose={() => useBotMemoriesRequest.setState({ request: null })}
    />
  );
}
