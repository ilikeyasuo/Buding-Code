import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_BOT_MEMORY_MAX_LENGTH,
  OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL,
  type OpenBotAgentMemoryMode,
  type OpenBotAgentMemorySettings,
  type OpenBotArchivedMemory,
  type OpenBotBot,
  type OpenBotBotMemory,
  type OpenBotBotMemoryInclusion,
  type OpenBotBotMemoryInput,
} from "@t3tools/contracts/openbot";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactElement, useState } from "react";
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
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

function PermissionTooltip(props: {
  readonly allowed: boolean;
  readonly reason: string;
  readonly children: ReactElement;
}) {
  if (props.allowed) return props.children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.reason}</TooltipPopup>
    </Tooltip>
  );
}

const MEMORY_MODE_LABELS: Readonly<Record<OpenBotAgentMemoryMode, string>> = {
  openbot: msg("OpenBot built-in"),
  hindsight: msg("Hindsight"),
  mem0: msg("Mem0"),
  off: msg("Disabled"),
};

function isMemoryMode(value: string): value is OpenBotAgentMemoryMode {
  return value === "openbot" || value === "hindsight" || value === "mem0" || value === "off";
}

type MemoryChange = OpenBotBotMemoryInput["change"];

interface BotMemoriesRequest {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly initialTab?: "active" | "archived" | "settings" | undefined;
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
  readonly canEdit: boolean;
  readonly deniedReason: string;
  readonly onSave: (text: string, inclusion: OpenBotBotMemoryInclusion) => Promise<boolean>;
  readonly onCancel?: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(props.initial);
  const [inclusion, setInclusion] = useState<OpenBotBotMemoryInclusion>(
    props.initialInclusion ?? "essential",
  );
  const trimmed = text.trim();
  const disabled = !props.canEdit || props.saving;
  return (
    <form
      className="grid gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!props.canEdit || trimmed.length === 0 || props.saving) return;
        if (await props.onSave(trimmed, inclusion)) setText("");
      }}
    >
      <Textarea
        aria-label={props.label}
        placeholder={gt`A lasting fact or preference`}
        value={text}
        disabled={disabled}
        maxLength={OPENBOT_BOT_MEMORY_MAX_LENGTH}
        rows={2}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {props.showInclusionPicker ? (
          <div className="flex items-center gap-1" role="group" aria-label={gt`Memory inclusion`}>
            <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
              <Button
                type="button"
                size="xs"
                variant={inclusion === "essential" ? "secondary" : "ghost"}
                aria-pressed={inclusion === "essential"}
                disabled={disabled}
                onClick={() => setInclusion("essential")}
              >
                <PinIcon aria-hidden />
                <T>Always included</T>
              </Button>
            </PermissionTooltip>
            <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
              <Button
                type="button"
                size="xs"
                variant={inclusion === "searchable" ? "secondary" : "ghost"}
                aria-pressed={inclusion === "searchable"}
                disabled={disabled}
                onClick={() => setInclusion("searchable")}
              >
                <SearchIcon aria-hidden />
                <T>Searchable</T>
              </Button>
            </PermissionTooltip>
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
          <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
            <Button
              type="submit"
              size="sm"
              disabled={
                !props.canEdit || trimmed.length === 0 || trimmed === props.initial || props.saving
              }
            >
              {props.saveLabel}
            </Button>
          </PermissionTooltip>
        </div>
      </div>
    </form>
  );
}

function BotMemoryRow(props: {
  readonly memory: OpenBotBotMemory;
  readonly saving: boolean;
  readonly canEdit: boolean;
  readonly deniedReason: string;
  readonly onChange: (change: MemoryChange, failure: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [editing, setEditing] = useState(false);
  const { memory } = props;
  const essential = memory.inclusion === "essential";
  const disabled = !props.canEdit || props.saving;

  const confirmDelete = async () => {
    if (disabled) return;
    const preview = memory.text.length > 120 ? `${memory.text.slice(0, 120)}…` : memory.text;
    const message = `${gt`Delete this memory?`}\n${preview}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await props.onChange({ _tag: "delete", memoryId: memory.id }, gt`Could not delete the memory.`);
  };

  if (editing) {
    return (
      <li className="py-3">
        <BotMemoryEditor
          label={gt`Edit memory`}
          initial={memory.text}
          saveLabel={gt`Save`}
          saving={props.saving}
          canEdit={props.canEdit}
          deniedReason={props.deniedReason}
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
            <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  void props.onChange(
                    {
                      _tag: "set-inclusion",
                      memoryId: memory.id,
                      inclusion: "automatic",
                      ...(memory.revision === undefined
                        ? {}
                        : { expectedRevision: memory.revision }),
                    },
                    gt`Could not update memory inclusion.`,
                  )
                }
              >
                <T>Let the bot choose</T>
              </Button>
            </PermissionTooltip>
          ) : null}
          <span>{formatDateTimeTimestamp(memory.updatedAt, timestampFormat)}</span>
        </div>
      </div>
      <div className="flex shrink-0 gap-1">
        <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={essential ? gt`Make searchable only` : gt`Always include in prompts`}
            disabled={disabled}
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
        </PermissionTooltip>
        <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Edit memory`}
            disabled={disabled}
            onClick={() => setEditing(true)}
          >
            <PencilIcon aria-hidden />
          </Button>
        </PermissionTooltip>
        <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Archive memory`}
            disabled={disabled}
            onClick={() =>
              void props.onChange(
                { _tag: "archive", memoryId: memory.id },
                gt`Could not archive the memory.`,
              )
            }
          >
            <ArchiveIcon aria-hidden />
          </Button>
        </PermissionTooltip>
        <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Delete memory`}
            disabled={disabled}
            onClick={() => void confirmDelete()}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </PermissionTooltip>
      </div>
    </li>
  );
}

function ArchivedMemoryRow(props: {
  readonly memory: OpenBotArchivedMemory;
  readonly saving: boolean;
  readonly canEdit: boolean;
  readonly deniedReason: string;
  readonly onRestore: (memoryId: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { memory } = props;

  return (
    <li className="flex items-start gap-3 py-3">
      <div className="grid min-w-0 flex-1 gap-1">
        <p className="text-sm break-words whitespace-pre-wrap text-muted-foreground">
          {memory.text}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge size="sm" variant={memory.origin === "automatic" ? "info" : "secondary"}>
            {memory.origin === "automatic" ? <T>Learned</T> : <T>Added by you</T>}
          </Badge>
          <span>
            <T>
              Archived <Var>{formatDateTimeTimestamp(memory.archivedAt, timestampFormat)}</Var>
            </T>
          </span>
        </div>
      </div>
      <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!props.canEdit || props.saving}
          aria-label={gt`Restore memory`}
          onClick={() => void props.onRestore(memory.id)}
        >
          <ArchiveRestoreIcon className="size-3" aria-hidden />
          <T>Restore</T>
        </Button>
      </PermissionTooltip>
    </li>
  );
}

const DEFAULT_MEMORY_SETTINGS: OpenBotAgentMemorySettings = {
  mode: "openbot",
  mcpServerId: null,
  localHindsightUrl: null,
  bankId: null,
  hasApiKey: false,
};

function BotMemorySettingsForm(props: {
  readonly settings: OpenBotAgentMemorySettings;
  readonly saving: boolean;
  readonly canEdit: boolean;
  readonly deniedReason: string;
  readonly onSave: (change: Extract<MemoryChange, { _tag: "update-settings" }>) => Promise<boolean>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [modeDraft, setModeDraft] = useState<OpenBotAgentMemoryMode | null>(null);
  const [localUrlDraft, setLocalUrlDraft] = useState<string | null>(null);
  const [bankIdDraft, setBankIdDraft] = useState<string | null>(null);
  const [mcpServerIdDraft, setMcpServerIdDraft] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);

  const mode = modeDraft ?? props.settings.mode;
  const localHindsightUrl = localUrlDraft ?? props.settings.localHindsightUrl ?? "";
  const bankId = bankIdDraft ?? props.settings.bankId ?? "";
  const mcpServerId = mcpServerIdDraft ?? props.settings.mcpServerId ?? "";
  const memoryEnabled = mode !== "off";
  const disabled = !props.canEdit || props.saving;

  const handleSave = async () => {
    if (!props.canEdit) return;
    const ok = await props.onSave({
      _tag: "update-settings",
      mode,
      localHindsightUrl: localHindsightUrl.trim() || null,
      bankId: bankId.trim() || null,
      mcpServerId: mcpServerId.trim() || null,
      ...(clearApiKey
        ? { apiKey: null }
        : apiKeyDraft.trim()
          ? { apiKey: apiKeyDraft.trim() }
          : {}),
    });
    if (ok) {
      setModeDraft(null);
      setLocalUrlDraft(null);
      setBankIdDraft(null);
      setMcpServerIdDraft(null);
      setApiKeyDraft("");
      setClearApiKey(false);
      toastManager.add({ type: "success", title: gt`Memory settings saved` });
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
        <div>
          <div className="font-medium text-foreground">
            <T>Enable bot memory</T>
          </div>
          <p className="text-2xs text-muted-foreground">
            <T>Turn off to disable persistent memory retrieval and updates for this bot.</T>
          </p>
        </div>
        <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
          <Switch
            checked={memoryEnabled}
            disabled={disabled}
            aria-label={gt`Enable bot memory`}
            onCheckedChange={(checked) => {
              if (!checked) {
                setModeDraft("off");
              } else {
                setModeDraft(props.settings.mode === "off" ? "openbot" : props.settings.mode);
              }
            }}
          />
        </PermissionTooltip>
      </div>

      <div className="space-y-1">
        <div className="text-2xs font-medium text-muted-foreground">
          <T>Memory backend</T>
        </div>
        <Select
          value={mode}
          disabled={disabled}
          onValueChange={(value) => {
            if (typeof value === "string" && isMemoryMode(value)) setModeDraft(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Memory backend`}>
            <SelectValue>
              {(value: string) =>
                isMemoryMode(value) ? messages(MEMORY_MODE_LABELS[value]) : value
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="openbot">{messages(MEMORY_MODE_LABELS.openbot)}</SelectItem>
            <SelectItem value="hindsight">{messages(MEMORY_MODE_LABELS.hindsight)}</SelectItem>
            <SelectItem value="mem0">{messages(MEMORY_MODE_LABELS.mem0)}</SelectItem>
            <SelectItem value="off">{messages(MEMORY_MODE_LABELS.off)}</SelectItem>
          </SelectPopup>
        </Select>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>Local Hindsight URL</T>
          </span>
          <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => setLocalUrlDraft(OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL)}
            >
              <T>Use local default</T>
            </Button>
          </PermissionTooltip>
        </div>
        <Input
          size="sm"
          disabled={disabled}
          value={localHindsightUrl}
          placeholder={OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL}
          onChange={(event) => setLocalUrlDraft(event.target.value)}
        />
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>Bank ID</T>
          </div>
          <Input
            size="sm"
            disabled={disabled}
            value={bankId}
            placeholder={gt`Optional memory bank ID`}
            onChange={(event) => setBankIdDraft(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>MCP server ID</T>
          </div>
          <Input
            size="sm"
            disabled={disabled}
            value={mcpServerId}
            placeholder={gt`Optional MCP server ID`}
            onChange={(event) => setMcpServerIdDraft(event.target.value)}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>External memory API key</T>
          </span>
          {props.settings.hasApiKey ? (
            <Badge size="sm" variant="secondary">
              <T>Configured</T>
            </Badge>
          ) : null}
        </div>
        <Input
          size="sm"
          type="password"
          disabled={disabled || clearApiKey}
          value={apiKeyDraft}
          placeholder={
            props.settings.hasApiKey
              ? gt`Enter new API key to replace existing`
              : gt`API key (optional)`
          }
          onChange={(event) => setApiKeyDraft(event.target.value)}
        />
        {props.settings.hasApiKey ? (
          <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
            <span>
              <T>Remove stored API key</T>
            </span>
            <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
              <Switch
                checked={clearApiKey}
                disabled={disabled}
                onCheckedChange={(checked) => setClearApiKey(Boolean(checked))}
              />
            </PermissionTooltip>
          </div>
        ) : null}
      </div>

      <div className="flex justify-end pt-1">
        <PermissionTooltip allowed={props.canEdit} reason={props.deniedReason}>
          <Button type="button" size="sm" disabled={disabled} onClick={() => void handleSave()}>
            <SaveIcon className="size-3.5" aria-hidden />
            <T>Save settings</T>
          </Button>
        </PermissionTooltip>
      </div>
    </div>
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
  const archivedMemories = snapshot?.archivedMemories ?? [];
  const archivedCount = snapshot?.archivedCount ?? archivedMemories.length;
  const memorySettings = snapshot?.memorySettings ?? DEFAULT_MEMORY_SETTINGS;
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotBotMemory.permissionAtom(environmentId),
  );
  const canEditSettings = useAtomValue(
    serverEnvironment.changeOpenBotBotMemory.permissionAtom(environmentId, {
      botId: bot.id,
      change: {
        _tag: "update-settings",
        mode: memorySettings.mode,
      },
    }),
  );
  const deniedReason = gt`You do not have permission to change bot memories on this environment.`;
  const settingsDeniedReason = gt`Only server admins can change memory source settings.`;
  const change = useAtomCommand(serverEnvironment.changeOpenBotBotMemory, {
    reportFailure: false,
  });
  const [tab, setTab] = useState<"active" | "archived" | "settings">(
    request.initialTab ?? "active",
  );
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  const run = async (next: MemoryChange, failure: string) => {
    if (!canEdit) return false;
    setSaving(true);
    const outcome = await change({
      environmentId,
      input: { botId: bot.id, change: next },
    }).finally(() => setSaving(false));
    reportMemoryFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const clearAll = async () => {
    if (!canEdit) return;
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
  const archivedMatches = archivedMemories.filter((memory) => {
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant={tab === "active" ? "secondary" : "ghost"}
                  onClick={() => setTab("active")}
                >
                  <T>
                    Active (<Var>{memories?.length ?? 0}</Var>)
                  </T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={tab === "archived" ? "secondary" : "ghost"}
                  onClick={() => setTab("archived")}
                >
                  <ArchiveIcon className="size-3" aria-hidden />
                  <T>
                    Archived (<Var>{archivedCount}</Var>)
                  </T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={tab === "settings" ? "secondary" : "ghost"}
                  onClick={() => setTab("settings")}
                >
                  <SettingsIcon className="size-3" aria-hidden />
                  <T>Settings</T>
                </Button>
              </div>
              {snapshot !== null && tab === "active" ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatByteBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
                </span>
              ) : null}
            </div>

            {tab === "settings" ? (
              <BotMemorySettingsForm
                settings={memorySettings}
                saving={saving}
                canEdit={canEditSettings}
                deniedReason={settingsDeniedReason}
                onSave={(next) => {
                  if (!canEditSettings) return Promise.resolve(false);
                  return run(next, gt`Could not save memory settings.`);
                }}
              />
            ) : tab === "archived" ? (
              archivedMemories.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No archived memories. Archived items can be restored at any time.</T>
                </p>
              ) : (
                <>
                  <InputGroup>
                    <InputGroupAddon>
                      <SearchIcon aria-hidden />
                    </InputGroupAddon>
                    <InputGroupInput
                      type="search"
                      aria-label={gt`Search archived memories`}
                      placeholder={gt`Search archived memories`}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </InputGroup>
                  {archivedMatches.length === 0 ? (
                    <p className="text-sm text-muted-foreground" role="status">
                      <T>No archived memories match.</T>
                    </p>
                  ) : (
                    <ul className="divide-y">
                      {archivedMatches.map((memory) => (
                        <ArchivedMemoryRow
                          key={memory.id}
                          memory={memory}
                          saving={saving}
                          canEdit={canEdit}
                          deniedReason={deniedReason}
                          onRestore={(memoryId) =>
                            run(
                              { _tag: "restore", memoryId },
                              gt`Could not restore the archived memory.`,
                            )
                          }
                        />
                      ))}
                    </ul>
                  )}
                </>
              )
            ) : (
              <>
                <BotMemoryEditor
                  label={gt`New memory`}
                  initial=""
                  showInclusionPicker
                  saveLabel={gt`Add memory`}
                  saving={saving}
                  canEdit={canEdit}
                  deniedReason={deniedReason}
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
                            canEdit={canEdit}
                            deniedReason={deniedReason}
                            onChange={run}
                          />
                        ))}
                      </ul>
                    )}
                    {words.length === 0 ? (
                      <div>
                        <PermissionTooltip allowed={canEdit} reason={deniedReason}>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive-outline"
                            disabled={!canEdit || saving}
                            onClick={() => void clearAll()}
                          >
                            <T>Clear all memories</T>
                          </Button>
                        </PermissionTooltip>
                      </div>
                    ) : null}
                  </>
                )}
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
      key={`${request.environmentId}:${request.bot.id}:${request.initialTab ?? "active"}`}
      request={request}
      onClose={() => useBotMemoriesRequest.setState({ request: null })}
    />
  );
}
