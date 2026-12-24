import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_BOT_NAME_MAX_LENGTH,
  OPENBOT_BOT_TITLE_MAX_LENGTH,
  OPENBOT_INSTRUCTIONS_MAX_LENGTH,
  type OpenBotAvatarHue,
  type OpenBotProfileDraft,
  type OpenBotRunSettings,
} from "@t3tools/contracts/openbot";
import { openBotSidebarFolders } from "@t3tools/shared/openbotChannelPresentation";
import { profileAppearance, profileDraft } from "@t3tools/shared/openbotProfile";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, BotIcon, CheckIcon } from "lucide-react";
import { useId, useState } from "react";
import { create } from "zustand";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportBotFailure } from "../BotDialog";
import { BotModelControls, BotProviderGrid, useBotRuntime } from "../BotModelFields";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { BotMarketplace } from "../settings/BotMarketplace";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import { useSidebarSection } from "../sidebar/SidebarBots";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BotAvatarLookPicker, BotProfileGenerator, BotRunSettingsFields } from "./BotCreateShared";
import { BOT_ROLE_PRESETS, type BotRolePreset } from "./botRolePresets";
import { BotChatColorControl } from "./BotSettingsControls";

interface FirstBotOnboardingState {
  readonly dismissed: boolean;
  readonly requestedEnvironmentId: EnvironmentId | null;
  readonly dismiss: () => void;
  readonly reopen: (environmentId?: EnvironmentId | null) => void;
}

export const useFirstBotOnboardingStore = create<FirstBotOnboardingState>((set) => ({
  dismissed: false,
  requestedEnvironmentId: null,
  dismiss: () => set({ dismissed: true, requestedEnvironmentId: null }),
  reopen: (environmentId = null) =>
    set({ dismissed: false, requestedEnvironmentId: environmentId }),
}));

/**
 * Returns the target OpenBot environment when the user is in the Bots section with zero bots
 * across all ready environments and has not dismissed onboarding for this session.
 */
export function useFirstBotOnboardingTarget(disabled: boolean): EnvironmentId | null {
  const { section } = useSidebarSection();
  const dismissed = useFirstBotOnboardingStore((state) => state.dismissed);
  const requestedEnvironmentId = useFirstBotOnboardingStore(
    (state) => state.requestedEnvironmentId,
  );
  const environments = useOpenBotEnvironments();
  if (disabled || section !== "bots" || environments.length === 0) return null;
  if (requestedEnvironmentId !== null) {
    const requested = environments.find((entry) => entry.environmentId === requestedEnvironmentId);
    if (requested) return requested.environmentId;
  }
  if (dismissed) return null;
  // Live stream subscriptions keep `waiting: true` while open; only initial results are still loading.
  const hasLoading = environments.some((entry) => AsyncResult.isInitial(entry.bots));
  if (hasLoading) return null;
  const totalBots = environments.reduce(
    (sum, entry) => sum + (AsyncResult.getOrElse(entry.bots, () => null)?.bots.length ?? 0),
    0,
  );
  if (totalBots > 0) return null;
  const ready = environments.find((entry) => entry.bots._tag === "Success");
  return ready?.environmentId ?? null;
}

const DEFAULT_PRESET = BOT_ROLE_PRESETS[0]!;
const COMPANY_PRESETS = BOT_ROLE_PRESETS.slice(1);

export function FirstBotOnboarding({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const dismiss = useFirstBotOnboardingStore((state) => state.dismiss);
  const canCreate = useAtomValue(serverEnvironment.createOpenBotBot.permissionAtom(environmentId));
  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot, { reportFailure: false });
  const { open: openDm } = useBotDirectMessages();
  const runtime = useBotRuntime(environmentId, null);
  const layout = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarLayout({ environmentId, input: {} })),
    () => null,
  );
  const folders = openBotSidebarFolders(layout);

  const [selectedId, setSelectedId] = useState<BotRolePreset["id"]>(DEFAULT_PRESET.id);
  const selectedPreset =
    BOT_ROLE_PRESETS.find((preset) => preset.id === selectedId) ?? DEFAULT_PRESET;
  const [nameOverride, setNameOverride] = useState<string | null>(null);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [dutiesOverride, setDutiesOverride] = useState<string | null>(null);
  const [avatarHue, setAvatarHue] = useState<OpenBotAvatarHue | null>(DEFAULT_PRESET.avatarHue);
  const [avatarSeed, setAvatarSeed] = useState<string>(DEFAULT_PRESET.avatarSeed);
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [runChanges, setRunChanges] = useState<OpenBotRunSettings>({});
  const [preview, setPreview] = useState<OpenBotProfileDraft | null>(null);
  const [busy, setBusy] = useState(false);

  const name = nameOverride ?? m(selectedPreset.name);
  const title = titleOverride ?? m(selectedPreset.title);
  const duties = dutiesOverride ?? m(selectedPreset.duties);

  const formId = useId();
  const nameId = useId();
  const titleId = useId();
  const dutiesId = useId();
  const providerLabelId = useId();

  const applyPreset = (preset: BotRolePreset) => {
    setSelectedId(preset.id);
    setNameOverride(null);
    setTitleOverride(null);
    setDutiesOverride(null);
    setAvatarHue(preset.avatarHue);
    setAvatarSeed(preset.avatarSeed);
    setPreview(null);
  };

  const applyGeneratedProfile = (profile: OpenBotProfileDraft) => {
    setNameOverride(profile.name);
    setTitleOverride(profile.title);
    setDutiesOverride(profile.description);
    const look = profileAppearance(profile);
    setAvatarSeed(look.avatarSeed);
    setAvatarHue(look.avatarHue);
    setSectionId(profile.sectionId);
    setPreview(null);
  };

  const draft = profileDraft({
    bot: null,
    name,
    title,
    duties,
    appearance: { avatarSeed, avatarHue },
    sectionId,
  });

  const trimmedName = name.trim();
  const trimmedTitle = title.trim();
  const canSubmit =
    canCreate &&
    !busy &&
    !preview &&
    trimmedName.length > 0 &&
    duties.length <= OPENBOT_INSTRUCTIONS_MAX_LENGTH;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    const result = await createBot({
      environmentId,
      input: {
        ...(sectionId ? { sectionId } : {}),
        name: trimmedName,
        title: trimmedTitle,
        duties,
        avatarHue,
        avatarSeed,
        ...runChanges,
        ...(runtime.selection ? { modelSelection: runtime.selection } : {}),
        runtimeMode: runtime.runtimeMode,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      reportBotFailure(gt`Could not create ${{ bot: trimmedName }}`, result);
      return;
    }
    dismiss();
    await openDm(environmentId, result.value, true);
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-col">
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-5 py-7 sm:px-8 sm:py-10">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <Badge variant="outline" size="sm">
                  <BotIcon aria-hidden className="size-3" />
                  <T>AI Engineering Team</T>
                </Badge>
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                <T>Create your first engineering bot</T>
              </h1>
              <p className="max-w-2xl text-sm text-muted-foreground">
                <T>
                  Start with Boss A to oversee your projects and spin up dedicated role teams in one
                  sentence, pick a standard role, generate a custom profile, or install a template.
                </T>
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={dismiss} disabled={busy}>
              <T>Later</T>
            </Button>
          </div>

          <section aria-label={gt`Recommended starter role`} className="flex flex-col gap-3">
            <button
              type="button"
              disabled={busy}
              aria-pressed={selectedId === DEFAULT_PRESET.id}
              onClick={() => applyPreset(DEFAULT_PRESET)}
              className={cn(
                "flex w-full cursor-pointer items-start gap-4 rounded-xl border p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                selectedId === DEFAULT_PRESET.id
                  ? "border-primary bg-primary/5 ring-1 ring-primary/30 ring-inset"
                  : "border-border bg-card hover:bg-accent/40",
              )}
            >
              <MemberAvatar
                id={DEFAULT_PRESET.avatarSeed}
                name={m(DEFAULT_PRESET.name)}
                avatarSeed={DEFAULT_PRESET.avatarSeed}
                avatarHue={DEFAULT_PRESET.avatarHue}
                className="size-12"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-semibold text-foreground">
                    {m(DEFAULT_PRESET.name)}
                  </span>
                  <Badge variant="secondary" size="sm">
                    <T>Recommended first bot</T>
                  </Badge>
                  <span className="text-xs text-muted-foreground">{m(DEFAULT_PRESET.title)}</span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{m(DEFAULT_PRESET.summary)}</p>
              </div>
              {selectedId === DEFAULT_PRESET.id ? (
                <span
                  aria-hidden
                  className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                >
                  <CheckIcon className="size-3.5" />
                </span>
              ) : null}
            </button>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {COMPANY_PRESETS.map((preset) => {
                const active = selectedId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={busy}
                    aria-pressed={active}
                    onClick={() => applyPreset(preset)}
                    className={cn(
                      "flex cursor-pointer flex-col gap-2 rounded-xl border p-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      active
                        ? "border-primary bg-primary/5 ring-1 ring-primary/30 ring-inset"
                        : "border-border/80 bg-card hover:bg-accent/40",
                    )}
                  >
                    <div className="flex items-center gap-2.5">
                      <MemberAvatar
                        id={preset.avatarSeed}
                        name={m(preset.name)}
                        avatarSeed={preset.avatarSeed}
                        avatarHue={preset.avatarHue}
                        className="size-8"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">
                          {m(preset.name)}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {m(preset.title)}
                        </div>
                      </div>
                    </div>
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {m(preset.summary)}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5"
          >
            <BotAvatarLookPicker
              name={trimmedName || m(DEFAULT_PRESET.name)}
              appearance={{ avatarSeed, avatarHue }}
              disabled={busy}
              onChange={(next) => {
                setAvatarSeed(next.avatarSeed);
                setAvatarHue(next.avatarHue);
              }}
            />

            <BotProfileGenerator
              environmentId={environmentId}
              modelSelection={runtime.selection}
              folders={folders}
              {...(draft ? { draft } : {})}
              disabled={busy}
              preview={preview}
              onPreviewChange={setPreview}
              onApply={applyGeneratedProfile}
              onBusyChange={setBusy}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={nameId}>
                  <T>Name</T>
                </Label>
                <Input
                  id={nameId}
                  value={name}
                  maxLength={OPENBOT_BOT_NAME_MAX_LENGTH}
                  disabled={busy}
                  onChange={(event) => setNameOverride(event.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={titleId}>
                  <T>Role / Title</T>
                </Label>
                <Input
                  id={titleId}
                  value={title}
                  maxLength={OPENBOT_BOT_TITLE_MAX_LENGTH}
                  disabled={busy}
                  onChange={(event) => setTitleOverride(event.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor={dutiesId}>
                <T>Duties & positioning</T>
              </Label>
              <Textarea
                id={dutiesId}
                value={duties}
                rows={4}
                maxLength={OPENBOT_INSTRUCTIONS_MAX_LENGTH}
                disabled={busy}
                onChange={(event) => setDutiesOverride(event.target.value)}
              />
            </div>

            <div className="grid gap-3 border-t border-border/70 pt-4">
              <div id={providerLabelId} className="text-sm font-medium text-foreground">
                <T>Provider & model</T>
              </div>
              <BotProviderGrid
                runtime={runtime}
                aria-labelledby={providerLabelId}
                onAddProvider={dismiss}
              />
              <BotModelControls runtime={runtime} />
            </div>

            <details className="grid gap-3 border-t border-border/70 pt-4">
              <summary className="cursor-pointer text-sm font-medium text-foreground">
                <T>More options & templates</T>
              </summary>
              <div className="mt-3 grid gap-4">
                <BotChatColorControl
                  value={runChanges.chatColor}
                  disabled={busy}
                  onChange={(chatColor) => setRunChanges((current) => ({ ...current, chatColor }))}
                />
                <BotRunSettingsFields
                  runSettings={runChanges}
                  disabled={busy}
                  onChange={(patch) => setRunChanges((current) => ({ ...current, ...patch }))}
                />
                <BotMarketplace
                  environmentId={environmentId}
                  botId={null}
                  modelSelection={runtime.selection}
                  onInstall={dismiss}
                />
              </div>
            </details>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-4">
              <p className="text-xs text-muted-foreground">
                <T>
                  Tip: Bind any code repository folder to a bot or channel later, or ask Boss A to
                  create project-specific bots for you.
                </T>
              </p>
              <Button type="submit" disabled={!canSubmit}>
                {busy ? <T>Creating…</T> : <T>Create & start chatting</T>}
                <ArrowRightIcon aria-hidden className="size-4" />
              </Button>
            </div>
          </form>
        </div>
      </div>
    </SidebarInset>
  );
}
