import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_BOT_NAME_MAX_LENGTH,
  OPENBOT_BOT_TITLE_MAX_LENGTH,
  OPENBOT_INSTRUCTIONS_MAX_LENGTH,
  type OpenBotBackupModels,
  type OpenBotBot,
  OpenBotBotError,
  type OpenBotInstructions,
  type OpenBotProfileDraft,
  type OpenBotRunSettings,
} from "@t3tools/contracts/openbot";
import type { OpenBotSettingLinkId } from "@t3tools/contracts/openbotSettingLinks";
import { openBotSidebarFolders } from "@t3tools/shared/openbotChannelPresentation";
import {
  profileAppearance,
  profileDraft,
  profileDuties,
  type ProfileAppearance,
} from "@t3tools/shared/openbotProfile";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg, T, useGT, useMessages, Var } from "gt-react";
import { BotIcon, BrainIcon, Share2Icon, StoreIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { create } from "zustand";

import { requestConfirmDialog } from "../confirmDialog";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import {
  BotBackupModels,
  BotModelControls,
  BotProviderGrid,
  useBotRuntime,
} from "./BotModelFields";
import {
  BotProfileGenerator,
  BotRunSettingsFields,
  botSettingAnchorId,
} from "./bots/BotCreateShared";
import { BOT_ROLE_PRESETS, type BotRolePreset } from "./bots/botRolePresets";
import {
  BotBrowserProfileControl,
  BotChatColorControl,
  BotNotificationControl,
  BotPolicySwitches,
  BotQuickLinks,
  BotVoiceControl,
  BotWorkingDirectoryRow,
} from "./bots/BotSettingsControls";
import { BotPictureEditor } from "./channels/BotPictureEditor";
import { MemberAvatar } from "./channels/ChannelAvatar";
import { useEnvironmentBots } from "./channels/ChannelDialog";
import { ChannelFolders } from "./channels/ChannelFolders";
import { ChannelRoutines } from "./channels/ChannelRoutines";
import { BotMarketplace, PublishAgentDialog } from "./settings/BotMarketplace";
import { BotMemoriesDialogHost, openBotMemoriesDialog } from "./settings/BotMemoriesDialog";
import { BotSkills } from "./settings/BotSkills";
import { useBotDirectMessages } from "./sidebar/botDirectMessages";
import { openOpenBotShareCard } from "./sidebar/OpenBotShareCard";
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

export function reportBotFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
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

/** Removes a bot once the person confirms; its project, duties and threads stay. */
export function useRemoveBot() {
  const gt = useGT();
  const removeBot = useAtomCommand(serverEnvironment.removeOpenBotBot);
  const restoreBot = useAtomCommand(serverEnvironment.restoreOpenBotBot);
  return async (environmentId: EnvironmentId, bot: OpenBotBot) => {
    const message = `${gt`Remove ${{ bot: bot.name }}?`}\n${gt`Its project, duties and threads stay, and you can restore it in Settings.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    const result = await removeBot({ environmentId, input: { botId: bot.id } });
    if (result._tag !== "Success") return;
    const toastId = toastManager.add({
      type: "info",
      title: gt`Bot removed`,
      description: bot.name,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          void restoreBot({ environmentId, input: { botId: bot.id } });
        },
      },
    });
  };
}

export type BotDialogRequest =
  | { readonly kind: "create"; readonly environmentId: EnvironmentId }
  | {
      readonly kind: "edit";
      readonly environmentId: EnvironmentId;
      readonly bot: OpenBotBot;
      readonly initialAction?: "publish";
      readonly focusSettingId?: OpenBotSettingLinkId;
    };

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
    : `edit:${request.environmentId}:${request.bot.id}:${request.initialAction ?? "edit"}:${request.focusSettingId ?? ""}`;

function BotDialog({ request }: { readonly request: BotDialogRequest }) {
  const gt = useGT();
  const m = useMessages();
  const { open: openDm } = useBotDirectMessages();
  const formId = useId();
  const nameId = useId();
  const titleId = useId();
  const dutiesId = useId();
  const providerLabelId = useId();
  const panelContentRef = useRef<HTMLDivElement | null>(null);
  const { environmentId } = request;
  const canManageRoutines = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const canUseMarketplace = useAtomValue(
    serverEnvironment.openBotMarketplace.permissionAtom(environmentId),
  );
  const editing = request.kind === "edit" ? request.bot : null;
  const focusSettingId = request.kind === "edit" ? request.focusSettingId : undefined;
  const runtime = useBotRuntime(environmentId, editing);
  // The picture saves on its own, so show it as the server has it now.
  const liveBot = useEnvironmentBots(environmentId).find((bot) => bot.id === editing?.id);
  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot, { reportFailure: false });
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const readInstructions = useAtomCommand(serverEnvironment.readOpenBotInstructions);
  const saveInstructions = useAtomCommand(serverEnvironment.saveOpenBotInstructions, {
    reportFailure: false,
  });
  const layout = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarLayout({ environmentId, input: {} })),
    () => null,
  );
  const folders = openBotSidebarFolders(layout);
  const existingFolder = editing ? (layout?.agentAssignments[editing.id] ?? null) : null;
  const [folder, setFolder] = useState<string | null | undefined>(undefined);
  const [appearance, setAppearance] = useState<ProfileAppearance | null>(null);
  const [preview, setPreview] = useState<OpenBotProfileDraft | null>(null);
  const [step, setStep] = useState(0);
  const [name, setName] = useState(editing?.name ?? "");
  const [title, setTitle] = useState(editing?.title ?? "");
  const [runChanges, setRunChanges] = useState<OpenBotRunSettings>({});
  const runSettings: OpenBotRunSettings = { ...editing, ...runChanges };
  const [duties, setDuties] = useState("");
  // An edit loads the rules file first; a new bot has none yet.
  const [loaded, setLoaded] = useState<OpenBotInstructions | null>(null);
  const [stale, setStale] = useState(false);
  const [pickedBackups, setPickedBackups] = useState<OpenBotBackupModels | null>(null);
  const [busy, setBusy] = useState(editing !== null);
  const [publishOpen, setPublishOpen] = useState(
    request.kind === "edit" && request.initialAction === "publish",
  );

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to and focuses the targeted setting anchor requested by SettingLinkChatCard
  useEffect(() => {
    if (!focusSettingId) return;
    const container = panelContentRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-setting-link-id="${focusSettingId}"]`,
    );
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    const control = target.matches("button, input, textarea, select")
      ? target
      : target.querySelector<HTMLElement>("button:not(:disabled), input, textarea, select");
    control?.focus({ preventScroll: true });
  }, [focusSettingId]);

  const draft = profileDraft({
    bot: liveBot ?? editing,
    name,
    title,
    duties,
    appearance,
    sectionId: folder === undefined ? existingFolder : folder,
  });
  const applyProfile = (profile: OpenBotProfileDraft) => {
    setName(profile.name);
    setTitle(profile.title);
    setDuties(profileDuties(duties, editing != null).replace(profile.description));
    setAppearance(profileAppearance(profile));
    setFolder(profile.sectionId);
    setPreview(null);
  };
  const mergeRunChanges = (patch: OpenBotRunSettings) => {
    setRunChanges((current) => ({ ...current, ...patch }));
  };
  const folderChange =
    folder !== undefined && folder != existingFolder ? { sectionId: folder } : {};
  const trimmedName = name.trim();
  const trimmedTitle = title.trim();
  const identityChanged =
    folderChange.sectionId !== undefined ||
    appearance != null ||
    (editing !== null && (trimmedName !== editing.name || trimmedTitle !== editing.title));
  const runtimeChanged =
    runtime.modelChanged || runtime.modeChanged || Object.keys(runChanges).length > 0;
  const backups = pickedBackups ?? editing?.backupModels ?? { automatic: true, order: [] };
  const backupsChanged = pickedBackups !== null;
  const changed =
    editing === null ||
    identityChanged ||
    runtimeChanged ||
    backupsChanged ||
    (loaded !== null && duties !== loaded.text);
  const canSubmit =
    !busy &&
    !preview &&
    duties.length <= OPENBOT_INSTRUCTIONS_MAX_LENGTH &&
    !stale &&
    trimmedName.length > 0 &&
    changed &&
    (editing === null || loaded !== null);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    if (editing === null) {
      const result = await createBot({
        environmentId,
        input: {
          ...folderChange,
          name: trimmedName,
          ...appearance,
          ...runChanges,
          title: trimmedTitle,
          duties,
          ...(runtime.selection ? { modelSelection: runtime.selection } : {}),
          runtimeMode: runtime.runtimeMode,
        },
      });
      setBusy(false);
      if (result._tag === "Success") {
        close();
        if (result.value?.projectId) {
          void openDm(environmentId, result.value, true);
        }
        return;
      }
      return reportBotFailure(gt`Could not create ${{ bot: trimmedName }}`, result);
    }
    if (identityChanged || runtimeChanged || backupsChanged) {
      const result = await updateBot({
        environmentId,
        input: {
          ...folderChange,
          botId: editing.id,
          ...(appearance && loaded
            ? { reviewedRules: { expected: loaded.text, text: duties }, avatarImage: null }
            : {}),
          ...appearance,
          ...runChanges,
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
        if (result._tag == "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          if (isOpenBotBotError(error) && error.reason == "changed") return setStale(true);
        }
        return reportBotFailure(gt`Could not save ${{ bot: editing.name }}`, result);
      }
    }
    if (!appearance && loaded !== null && duties !== loaded.text) {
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

  const applyRolePreset = (preset: BotRolePreset) => {
    setName(m(preset.name));
    setTitle(m(preset.title));
    setDuties(m(preset.duties));
    setAppearance({ avatarSeed: preset.avatarSeed, avatarHue: preset.avatarHue });
    setPreview(null);
  };

  const activeBot = liveBot ?? editing;

  const identityForm = (
    <form
      id={formId}
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {editing === null ? (
        <div className="grid gap-2">
          <div className="text-xs font-medium text-muted-foreground">
            <T>Engineering role templates</T>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {BOT_ROLE_PRESETS.map((preset) => {
              const selected =
                appearance?.avatarSeed === preset.avatarSeed &&
                trimmedName === m(preset.name).trim();
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={selected}
                  onClick={() => applyRolePreset(preset)}
                  className={
                    selected
                      ? "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium text-foreground transition-colors"
                      : "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-card px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent/50 hover:text-foreground"
                  }
                >
                  <MemberAvatar
                    id={preset.avatarSeed}
                    name={m(preset.name)}
                    avatarSeed={preset.avatarSeed}
                    avatarHue={preset.avatarHue}
                    className="size-4"
                  />
                  <span>{m(preset.name)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {!editing || loaded ? (
        <BotProfileGenerator
          environmentId={environmentId}
          modelSelection={runtime.selection}
          folders={folders}
          {...(draft ? { draft } : {})}
          disabled={busy}
          preview={preview}
          onPreviewChange={setPreview}
          onApply={applyProfile}
          onBusyChange={setBusy}
        />
      ) : null}
      {appearance ? (
        <div className="flex items-center gap-2">
          <MemberAvatar
            id={appearance.avatarSeed}
            name={name}
            avatarHue={appearance.avatarHue}
            className="size-10"
          />
          {folders.find((f) => f.id == folder)?.name}
        </div>
      ) : editing !== null ? (
        <BotPictureEditor environmentId={environmentId} bot={activeBot ?? editing} />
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
      <BotChatColorControl
        value={runSettings.chatColor}
        disabled={busy}
        onChange={(chatColor) => mergeRunChanges({ chatColor })}
      />
      {editing !== null ? (
        <div id={botSettingAnchorId("agent.model")} data-setting-link-id="agent.model">
          <BotModelControls runtime={runtime} />
        </div>
      ) : null}
      {editing !== null ? (
        <div
          id={botSettingAnchorId("agent.backup-models")}
          data-setting-link-id="agent.backup-models"
        >
          <BotBackupModels
            runtime={runtime}
            botName={trimmedName || editing.name}
            value={backups}
            onChange={setPickedBackups}
          />
        </div>
      ) : null}
      {editing !== null ? (
        <BotVoiceControl
          liveVoice={runSettings.liveVoice}
          spokenVoice={runSettings.spokenVoice}
          disabled={busy}
          onLiveChange={(liveVoice) => mergeRunChanges({ liveVoice })}
          onSpokenChange={(spokenVoice) => mergeRunChanges({ spokenVoice })}
        />
      ) : null}
      <BotRunSettingsFields runSettings={runSettings} disabled={busy} onChange={mergeRunChanges} />
      {editing !== null ? (
        <BotPolicySwitches environmentId={environmentId} botId={editing.id} />
      ) : null}
      {editing !== null ? (
        <BotBrowserProfileControl
          environmentId={environmentId}
          botId={editing.id}
          onManageClose={close}
        />
      ) : null}
      {editing !== null ? (
        <BotNotificationControl
          environmentId={environmentId}
          bot={activeBot ?? editing}
          onOpenSettingsClose={close}
        />
      ) : null}
      {editing !== null ? (
        <BotWorkingDirectoryRow workspacePath={(activeBot ?? editing).workspacePath} />
      ) : null}
      {editing ? (
        <div id={botSettingAnchorId("agent.folders")} data-setting-link-id="agent.folders">
          <ChannelFolders environmentId={environmentId} bot={editing} />
        </div>
      ) : null}
      {editing && runSettings.access == "workspace" ? (
        <ChannelFolders environmentId={environmentId} bot={editing} exclusions />
      ) : null}
      {editing && canManageRoutines ? (
        <div id={botSettingAnchorId("agent.routines")} data-setting-link-id="agent.routines">
          <ChannelRoutines
            environmentId={environmentId}
            target={{ botId: editing.id }}
            name={editing.name}
          />
        </div>
      ) : null}
      {editing?.workspacePath ? (
        <div id={botSettingAnchorId("agent.skills")} data-setting-link-id="agent.skills">
          <BotSkills environmentId={environmentId} botId={editing.id} />
        </div>
      ) : null}
      <div
        id={botSettingAnchorId("agent.instructions")}
        data-setting-link-id="agent.instructions"
        className="grid gap-1.5"
      >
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
                <BotMarketplace
                  environmentId={environmentId}
                  botId={null}
                  modelSelection={runtime.selection}
                  onInstall={close}
                />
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
        <DialogPanel>
          <div ref={panelContentRef} className="grid gap-4">
            {identityForm}
            <BotQuickLinks
              environmentId={environmentId}
              bot={activeBot ?? editing}
              onStartNewChat={async () => {
                close();
                await openDm(environmentId, activeBot ?? editing, true);
              }}
              onCloseParent={close}
            />
            <BotMarketplace
              environmentId={environmentId}
              botId={editing.id}
              modelSelection={null}
              onInstall={close}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <div className="me-auto flex flex-wrap items-center gap-2">
            {canUseMarketplace ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setPublishOpen(true)}
              >
                <StoreIcon aria-hidden />
                <T>Publish to Marketplace</T>
              </Button>
            ) : null}
            <span
              id={botSettingAnchorId("agent.memories")}
              data-setting-link-id="agent.memories"
              className="inline-flex"
            >
              <Button
                id={botSettingAnchorId("agent.builtin-memory")}
                data-setting-link-id="agent.builtin-memory"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => openBotMemoriesDialog({ environmentId, bot: activeBot ?? editing })}
              >
                <BrainIcon aria-hidden />
                <T>Memories</T>
              </Button>
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() =>
                openOpenBotShareCard({
                  kind: "bot",
                  name: trimmedName || editing.name,
                  title: title.trim(),
                  avatarHue: appearance?.avatarHue ?? editing.avatarHue,
                  modelLabel: editing.modelSelection?.model ?? null,
                })
              }
            >
              <Share2Icon aria-hidden />
              <T>Share card</T>
            </Button>
          </div>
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
      {canUseMarketplace ? (
        <PublishAgentDialog
          environmentId={environmentId}
          bot={activeBot ?? editing}
          open={publishOpen}
          onOpenChange={setPublishOpen}
        />
      ) : null}
    </Dialog>
  );
}
