import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  OPENBOT_BOT_NAME_MAX_LENGTH,
  OPENBOT_BOT_TITLE_MAX_LENGTH,
  OPENBOT_INSTRUCTIONS_MAX_LENGTH,
  type OpenBotBackupModels,
  type OpenBotBot,
  OpenBotBotError,
  type OpenBotInstructions,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useGT, Var } from "gt-react";
import { BotIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { create } from "zustand";

import { requestConfirmDialog } from "../confirmDialog";
import { m } from "../i18n/messages";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import {
  BotBackupModels,
  BotModelControls,
  BotProviderGrid,
  useBotRuntime,
} from "./BotModelFields";
import { BotPictureEditor } from "./channels/BotPictureEditor";
import { useEnvironmentBots } from "./channels/ChannelDialog";
import { BotMemoriesDialogHost } from "./settings/BotMemoriesDialog";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { toastManager } from "./ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "./ui/wizard";

const isOpenBotBotError = Schema.is(OpenBotBotError);

function reportBotFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title,
    description:
      error instanceof Error
        ? (thrownErrorMessage(error, m) ?? error.message)
        : m(msg("The bot request failed.")),
  });
}

/** Removes a bot once the person confirms; its project, duties and threads stay. */
export function useRemoveBot() {
  const gt = useGT();
  const removeBot = useAtomCommand(serverEnvironment.removeOpenBotBot);
  return async (environmentId: EnvironmentId, bot: OpenBotBot) => {
    const message = `${gt`Remove ${{ bot: bot.name }}?`}\n${gt`Its project, duties and threads stay, and you can restore it in Settings.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await removeBot({ environmentId, input: { botId: bot.id } });
  };
}

type BotDialogRequest =
  | { readonly kind: "create"; readonly environmentId: EnvironmentId }
  | { readonly kind: "edit"; readonly environmentId: EnvironmentId; readonly bot: OpenBotBot };

const useRequest = create<{ request: BotDialogRequest | null }>(() => ({ request: null }));

/** Opens the bot form: what a new bot runs on and who it is, or an existing bot's. */
export function openBotDialog(request: BotDialogRequest) {
  useRequest.setState({ request });
}

function close() {
  useRequest.setState({ request: null });
}

export function BotDialogHost() {
  const request = useRequest((state) => state.request);
  return (
    <>
      {request ? <BotDialog key={dialogKey(request)} request={request} /> : null}
      <BotMemoriesDialogHost />
    </>
  );
}

const dialogKey = (request: BotDialogRequest) =>
  request.kind === "create"
    ? `create:${request.environmentId}`
    : `edit:${request.environmentId}:${request.bot.id}`;

function BotDialog({ request }: { readonly request: BotDialogRequest }) {
  const gt = useGT();
  const formId = useId();
  const nameId = useId();
  const titleId = useId();
  const dutiesId = useId();
  const providerLabelId = useId();
  const { environmentId } = request;
  const editing = request.kind === "edit" ? request.bot : null;
  const runtime = useBotRuntime(environmentId, editing);
  // The picture saves on its own, so show it as the server has it now.
  const liveBot = useEnvironmentBots(environmentId).find((bot) => bot.id === editing?.id);
  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot, { reportFailure: false });
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const readInstructions = useAtomCommand(serverEnvironment.readOpenBotInstructions);
  const saveInstructions = useAtomCommand(serverEnvironment.saveOpenBotInstructions, {
    reportFailure: false,
  });
  const [step, setStep] = useState(0);
  const [name, setName] = useState(editing?.name ?? "");
  const [title, setTitle] = useState(editing?.title ?? "");
  const [duties, setDuties] = useState("");
  // An edit loads the rules file first; a new bot has none yet.
  const [loaded, setLoaded] = useState<OpenBotInstructions | null>(null);
  const [stale, setStale] = useState(false);
  const [pickedBackups, setPickedBackups] = useState<OpenBotBackupModels | null>(null);
  const [busy, setBusy] = useState(editing !== null);

  const fetchDuties = async (bot: OpenBotBot) => {
    const result = await readInstructions({ environmentId, input: { botId: bot.id } });
    setBusy(false);
    if (result._tag !== "Success") return;
    setLoaded(result.value);
    setDuties(result.value.text);
    setStale(false);
  };
  const reload = (bot: OpenBotBot) => {
    setBusy(true);
    void fetchDuties(bot);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the bot's rules file from its server when the form opens
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- fetchDuties sets state only after the server read resolves.
    if (editing !== null) void fetchDuties(editing);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- One read when the form opens; Reload reads again.
  }, []);

  const trimmedName = name.trim();
  const trimmedTitle = title.trim();
  const identityChanged =
    editing !== null && (trimmedName !== editing.name || trimmedTitle !== editing.title);
  const runtimeChanged = runtime.modelChanged || runtime.modeChanged;
  const backups = pickedBackups ?? editing?.backupModels ?? { automatic: true, order: [] };
  const backupsChanged = pickedBackups !== null;
  const changed =
    editing === null ||
    identityChanged ||
    runtimeChanged ||
    backupsChanged ||
    (loaded !== null && duties !== loaded.text);
  const canSubmit =
    !busy && !stale && trimmedName.length > 0 && changed && (editing === null || loaded !== null);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    if (editing === null) {
      const result = await createBot({
        environmentId,
        input: {
          name: trimmedName,
          title: trimmedTitle,
          duties,
          ...(runtime.selection ? { modelSelection: runtime.selection } : {}),
          runtimeMode: runtime.runtimeMode,
        },
      });
      setBusy(false);
      if (result._tag === "Success") return close();
      return reportBotFailure(gt`Could not create ${{ bot: trimmedName }}`, result);
    }
    if (identityChanged || runtimeChanged || backupsChanged) {
      const result = await updateBot({
        environmentId,
        input: {
          botId: editing.id,
          ...(trimmedName !== editing.name ? { name: trimmedName } : {}),
          ...(trimmedTitle !== editing.title ? { title: trimmedTitle } : {}),
          ...(runtime.modelChanged && runtime.selection
            ? { modelSelection: runtime.selection }
            : {}),
          ...(runtime.modeChanged ? { runtimeMode: runtime.runtimeMode } : {}),
          ...(backupsChanged ? { backupModels: backups } : {}),
        },
      });
      if (result._tag !== "Success") {
        setBusy(false);
        return reportBotFailure(gt`Could not save ${{ bot: editing.name }}`, result);
      }
    }
    if (loaded !== null && duties !== loaded.text) {
      const result = await saveInstructions({
        environmentId,
        input: { botId: editing.id, text: duties, expected: loaded.text },
      });
      if (result._tag !== "Success") {
        setBusy(false);
        const error =
          result._tag === "Failure" && !isAtomCommandInterrupted(result)
            ? squashAtomCommandFailure(result)
            : null;
        if (isOpenBotBotError(error) && error.reason == "changed") return setStale(true);
        return reportBotFailure(gt`Could not save the duties of ${{ bot: editing.name }}`, result);
      }
    }
    setBusy(false);
    close();
  };

  const identityForm = (
    <form
      id={formId}
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {editing !== null ? (
        <BotPictureEditor environmentId={environmentId} bot={liveBot ?? editing} />
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>
          <T>Name</T>
        </Label>
        <Input
          id={nameId}
          autoFocus
          placeholder={gt`Such as Commander`}
          value={name}
          maxLength={OPENBOT_BOT_NAME_MAX_LENGTH}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={titleId}>
          <T>Title (optional)</T>
        </Label>
        <Input
          id={titleId}
          placeholder={gt`Such as Lead, or Designer`}
          value={title}
          maxLength={OPENBOT_BOT_TITLE_MAX_LENGTH}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      {editing !== null ? <BotModelControls runtime={runtime} /> : null}
      {editing !== null ? (
        <BotBackupModels
          runtime={runtime}
          botName={trimmedName || editing.name}
          value={backups}
          onChange={setPickedBackups}
        />
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={dutiesId}>
          {editing === null ? <T>Duties (optional)</T> : <T>Duties</T>}
        </Label>
        <Textarea
          id={dutiesId}
          placeholder={
            editing !== null && loaded === null
              ? gt`Loading duties…`
              : gt`What this bot is responsible for and how it works`
          }
          value={duties}
          disabled={editing !== null && loaded === null}
          maxLength={OPENBOT_INSTRUCTIONS_MAX_LENGTH}
          rows={editing === null ? 6 : 12}
          onChange={(event) => setDuties(event.target.value)}
        />
        {stale ? (
          <p role="alert" className="text-xs text-destructive">
            <T>
              The duties changed on disk after you opened them. Reload to see the new version; your
              edits here will be replaced.
            </T>
          </p>
        ) : null}
      </div>
    </form>
  );

  const onOpenChange = (open: boolean) => {
    if (!open && !busy) close();
  };

  if (editing === null) {
    const providerName = runtime.entries.find(
      (entry) => entry.instanceId === runtime.selection?.instanceId,
    )?.displayName;
    return (
      <Dialog open onOpenChange={onOpenChange}>
        <WizardPopup>
          <WizardHeader
            title={gt`New bot`}
            description={gt`Pick what the bot runs on, then who it is. It gets its own project, and its duties go into the rules file there.`}
          >
            <WizardSteps
              steps={[gt({ context: "wizard step" })`Provider`, gt`Identity`]}
              currentStep={step}
              summaries={[providerName ?? null, null]}
              isStepDisabled={() => busy}
              onStepChange={setStep}
            />
          </WizardHeader>
          <WizardPanel>
            {step === 0 ? (
              <div className="grid gap-4">
                <div className="grid gap-2">
                  <div id={providerLabelId} className="text-sm font-medium text-foreground">
                    {gt({ context: "wizard step" })`Provider`}
                  </div>
                  <BotProviderGrid
                    runtime={runtime}
                    aria-labelledby={providerLabelId}
                    onAddProvider={close}
                  />
                </div>
                <BotModelControls runtime={runtime} />
              </div>
            ) : (
              identityForm
            )}
          </WizardPanel>
          <WizardFooter>
            {step === 0 ? (
              <>
                <Button variant="ghost-muted" size="sm" onClick={close}>
                  <T>Cancel</T>
                </Button>
                <Button size="sm" onClick={() => setStep(1)}>
                  <T>Next</T>
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setStep(0)}>
                  <T>Back</T>
                </Button>
                <Button size="sm" type="submit" form={formId} disabled={!canSubmit}>
                  <T>Create</T>
                </Button>
              </>
            )}
          </WizardFooter>
        </WizardPopup>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <BotIcon className="size-4" aria-hidden />
              <T>
                Edit <Var>{editing.name}</Var>
              </T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Duties are the bot's <Var>{loaded?.fileName ?? "AGENTS.md"}</Var>. Every thread with
              this bot reads it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>{identityForm}</DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            <T>Cancel</T>
          </Button>
          {stale ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => reload(editing)}>
              <T>Reload</T>
            </Button>
          ) : null}
          <Button type="submit" form={formId} disabled={!canSubmit}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
