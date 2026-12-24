import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { OpenBotImportResult } from "@t3tools/contracts/openbotImport";
import { BotImportSession } from "@t3tools/shared/openbotImport";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  BrainIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderOpenIcon,
  HashIcon,
  InfoIcon,
  LockIcon,
  MessageCircleIcon,
  MonitorIcon,
  PlugIcon,
  PuzzleIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";

import { desktopLocalBackendId } from "../../connection/desktopLocal";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  BotImportGuide,
  type BotImportSetup,
  type BotImportSource,
  GrokLogo,
  HermesLogo,
  readStoredImportSetup,
  writeStoredImportSetup,
} from "./BotImportExportSkills";
import { BotTransferNotes, BotTransferUploadProgress } from "./BotTransferParts";

type HermesPreview = Extract<OpenBotImportResult, { _tag: "hermesPreview" }>;
type HermesItem = HermesPreview["profiles"][number]["items"][number];
type HermesItemKind = HermesItem["kind"];

const HERMES_ITEM_ICONS: Record<HermesItemKind, typeof BookOpenIcon> = {
  instructions: BookOpenIcon,
  memories: BrainIcon,
  skills: PuzzleIcon,
  skill: PuzzleIcon,
  builtInSkills: PuzzleIcon,
  mcpServer: PlugIcon,
  routines: CalendarClockIcon,
  routine: CalendarClockIcon,
  terminal: SlidersHorizontalIcon,
  gateway: MessageCircleIcon,
  secrets: LockIcon,
  history: MessageCircleIcon,
};

function formatArchiveDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const now = new Date();
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

function sourceDisplayName(sourceApp: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper product name.
  if (sourceApp === "grok-bot") return "Grok Bot";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper product name.
  if (sourceApp === "hermes-agent") return "Hermes Agent";
  return sourceApp;
}

export function BotImport({
  environment,
  openBot,
}: {
  environment: EnvironmentPresentation;
  openBot: (id: string) => void;
}) {
  const environmentId = environment.environmentId;
  const picker = window.desktopBridge?.pickFolder;
  const entryTarget = environment.entry?.target ?? null;
  const targetEnvironmentId = picker && entryTarget ? desktopLocalBackendId(entryTarget) : null;
  const hasNativePicker = Boolean(picker && targetEnvironmentId != null);
  const isLocalMachine = entryTarget ? desktopLocalBackendId(entryTarget) != null : false;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const gt = useGT();
  const m = useMessages();
  const fileInput = useRef<HTMLInputElement>(null);
  const [selectedSource, setSelectedSource] = useState<BotImportSource | null>(null);
  const [setups, setSetups] = useState<Record<BotImportSource, BotImportSetup>>(() => ({
    "grok-bot": readStoredImportSetup("grok-bot", false),
    "hermes-agent": readStoredImportSetup("hermes-agent", true),
  }));
  const [manualPath, setManualPath] = useState("");
  const [manualPathOpen, setManualPathOpen] = useState(false);

  const allowed = useAtomValue(serverEnvironment.openBotImport.permissionAtom(environmentId));
  const request = useAtomCommand(serverEnvironment.openBotImport);
  const [session] = useState(
    () =>
      new BotImportSession(async (input) => {
        const result = await request({ environmentId, input });
        return result._tag == "Success" ? result.value : null;
      }),
  );
  const page = useSyncExternalStore(session.subscribe, session.snapshot);
  if (!allowed) return null;

  const hermesDefaultHome =
    page._tag === "hermesReview"
      ? page.preview.home
      : page._tag === "hermesMissing"
        ? page.home
        : null;

  const items = session.items(page, m, {
    canManageProviders,
    openBot,
    pickHermesFolder: hasNativePicker
      ? (home) =>
          picker!({
            initialPath: home,
            targetEnvironmentId: targetEnvironmentId!,
            showHiddenFiles: true,
          })
      : async () => manualPath.trim() || null,
  });

  const chooseFolderButtonKey = "button/" + m(msg("Choose the Hermes folder"));
  const chooseAnotherFolderButtonKey = "button/" + m(msg("Choose another folder"));
  const readHermesButtonKey = "button/" + m(msg("Import from Hermes Agent"));
  const cancelButtonKey = "button/" + m(msg("Cancel"));
  const backButtonKey = "button/" + m(msg("Back"));
  const importButtonKey = "button/" + m(msg("Import"));
  const importCopiesButtonKey = "button/" + m(msg("Import copies"));

  const buttonByKey = (key: string) =>
    items.find((item) => item.kind === "button" && item.key === key) as
      | Extract<(typeof items)[number], { kind: "button" }>
      | undefined;

  const choiceByKey = (key: string) =>
    items.find((item) => item.kind === "choice" && item.key === key) as
      | Extract<(typeof items)[number], { kind: "choice" }>
      | undefined;

  const handleSetupChange = (source: BotImportSource, next: BotImportSetup) => {
    setSetups((prev) => ({ ...prev, [source]: next }));
    writeStoredImportSetup(source, next);
  };

  const openFilePicker = () => {
    fileInput.current?.click();
  };

  const triggerReadHermes = () => {
    buttonByKey(readHermesButtonKey)?.run();
  };

  const submitManualPath = (runPick: () => void) => {
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    setManualPathOpen(false);
    runPick();
  };

  const renderZipInput = page._tag === "idle" || page._tag === "error" || page._tag === "review";

  const showLanding = selectedSource === null && (page._tag === "idle" || page._tag === "error");
  const showGuide = selectedSource !== null && (page._tag === "idle" || page._tag === "error");

  return (
    <div className="space-y-3 p-3">
      {renderZipInput ? (
        <input
          hidden
          ref={fileInput}
          type="file"
          accept=".zip,application/zip"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) {
              void session.choose(async () => ({
                size: file.size,
                read: async (offset, length) =>
                  new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
              }));
            }
          }}
        />
      ) : null}

      {showLanding ? (
        <section className="space-y-3">
          <header className="space-y-0.5">
            <h3 className="text-sm font-semibold">
              <T>Where are your bots now?</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              {isLocalMachine ? (
                <T>
                  T3 Code copies them to this computer. You see every item before anything changes.
                </T>
              ) : (
                <T>
                  T3 Code copies them to this server. You see every item before anything changes.
                </T>
              )}
            </p>
          </header>

          {page._tag === "error" ? (
            <Alert variant="error" size="compact">
              <TriangleAlertIcon aria-hidden />
              <AlertTitle>
                <T>The export could not be opened</T>
              </AlertTitle>
              <AlertDescription>
                <T>Could not read the ZIP file.</T>
              </AlertDescription>
            </Alert>
          ) : null}

          <ul className="space-y-1.5">
            <li>
              <button
                type="button"
                onClick={() => setSelectedSource("hermes-agent")}
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
              >
                <HermesLogo className="size-7 shrink-0" />
                <span className="min-w-0 flex-1">
                  {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Proper product name. */}
                  <span className="block text-sm font-medium">Hermes Agent</span>
                  <span className="block text-xs text-muted-foreground">
                    {isLocalMachine ? (
                      <T>
                        Read the Hermes folder on this computer, or export a .zip file from Hermes.
                      </T>
                    ) : (
                      <T>
                        Read the Hermes folder on the server, or export a .zip file from Hermes.
                      </T>
                    )}
                  </span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => setSelectedSource("grok-bot")}
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                  <GrokLogo className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Proper product name. */}
                  <span className="block text-sm font-medium">Grok Bot</span>
                  <span className="block text-xs text-muted-foreground">
                    <T>In the cloud. An export agent there makes a .zip file.</T>
                  </span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
            <li>
              <Link
                to="/settings/maintenance"
                search={{ machine: environmentId }}
                hash="instance-transfer"
                className="flex w-full items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <MonitorIcon className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    <T>Transfer from another computer</T>
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    <T>Use Transfer to move bots and settings together.</T>
                  </span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          </ul>
        </section>
      ) : null}

      {showGuide && selectedSource ? (
        <div className="space-y-3">
          <Button type="button" variant="ghost" size="xs" onClick={() => setSelectedSource(null)}>
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>Back</T>
          </Button>
          <BotImportGuide
            source={selectedSource}
            setup={setups[selectedSource]}
            onSetupChange={(next) => handleSetupChange(selectedSource, next)}
            onReadFolder={selectedSource === "hermes-agent" ? triggerReadHermes : undefined}
            folderOnServer={!isLocalMachine}
            onChooseFile={openFilePicker}
            error={page._tag === "error" ? gt`Could not read the ZIP file.` : null}
          />
        </div>
      ) : null}

      {page._tag === "upload" ? (
        <div className="space-y-2.5">
          <BotTransferUploadProgress
            progress={{
              sent: page.received,
              total: page.size,
              phase: page.received >= page.size ? "reading" : "uploading",
            }}
          />
          <div className="flex justify-end">
            <Button type="button" size="xs" variant="outline" onClick={() => session.cancel()}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {page._tag === "applying" ? (
        <p className="text-xs text-muted-foreground" role="status">
          <T>Importing…</T>
        </p>
      ) : null}

      {page._tag === "readingHermes" ? (
        <div className="space-y-2.5">
          <Button type="button" variant="ghost" size="xs" onClick={() => session.cancel()}>
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>Back</T>
          </Button>
          <p className="text-xs text-muted-foreground" role="status">
            <T>Reading the Hermes profiles…</T>
          </p>
        </div>
      ) : null}

      {page._tag === "hermesMissing" ? (
        <div className="space-y-3">
          <Button type="button" variant="ghost" size="xs" onClick={() => session.cancel()}>
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>Back</T>
          </Button>
          <Alert variant="warning" size="compact">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>
              {isLocalMachine ? (
                <T>No Hermes profiles on this computer</T>
              ) : (
                <T>No Hermes profiles on this server</T>
              )}
            </AlertTitle>
            <AlertDescription>
              {isLocalMachine ? (
                <T>
                  If Hermes uses another folder, for example one set by HERMES_HOME, choose that
                  folder.
                </T>
              ) : (
                <T>
                  T3 Code reads the Hermes folder on this server. To import Hermes from another
                  computer, export a .zip file from Hermes or enter the server path below.
                </T>
              )}
            </AlertDescription>
          </Alert>
          {(() => {
            const chooseBtn = buttonByKey(chooseFolderButtonKey);
            if (!chooseBtn) return null;
            if (hasNativePicker) {
              return (
                <Button type="button" size="sm" variant="outline" onClick={chooseBtn.run}>
                  <FolderOpenIcon className="size-3.5" aria-hidden />
                  {chooseBtn.label}
                </Button>
              );
            }
            return (
              <form
                className="flex w-full flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitManualPath(chooseBtn.run);
                }}
              >
                <div className="min-w-56 flex-1">
                  <Input
                    size="compact"
                    value={manualPath}
                    onChange={(event) => setManualPath(event.target.value)}
                    placeholder={
                      hermesDefaultHome
                        ? gt`Server Hermes directory (e.g. ${{ path: hermesDefaultHome }})`
                        : gt`Server Hermes directory path (e.g. ~/.hermes)`
                    }
                    aria-label={gt`Server Hermes directory path`}
                  />
                </div>
                <Button type="submit" size="sm" variant="outline" disabled={!manualPath.trim()}>
                  <FolderOpenIcon className="size-3.5" aria-hidden />
                  <T>Load folder</T>
                </Button>
              </form>
            );
          })()}
        </div>
      ) : null}

      {page._tag === "hermesReview" ? (
        <HermesReviewPanel
          page={page}
          items={items}
          hasNativePicker={hasNativePicker}
          canManageProviders={canManageProviders}
          manualPath={manualPath}
          manualPathOpen={manualPathOpen}
          onManualPathChange={setManualPath}
          onManualPathOpenChange={setManualPathOpen}
          onSubmitManualPath={submitManualPath}
          chooseAnotherBtn={buttonByKey(chooseAnotherFolderButtonKey)}
          onCancel={() => session.cancel()}
        />
      ) : null}

      {page._tag === "review" ? (
        <ZipReviewPanel
          page={page}
          choiceByKey={choiceByKey}
          cancelBtn={buttonByKey(cancelButtonKey)}
          backBtn={buttonByKey(backButtonKey)}
          importBtn={buttonByKey(importButtonKey)}
          importCopiesBtn={buttonByKey(importCopiesButtonKey)}
          onChooseAnother={openFilePicker}
        />
      ) : null}

      {page._tag === "imported" ? (
        <ImportResultPanel
          page={page}
          openBot={openBot}
          onDone={() => {
            session.cancel();
            setSelectedSource(null);
          }}
        />
      ) : null}
    </div>
  );
}

type SessionItems = ReturnType<BotImportSession["items"]>;
type ButtonItem = Extract<SessionItems[number], { kind: "button" }>;
type ChoiceItem = Extract<SessionItems[number], { kind: "choice" }>;
type ReviewPage = Extract<ReturnType<BotImportSession["snapshot"]>, { _tag: "review" }>;
type HermesReviewPage = Extract<ReturnType<BotImportSession["snapshot"]>, { _tag: "hermesReview" }>;
type ImportedPage = Extract<ReturnType<BotImportSession["snapshot"]>, { _tag: "imported" }>;

function ZipReviewPanel({
  page,
  choiceByKey,
  cancelBtn,
  backBtn,
  importBtn,
  importCopiesBtn,
  onChooseAnother,
}: {
  readonly page: ReviewPage;
  readonly choiceByKey: (key: string) => ChoiceItem | undefined;
  readonly cancelBtn: ButtonItem | undefined;
  readonly backBtn: ButtonItem | undefined;
  readonly importBtn: ButtonItem | undefined;
  readonly importCopiesBtn: ButtonItem | undefined;
  readonly onChooseAnother: () => void;
}) {
  const gt = useGT();
  const { agents, channels, warnings, sourceApp, exportedAt } = page.preview;
  const totalBytes = agents.reduce((sum, agent) => sum + agent.fileBytes, 0);
  const selectedAgents = agents.filter((agent) => !page.excluded.has("a/" + agent.key));
  const selectedByKey = new Map(selectedAgents.map((agent) => [agent.key, agent]));
  const excludedByKey = new Map(
    agents.filter((agent) => !selectedByKey.has(agent.key)).map((agent) => [agent.key, agent]),
  );
  const duplicates = selectedAgents.filter((agent) => agent.nameExists);
  const selectedChannelCount = channels.filter((channel) => {
    const hasMember = channel.memberKeys.some((key) => selectedByKey.has(key));
    return hasMember && !page.excluded.has("c/" + channel.key);
  }).length;

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-muted-foreground">
            <T>
              <Var>{sourceDisplayName(sourceApp)}</Var> export
            </T>
          </div>
          <div className="text-sm font-semibold">
            {gt`${plural({ count: agents.length }, { one: part`${{ count: agents.length }} bot`, other: part`${{ count: agents.length }} bots` })}`}
          </div>
          <div className="text-xs text-muted-foreground">
            {exportedAt ? (
              <T>
                Exported <Var>{formatArchiveDate(exportedAt)}</Var>
              </T>
            ) : null}
            {exportedAt ? " · " : null}
            {totalBytes > 0 ? (
              <T>
                <Var>{formatBytes(totalBytes)}</Var> of files
              </T>
            ) : (
              <T>No workspace files</T>
            )}
          </div>
        </div>
        <Button type="button" size="xs" variant="outline" onClick={onChooseAnother}>
          <UploadIcon className="size-3.5" aria-hidden />
          <T>Choose another</T>
        </Button>
      </div>

      {warnings.length > 0 ? (
        <BotTransferNotes title={gt`Some items will not move`} notes={warnings} />
      ) : null}

      {duplicates.length > 0 ? (
        <Alert variant="warning" size="compact">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>
            {page.confirming ? <T>Import duplicate bots?</T> : <T>Duplicate bot names</T>}
          </AlertTitle>
          <AlertDescription>
            <T>
              These bots already exist on this server:{" "}
              <Var>{duplicates.map((agent) => agent.name).join(", ")}</Var>. The import adds a
              separate copy of each one with its own chats, files, and memories.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <h4 className="font-semibold">
            <T>Bots</T>
          </h4>
          <span className="text-muted-foreground">
            <T>
              <Var>{selectedAgents.length}</Var> of <Var>{agents.length}</Var> selected
            </T>
          </span>
        </div>
        <ul className="space-y-1">
          {agents.map((agent) => {
            const choice = choiceByKey("a/" + agent.key);
            const checked = choice ? choice.checked : !page.excluded.has("a/" + agent.key);
            return (
              <li key={agent.key}>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-background px-2.5 py-2">
                  <Checkbox
                    checked={checked}
                    disabled={choice?.disabled}
                    aria-label={agent.name}
                    onCheckedChange={() => choice?.run()}
                  />
                  <MemberAvatar id={agent.key} name={agent.name} className="size-7" />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium wrap-anywhere">{agent.name}</span>
                      {agent.nameExists ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span
                                tabIndex={0}
                                className="inline-flex items-center gap-1 text-xs text-warning-foreground"
                                aria-label={gt`A bot named ${{ name: agent.name }} already exists. The import adds another one.`}
                              />
                            }
                          >
                            <Badge variant="outline" size="sm">
                              <InfoIcon className="size-3" aria-hidden />
                              <T>Name already used</T>
                            </Badge>
                          </TooltipTrigger>
                          <TooltipPopup>
                            <T>
                              A bot named <Var>{agent.name}</Var> already exists. The import adds
                              another one.
                            </T>
                          </TooltipPopup>
                        </Tooltip>
                      ) : null}
                    </span>
                    {agent.title ? (
                      <span className="block text-xs text-muted-foreground">{agent.title}</span>
                    ) : null}
                    <span className="block text-xs text-muted-foreground">
                      <T>
                        <Var>{agent.skillCount}</Var> skills · <Var>{agent.routineCount}</Var>{" "}
                        routines · <Var>{agent.memoryCount}</Var> memories
                      </T>
                      {agent.fileCount > 0 ? (
                        <>
                          {" · "}
                          <T>
                            <Var>{agent.fileCount}</Var> files
                          </T>
                        </>
                      ) : null}
                    </span>
                  </span>
                  {agent.fileBytes > 0 ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatBytes(agent.fileBytes)}
                    </span>
                  ) : null}
                </label>
              </li>
            );
          })}
        </ul>
      </section>

      {channels.length > 0 ? (
        <section className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <h4 className="font-semibold">
              <T>Channels</T>
            </h4>
            <span className="text-muted-foreground">
              <T>
                <Var>{selectedChannelCount}</Var> of <Var>{channels.length}</Var> selected
              </T>
            </span>
          </div>
          <ul className="space-y-1">
            {channels.map((channel) => {
              const choice = choiceByKey("c/" + channel.key);
              const members = channel.memberKeys.filter((key) => selectedByKey.has(key));
              const missing = channel.memberKeys
                .filter((key) => !selectedByKey.has(key))
                .map((key) => excludedByKey.get(key)?.name ?? key);
              const disabled = choice ? choice.disabled : members.length === 0;
              const checked = choice
                ? choice.checked
                : !disabled && !page.excluded.has("c/" + channel.key);
              return (
                <li key={channel.key}>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-background px-2.5 py-2 has-disabled:opacity-60">
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      aria-label={channel.name}
                      onCheckedChange={() => choice?.run()}
                    />
                    <span className="flex shrink-0 -space-x-1.5 pt-0.5" aria-hidden>
                      {channel.memberKeys.slice(0, 3).map((memberKey) => (
                        <MemberAvatar
                          key={memberKey}
                          id={memberKey}
                          name={
                            selectedByKey.get(memberKey)?.name ??
                            excludedByKey.get(memberKey)?.name ??
                            memberKey
                          }
                          className="size-6 ring-1 ring-background"
                        />
                      ))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium wrap-anywhere">
                        {channel.name}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        <T>
                          <Var>{channel.memberKeys.length}</Var> bots ·{" "}
                          <Var>{channel.routineCount}</Var> routines ·{" "}
                          <Var>{channel.memoryCount}</Var> memories
                        </T>
                      </span>
                      {missing.length > 0 ? (
                        <span className="block text-xs text-muted-foreground">
                          {members.length === 0 ? (
                            <T>Select at least one of its bots to import it.</T>
                          ) : (
                            <T>
                              Imports without <Var>{missing.join(", ")}</Var>.
                            </T>
                          )}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {page.confirming ? (
          <>
            {backBtn ? (
              <Button type="button" size="sm" variant="ghost" onClick={backBtn.run}>
                {backBtn.label}
              </Button>
            ) : null}
            {importCopiesBtn ? (
              <Button type="button" size="sm" variant="default" onClick={importCopiesBtn.run}>
                {importCopiesBtn.label}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            {cancelBtn ? (
              <Button type="button" size="sm" variant="ghost" onClick={cancelBtn.run}>
                {cancelBtn.label}
              </Button>
            ) : null}
            {importBtn ? (
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={importBtn.disabled}
                onClick={importBtn.run}
              >
                {importBtn.label}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function HermesReviewPanel({
  page,
  items,
  hasNativePicker,
  canManageProviders,
  manualPath,
  manualPathOpen,
  onManualPathChange,
  onManualPathOpenChange,
  onSubmitManualPath,
  chooseAnotherBtn,
  onCancel,
}: {
  readonly page: HermesReviewPage;
  readonly items: SessionItems;
  readonly hasNativePicker: boolean;
  readonly canManageProviders: boolean;
  readonly manualPath: string;
  readonly manualPathOpen: boolean;
  readonly onManualPathChange: (value: string) => void;
  readonly onManualPathOpenChange: (open: boolean) => void;
  readonly onSubmitManualPath: (runPick: () => void) => void;
  readonly chooseAnotherBtn: ButtonItem | undefined;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const choiceByKey = (key: string) =>
    items.find((item) => item.kind === "choice" && item.key === key) as ChoiceItem | undefined;
  const buttonByKey = (key: string) =>
    items.find((item) => item.kind === "button" && item.key === key) as ButtonItem | undefined;
  const primaryButton = items.find((item) => item.kind === "button" && item.primary) as
    | ButtonItem
    | undefined;

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <HermesLogo className="size-4 shrink-0" />
            <T>Bots from Hermes Agent</T>
          </div>
          <div className="text-sm font-semibold">
            {gt`${plural({ count: page.preview.profiles.length }, { one: part`${{ count: page.preview.profiles.length }} profile`, other: part`${{ count: page.preview.profiles.length }} profiles` })}`}
          </div>
          <div className="text-xs text-muted-foreground wrap-anywhere">
            <T>
              <Var>{page.preview.home}</Var> · read only · keys in .env are not copied
            </T>
          </div>
        </div>
        {chooseAnotherBtn ? (
          hasNativePicker ? (
            <Button type="button" size="xs" variant="outline" onClick={chooseAnotherBtn.run}>
              <FolderOpenIcon className="size-3.5" aria-hidden />
              {chooseAnotherBtn.label}
            </Button>
          ) : !manualPathOpen ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                if (!manualPath && page.preview.home) onManualPathChange(page.preview.home);
                onManualPathOpenChange(true);
              }}
            >
              <FolderOpenIcon className="size-3.5" aria-hidden />
              {chooseAnotherBtn.label}
            </Button>
          ) : null
        ) : null}
      </div>

      {!hasNativePicker && manualPathOpen && chooseAnotherBtn ? (
        <form
          className="flex w-full flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitManualPath(chooseAnotherBtn.run);
          }}
        >
          <div className="min-w-56 flex-1">
            <Input
              size="compact"
              value={manualPath}
              onChange={(event) => onManualPathChange(event.target.value)}
              placeholder={gt`Server Hermes directory (e.g. ${{ path: page.preview.home }})`}
              aria-label={gt`Server Hermes directory path`}
            />
          </div>
          <Button type="submit" size="xs" variant="outline" disabled={!manualPath.trim()}>
            <FolderOpenIcon className="size-3.5" aria-hidden />
            <T>Load folder</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onManualPathOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
        </form>
      ) : null}

      <div className="space-y-2.5">
        {page.preview.profiles.map((profile) => {
          const profileChoice = choiceByKey("profile/" + profile.key);
          const updateChoice = choiceByKey("update/" + profile.key);
          const expandButton = buttonByKey("button/expand/" + profile.key);
          const excluded = page.excluded.has(profile.key);
          const unchanged = page.unchanged.has(profile.key);
          const included = !excluded && !unchanged;
          const expanded = page.expanded.has(profile.key);

          return (
            <section
              key={profile.key}
              className="space-y-2 rounded-lg border border-border/70 bg-background p-2.5"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <Checkbox
                  checked={!excluded}
                  aria-label={profile.name}
                  onCheckedChange={() => profileChoice?.run()}
                />
                <MemberAvatar id={`hermes-${profile.key}`} name={profile.name} className="size-7" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium wrap-anywhere">{profile.name}</span>
                    {profile.agent ? (
                      <Badge variant="secondary" size="sm">
                        <T>Imported before</T>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted-foreground wrap-anywhere">
                    {profile.model ? `${profile.path} · ${profile.model}` : profile.path}
                  </div>
                </div>
                {expandButton ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-expanded={expanded}
                    onClick={expandButton.run}
                  >
                    {gt`${plural({ count: profile.items.length }, { one: part`${{ count: profile.items.length }} item`, other: part`${{ count: profile.items.length }} items` })}`}
                    <ChevronDownIcon
                      aria-hidden
                      className={cn(
                        "size-3.5 transition-transform duration-150",
                        expanded && "rotate-180",
                      )}
                    />
                  </Button>
                ) : null}
              </div>

              {profile.agent && updateChoice ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs">
                  <span className="text-muted-foreground">
                    <T>
                      <Var>{profile.agent.name}</Var> came from this profile. Its chats stay.
                    </T>
                  </span>
                  <ToggleGroup
                    aria-label={gt`What to do with ${{ name: profile.agent.name }}`}
                    value={[unchanged ? "leave" : "update"]}
                    onValueChange={([value]) => {
                      if ((value === "leave" && !unchanged) || (value === "update" && unchanged)) {
                        updateChoice.run();
                      }
                    }}
                  >
                    <ToggleGroupItem value="update" disabled={excluded}>
                      <T>Update it</T>
                    </ToggleGroupItem>
                    <ToggleGroupItem value="leave" disabled={excluded}>
                      <T>Leave it</T>
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
              ) : null}

              {expanded ? (
                <ul className={cn("space-y-1 pt-1", !included && "opacity-60")}>
                  {profile.items.map((item, index) => {
                    const Icon = HERMES_ITEM_ICONS[item.kind];
                    const allowKey = `allow/${profile.key}/${item.id}/${index}`;
                    const allowChoice = choiceByKey(allowKey);
                    const approvalId = `${profile.key}/${item.id}`;
                    const permitted = item.kind !== "mcpServer" || canManageProviders;
                    const checked = permitted && page.approved.has(approvalId);
                    return (
                      <li
                        key={`${profile.key}:${item.kind}:${item.id}:${item.names.join(",")}`}
                        className="flex items-start gap-2.5 rounded-md border border-border/50 px-2.5 py-1.5 text-xs"
                      >
                        <Icon
                          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium wrap-anywhere">
                            {hermesItemTitle(item, gt)}
                          </div>
                          {item.names.length > 0 &&
                          (item.kind === "skills" ||
                            item.kind === "routines" ||
                            item.kind === "secrets") ? (
                            <div className="text-muted-foreground wrap-anywhere">
                              {item.names.join(", ")}
                            </div>
                          ) : null}
                          {item.reason ? (
                            <div className="text-muted-foreground">
                              {hermesReasonLabel(item.reason, gt)}
                            </div>
                          ) : null}
                          {!permitted && item.status === "approve" ? (
                            <div className="text-muted-foreground">
                              <T>Managing MCP servers requires permission to manage providers.</T>
                            </div>
                          ) : null}
                        </div>
                        {item.status === "approve" ? (
                          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 pt-0.5">
                            <Checkbox
                              checked={checked}
                              disabled={!included || !permitted}
                              aria-label={gt`Allow ${{ name: hermesItemTitle(item, gt) }}`}
                              onCheckedChange={() => allowChoice?.run()}
                            />
                            <T>Allow</T>
                          </label>
                        ) : (
                          <Badge
                            variant={item.status === "ready" ? "secondary" : "outline"}
                            size="sm"
                          >
                            {item.status === "ready" ? <T>Imports</T> : <T>Not imported</T>}
                          </Badge>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        {primaryButton ? (
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={primaryButton.disabled}
            onClick={primaryButton.run}
          >
            {primaryButton.label}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ImportResultPanel({
  page,
  openBot,
  onDone,
}: {
  readonly page: ImportedPage;
  readonly openBot: (id: string) => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const imported = [...page.agents.filter((bot) => !page.updated?.has(bot.id)), ...page.channels];
  const updated = page.agents.filter((bot) => page.updated?.has(bot.id));
  const skippedRows = [...page.skipped, ...page.skippedChannels];

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          {page.agents.length > 0 ? (
            <CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden />
          ) : null}
          <T>Import finished</T>
        </div>
        {!imported.length && !updated.length ? (
          <p className="text-xs text-muted-foreground">
            <T>No bots were imported.</T>
          </p>
        ) : null}
        {imported.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Imported · <Var>{imported.map((row) => row.name).join(", ")}</Var>
            </T>
          </p>
        ) : null}
        {updated.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Updated · <Var>{updated.map((row) => row.name).join(", ")}</Var>
            </T>
          </p>
        ) : null}
      </div>

      {page.agents.length + page.channels.length > 0 ? (
        <ul className="space-y-1">
          {page.agents.map((bot) => (
            <li
              key={bot.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-1.5"
            >
              <span className="flex min-w-0 items-center gap-2">
                <MemberAvatar id={bot.id} name={bot.name} className="size-6" />
                <span className="truncate text-sm font-medium">{bot.name}</span>
              </span>
              <Button type="button" size="xs" variant="ghost" onClick={() => openBot(bot.id)}>
                <T>
                  Open <Var>{bot.name}</Var>
                </T>
                <ChevronRightIcon className="size-3.5" aria-hidden />
              </Button>
            </li>
          ))}
          {page.channels.map((channel) => (
            <li
              key={channel.id}
              className="flex items-center gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-1.5 text-sm"
            >
              <HashIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-medium">{channel.name}</span>
              <Badge variant="secondary" size="sm">
                <T>Channel</T>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}

      {skippedRows.length > 0 ? (
        <BotTransferNotes
          title={gt`Not imported`}
          notes={skippedRows.map((row) => `${row.name} · ${row.reason}`)}
        />
      ) : null}

      {page.warnings.length > 0 ? (
        <BotTransferNotes title={gt`Some items did not move`} notes={page.warnings} />
      ) : null}

      <div className="flex justify-end">
        <Button type="button" size="sm" variant="default" onClick={onDone}>
          <T>Done</T>
        </Button>
      </div>
    </div>
  );
}

function hermesItemTitle(item: HermesItem, gt: ReturnType<typeof useGT>): string {
  const name = item.names[0] ?? "";
  switch (item.kind) {
    case "instructions":
      return gt`SOUL.md → bot instructions`;
    case "memories":
      return gt`MEMORY.md and USER.md → memories (${{ count: item.count }})`;
    case "skills":
      return gt`${plural({ count: item.count }, { one: part`${{ count: item.count }} skill`, other: part`${{ count: item.count }} skills` })}`;
    case "builtInSkills":
      return gt`${plural({ count: item.count }, { one: part`${{ count: item.count }} built-in skill`, other: part`${{ count: item.count }} built-in skills` })}`;
    case "mcpServer":
      return gt`MCP server ${{ name }}`;
    case "routines":
      return gt`${plural({ count: item.count }, { one: part`${{ count: item.count }} routine`, other: part`${{ count: item.count }} routines` })}`;
    case "terminal":
      return gt`Terminal backend: ${{ name }}`;
    case "gateway":
      return gt`Delivery to ${{ names: item.names.join(", ") }}`;
    case "secrets":
      return gt`${plural({ count: item.count }, { one: part`${{ count: item.count }} secret`, other: part`${{ count: item.count }} secrets` })}`;
    case "history":
      return gt`Past sessions`;
    case "skill":
    case "routine":
      return name;
  }
}

function hermesReasonLabel(
  reason: NonNullable<HermesItem["reason"]>,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "defaultSoul":
      return gt`The default Hermes persona is skipped. The bot keeps its own instructions.`;
    case "scripts":
      return gt`This skill runs scripts. Allow it only if you trust the code.`;
    case "unsafeFile":
      return gt`The skill contains a secret file, a private key or an archive.`;
    case "invalidSkill":
      return gt`SKILL.md needs a valid name and description.`;
    case "duplicateSkill":
      return gt`Another skill in this profile has the same name.`;
    case "builtIn":
      return gt`These skills come with Hermes.`;
    case "mcpOff":
      return gt`The server starts disabled. Review it in Tools before enabling it.`;
    case "mcpNameTaken":
      return gt`An MCP server with this name already exists.`;
    case "routineSchedule":
      return gt`The schedule is unsupported or its time has passed.`;
    case "routineScript":
      return gt`This job runs a script without a bot.`;
    case "terminalBackend":
      return gt`The bot uses the terminal on this server.`;
    case "gateway":
      return gt`Reconnect delivery separately. The routines keep their instructions.`;
    case "secrets":
      return gt`Enter these keys again when a tool needs them.`;
    case "history":
      return gt`Chat history stays in Hermes. The bot can use imported memories.`;
  }
}
