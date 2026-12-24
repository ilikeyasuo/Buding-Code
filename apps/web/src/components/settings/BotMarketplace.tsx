import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_MARKET_CATEGORIES,
  type OpenBotMarketplaceResult,
} from "@t3tools/contracts/openbotMarketplace";
import {
  marketplaceItems,
  marketplaceResult,
  requestMarketplace,
  type MarketplaceAction,
  type MarketplaceProps,
  type MarketplaceState,
} from "@t3tools/shared/openbotMarketplace";
import { routineScheduleSummary } from "@t3tools/shared/openbotRoutineSchedule";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  Link2Icon,
  Link2OffIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  StoreIcon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { BotSkillLibrary } from "./BotSkills";
import {
  MarketplaceAppGroupPage,
  MarketplaceAppPage,
  MarketplaceAppsBrowse,
  MarketplaceServerPage,
  useMarketplaceApps,
} from "./MarketplaceAppPage";
import {
  MARKETPLACE_CATEGORY_LABELS,
  MARKETPLACE_TAB_LABELS,
  MarketplaceBreadcrumbs,
  MarketplaceNav,
  matchesMarketplaceApp,
  type MarketplaceCategory,
  type MarketplaceTab,
  type MarketplaceView,
} from "./MarketplaceNav";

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

type SelectableBot = Pick<OpenBotBot, "id" | "name"> &
  Partial<Pick<OpenBotBot, "title" | "avatarUrl" | "avatarHue" | "avatarSeed">>;

interface AgentUpdateChangedSkill {
  readonly skillId: string;
  readonly name: string;
}

const EMPTY_INSTALLED_SKILLS_ATOM = Atom.make<null>(null).pipe(
  Atom.withLabel("openbot-marketplace-empty-skills"),
);

function AgentUpdateDialog({
  agentName,
  changed,
  othersCount,
  busy = false,
  onCancel,
  onConfirm,
}: {
  readonly agentName: string;
  readonly changed: readonly AgentUpdateChangedSkill[];
  readonly othersCount: number;
  readonly busy?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (replaceSkillIds: readonly string[]) => void | Promise<void>;
}) {
  const gt = useGT();
  const [replaceMap, setReplaceMap] = useState<Readonly<Record<string, boolean>>>({});

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <AlertTriangleIcon className="size-4 text-warning" aria-hidden />
              <T>
                Update <Var>{agentName}</Var>
              </T>
            </span>
          </DialogTitle>
          <DialogDescription>
            {changed.length > 0 ? (
              <T>
                Choose whether to keep your customized skills or replace them with the updated
                versions from the marketplace.
              </T>
            ) : (
              <T>Apply the latest marketplace version to this installed bot.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {changed.length > 0 ? (
              <ul
                aria-label={gt`Modified skills`}
                className="max-h-64 divide-y overflow-y-auto rounded-lg border"
              >
                {changed.map((skill) => {
                  const willReplace = replaceMap[skill.skillId] === true;
                  return (
                    <li
                      key={skill.skillId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground">{skill.name}</div>
                        <div className="text-2xs text-muted-foreground">
                          {willReplace ? (
                            <T>Local edits will be replaced</T>
                          ) : (
                            <T>Keep local version</T>
                          )}
                        </div>
                      </div>
                      <ToggleGroup
                        size="sm"
                        aria-label={gt`Update choice for ${{ name: skill.name }}`}
                        value={[willReplace ? "replace" : "keep"]}
                        onValueChange={(next) => {
                          const choice = next[0];
                          if (choice === "keep" || choice === "replace") {
                            setReplaceMap((prev) => ({
                              ...prev,
                              [skill.skillId]: choice === "replace",
                            }));
                          }
                        }}
                      >
                        <Toggle value="keep">
                          <T>Keep</T>
                        </Toggle>
                        <Toggle value="replace">
                          <T>Replace</T>
                        </Toggle>
                      </ToggleGroup>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {othersCount > 0 ? (
              <p className="text-xs text-muted-foreground">
                {gt`${plural(
                  { count: othersCount },
                  {
                    one: part`${{ count: othersCount }} unchanged skill will be updated automatically.`,
                    other: part`${{ count: othersCount }} unchanged skills will be updated automatically.`,
                  },
                )}`}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              void onConfirm(
                changed
                  .filter((skill) => replaceMap[skill.skillId] === true)
                  .map((skill) => skill.skillId),
              )
            }
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            {busy ? <T>Updating…</T> : <T>Apply update</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function MarketplaceDetailPane({
  environmentId,
  page,
  bots,
  busy,
  onOpenUpdateDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly page: Extract<
    MarketplaceState["page"],
    { readonly _tag: "agent" | "template" | "skill" }
  >;
  readonly bots: readonly SelectableBot[];
  readonly busy: boolean;
  readonly onOpenUpdateDialog?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const mcpStateResult = useAtomValue(
    serverEnvironment.openbotMcpAccess({ environmentId, input: {} }),
  );
  const canManageMcp = useAtomValue(
    serverEnvironment.openbotMcpAccessAction.permissionAtom(environmentId),
  );
  const runMcpAction = useAtomCommand(serverEnvironment.openbotMcpAccessAction, {
    reportFailure: false,
  });
  const [togglingBotId, setTogglingBotId] = useState<string | null>(null);
  const mcpState = AsyncResult.getOrElse(mcpStateResult, () => null);
  const matchedGrant =
    mcpState?.grants.find(
      (grant) =>
        grant.resourceIds.includes(page.id) || grant.name === page.id || grant.name === page.name,
    ) ?? null;

  const isAgent = page._tag === "agent";
  const isTemplate = page._tag === "template";
  const isSkill = page._tag === "skill";
  const shareUrl = isAgent || isSkill ? page.shareUrl : null;
  const hasUpdateAvailable =
    isAgent &&
    page.installedBotId !== null &&
    page.installedVersionId !== null &&
    page.installedVersionId !== page.versionId;

  const toggleBotToolAccess = async (botId: string, enabled: boolean) => {
    if (!canManageMcp || !matchedGrant) return;
    const nextAgentIds = enabled
      ? Array.from(new Set([...matchedGrant.agentIds, botId]))
      : matchedGrant.agentIds.filter((id) => id !== botId);
    setTogglingBotId(botId);
    await runMcpAction({
      environmentId,
      input: {
        _tag: "updateKey",
        name: matchedGrant.name,
        agentIds: nextAgentIds,
        actions: [...matchedGrant.actions],
        resourceIds: [...matchedGrant.resourceIds],
      },
    });
    setTogglingBotId(null);
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/80 bg-muted/15 p-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-foreground">{page.name}</span>
            {isAgent && page.installedBotId ? (
              <Badge variant={hasUpdateAvailable ? "warning" : "success"} size="sm">
                {hasUpdateAvailable ? <T>Update available</T> : <T>Installed</T>}
              </Badge>
            ) : null}
            {isTemplate ? (
              <Badge variant="outline" size="sm">
                <T>Template</T>
              </Badge>
            ) : null}
            {isSkill ? (
              <Badge variant="secondary" size="sm">
                v{page.version}
              </Badge>
            ) : null}
          </div>
          <p className="text-muted-foreground wrap-anywhere">
            <T>
              By <Var>{page.creatorName}</Var>
            </T>
          </p>
          {page.description ? (
            <p className="text-foreground/90 whitespace-pre-wrap wrap-anywhere">
              {page.description}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {shareUrl ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => copyToClipboard(shareUrl)}
            >
              {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              {isCopied ? <T>Copied link</T> : <T>Copy link</T>}
            </Button>
          ) : null}
          {shareUrl ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
                if (externalLinks) {
                  void externalLinks.open(shareUrl);
                } else if (window.desktopBridge?.openExternal) {
                  void window.desktopBridge.openExternal(shareUrl);
                } else {
                  window.open(shareUrl, "_blank", "noopener,noreferrer");
                }
              }}
            >
              <ExternalLinkIcon className="size-3" aria-hidden />
              <T>Open</T>
            </Button>
          ) : null}
          {isAgent && page.installedBotId && onOpenUpdateDialog ? (
            <Button
              type="button"
              size="xs"
              variant={hasUpdateAvailable ? "default" : "outline"}
              disabled={busy}
              onClick={onOpenUpdateDialog}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              {hasUpdateAvailable ? <T>Review &amp; update</T> : <T>Check / reinstall update</T>}
            </Button>
          ) : null}
        </div>
      </div>

      {(isAgent || isTemplate) && page.skills.length > 0 ? (
        <div className="space-y-1.5 border-t border-border/60 pt-2">
          <div className="font-medium text-foreground">
            <T>
              Included skills (<Var>{page.skills.length}</Var>)
            </T>
          </div>
          <div className="space-y-1">
            {page.skills.map((skill) => (
              <details
                key={skill.name}
                className="rounded-md border border-border/60 bg-background px-2.5 py-1.5"
              >
                <summary className="cursor-pointer font-medium text-foreground">
                  {skill.name}
                </summary>
                {skill.markdown ? (
                  <pre className="mt-1.5 max-h-40 overflow-auto rounded bg-muted/30 p-2 font-mono text-2xs whitespace-pre-wrap break-words">
                    {skill.markdown}
                  </pre>
                ) : null}
              </details>
            ))}
          </div>
        </div>
      ) : null}

      {(isAgent || isTemplate) && page.routines.length > 0 ? (
        <div className="space-y-1.5 border-t border-border/60 pt-2">
          <div className="font-medium text-foreground">
            <T>
              Routines (<Var>{page.routines.length}</Var>)
            </T>
          </div>
          <ul className="space-y-1">
            {page.routines.map((routine) => (
              <li
                key={routine.name}
                className="space-y-1 rounded-md border border-border/60 bg-background px-2.5 py-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{routine.name}</span>
                  <span className="text-2xs text-muted-foreground">
                    {routineScheduleSummary(routine.schedule)}
                  </span>
                </div>
                {routine.instruction ? (
                  <p className="text-muted-foreground whitespace-pre-wrap wrap-anywhere">
                    {routine.instruction}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {isSkill && page.instructions ? (
        <div className="space-y-1.5 border-t border-border/60 pt-2">
          <div className="font-medium text-foreground">
            <T>Skill instructions</T>
          </div>
          <pre className="max-h-48 overflow-auto rounded-md border border-border/60 bg-background p-2.5 font-mono text-2xs whitespace-pre-wrap break-words">
            {page.instructions}
          </pre>
        </div>
      ) : null}

      {bots.length > 0 && matchedGrant ? (
        <div className="space-y-1.5 border-t border-border/60 pt-2">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <T>Per-agent tool access</T>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {bots.map((bot) => {
              const allowed = matchedGrant.agentIds.includes(bot.id);
              return (
                <div
                  key={bot.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5"
                >
                  <span className="truncate font-medium text-foreground">{bot.name}</span>
                  <Switch
                    checked={allowed}
                    disabled={!canManageMcp || togglingBotId === bot.id}
                    aria-label={gt`Toggle tool access for ${{ bot: bot.name }}`}
                    onCheckedChange={(checked) =>
                      void toggleBotToolAccess(bot.id, Boolean(checked))
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SkillBotPickerDialog({
  skillName,
  bots,
  installing,
  onInstall,
  onClose,
}: {
  readonly skillName: string;
  readonly bots: readonly SelectableBot[];
  readonly installing: boolean;
  readonly onInstall: (botIds: readonly string[]) => Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlyArray<string>>(() =>
    bots.length === 1 ? [bots[0]!.id] : [],
  );

  const needle = search.trim().toLowerCase();
  const shown = needle
    ? bots.filter((bot) => `${bot.name} ${bot.title ?? ""}`.toLowerCase().includes(needle))
    : bots;
  const selectedSet = new Set(selectedIds);
  const allShownSelected = shown.length > 0 && shown.every((bot) => selectedSet.has(bot.id));

  const toggleBot = (botId: string, checked: boolean) => {
    setSelectedIds((current) => {
      if (checked) return current.includes(botId) ? current : [...current, botId];
      return current.filter((id) => id !== botId);
    });
  };

  const toggleAllShown = (checked: boolean) => {
    const shownIds = new Set(shown.map((bot) => bot.id));
    setSelectedIds((current) => {
      if (checked) {
        const next = new Set(current);
        for (const id of shownIds) next.add(id);
        return [...next];
      }
      return current.filter((id) => !shownIds.has(id));
    });
  };

  const singleBotName =
    selectedIds.length === 1 ? bots.find((bot) => bot.id === selectedIds[0])?.name : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !installing) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>
              Install <Var>{skillName}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose which bots should receive this skill.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {bots.length > 4 ? (
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={search}
                  disabled={installing}
                  aria-label={gt`Search bots`}
                  placeholder={gt`Search bots…`}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
            ) : null}

            {shown.length > 1 ? (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                <span className="flex items-center gap-2 font-medium">
                  <Checkbox
                    checked={allShownSelected}
                    disabled={installing}
                    onCheckedChange={(checked) => toggleAllShown(checked === true)}
                  />
                  <span>
                    {needle ? (
                      <T>
                        Select all matches (<Var>{shown.length}</Var>)
                      </T>
                    ) : (
                      <T>
                        Select all bots (<Var>{bots.length}</Var>)
                      </T>
                    )}
                  </span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {selectedIds.length}/{bots.length}
                </span>
              </label>
            ) : null}

            {shown.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                <T>No bots match your search.</T>
              </p>
            ) : (
              <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                {shown.map((bot) => {
                  const checked = selectedSet.has(bot.id);
                  return (
                    <li key={bot.id}>
                      <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-accent/40">
                        <Checkbox
                          checked={checked}
                          disabled={installing}
                          onCheckedChange={(next) => toggleBot(bot.id, next === true)}
                        />
                        <BotIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                        {bot.title?.trim() ? (
                          <Badge variant="outline" size="sm">
                            {bot.title.trim()}
                          </Badge>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={installing} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            disabled={installing || selectedIds.length === 0}
            onClick={() => void onInstall(selectedIds)}
          >
            {installing ? (
              <T>Installing…</T>
            ) : singleBotName ? (
              <T>
                Install on <Var>{singleBotName}</Var>
              </T>
            ) : selectedIds.length > 1 ? (
              gt`Install on ${plural(
                { count: selectedIds.length },
                {
                  one: part`${{ count: selectedIds.length }} bot`,
                  other: part`${{ count: selectedIds.length }} bots`,
                },
              )}`
            ) : (
              <T>Install</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function initialMarketplaceTab(props: MarketplaceProps): MarketplaceTab {
  if (props.incoming) {
    if (props.incoming.preview._tag === "listingLink" && props.incoming.preview.kind === "skill") {
      return "skills";
    }
    return "agents";
  }
  if (props.botId) return "skills";
  if (props.modelSelection) return "agents";
  return "apps";
}

function MarketplaceLocalSkillPanel({
  environmentId,
  fixedBotId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly fixedBotId: string | null;
  readonly bots: readonly SelectableBot[];
}) {
  const gt = useGT();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canChange = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );
  const [pickedBotId, setPickedBotId] = useState<string | null>(
    () => fixedBotId ?? bots[0]?.id ?? null,
  );
  const activeBotId =
    fixedBotId ??
    (pickedBotId && bots.some((bot) => bot.id === pickedBotId)
      ? pickedBotId
      : (bots[0]?.id ?? null));

  if (!canRead || !canChange) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
        <T>Local skill management is not permitted on this environment.</T>
      </div>
    );
  }

  if (!activeBotId) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
        <T>Create a bot first to manage its local skills.</T>
      </div>
    );
  }

  const activeBotName = bots.find((bot) => bot.id === activeBotId)?.name ?? activeBotId;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Local skill library</T>
          </h3>
          <p className="text-xs text-muted-foreground">
            <T>Create, edit, enable, or import GitHub skills directly on your bots.</T>
          </p>
        </div>
        {!fixedBotId && bots.length > 1 ? (
          <Select
            value={activeBotId}
            onValueChange={(value) => {
              if (value) setPickedBotId(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Choose bot for local skills`}>
              <SelectValue>
                {(value: string) => bots.find((bot) => bot.id === value)?.name ?? activeBotName}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
      </div>
      <div className="rounded-xl border bg-card p-3">
        <BotSkillLibrary key={activeBotId} environmentId={environmentId} botId={activeBotId} />
      </div>
    </div>
  );
}

function MarketplaceExpandedBody({
  props,
  state,
  setState,
  busy,
  errorText,
  availableBots,
  run,
  onOpenSkillPicker,
  onOpenUpdateDialog,
}: {
  readonly props: MarketplaceProps & {
    readonly environmentId: EnvironmentId;
    readonly onInstall?: () => void;
    readonly defaultOpen?: boolean;
  };
  readonly state: MarketplaceState | null;
  readonly setState: (next: MarketplaceState | null) => void;
  readonly busy: boolean;
  readonly errorText: string | null;
  readonly availableBots: readonly SelectableBot[];
  readonly run: (input: MarketplaceAction) => Promise<void>;
  readonly onOpenSkillPicker: () => void;
  readonly onOpenUpdateDialog: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const canReadSkills = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canChangeSkills = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );

  const [tab, setTab] = useState<MarketplaceTab>(() => initialMarketplaceTab(props));
  const [stack, setStack] = useState<readonly MarketplaceView[]>(() => [{ kind: "browse" }]);
  const [appQuery, setAppQuery] = useState("");

  const topView = stack.at(-1) ?? { kind: "browse" };
  const { apps, mcpServers, gatewayByName } = useMarketplaceApps(
    environmentId,
    availableBots,
    tab === "apps",
  );

  const pushView = (view: MarketplaceView) => {
    setStack((current) => [...current, view]);
  };
  const popView = () => {
    setStack((current) => (current.length > 1 ? current.slice(0, -1) : current));
  };
  const backToIndex = (index: number) => {
    setStack((current) => current.slice(0, Math.max(1, index + 1)));
  };
  const selectTab = (nextTab: MarketplaceTab) => {
    setTab(nextTab);
    setStack([{ kind: "browse" }]);
    if (nextTab === "agents" || nextTab === "skills") {
      if (!state) {
        void run({ _tag: "account" });
      } else if (nextTab === "agents" && state.page._tag === "skills") {
        void run({ _tag: "agents" });
      } else if (nextTab === "skills" && state.page._tag === "agents") {
        void run({ _tag: "skills" });
      }
    }
  };
  const openAppView = (id: string, setup = false) => {
    setTab("apps");
    setStack([{ kind: "browse" }, { kind: "app", id, setup }]);
  };
  const pushAppView = (id: string, setup = false) => {
    pushView({ kind: "app", id, setup });
  };
  const openAppGroup = (category: MarketplaceCategory) => {
    pushView({ kind: "appGroup", category });
  };
  const openServerForm = (id: string | null) => {
    pushView({ kind: "server", id });
  };
  const openLocalSkills = () => {
    setTab("skills");
    pushView({ kind: "localSkill", botId: props.botId });
  };

  const titleOfView = (view: MarketplaceView): string => {
    switch (view.kind) {
      case "browse":
        return m(MARKETPLACE_TAB_LABELS[tab]);
      case "app":
        return apps.find((entry) => entry.id === view.id)?.name ?? m(MARKETPLACE_TAB_LABELS.apps);
      case "appGroup":
        return m(MARKETPLACE_CATEGORY_LABELS[view.category]);
      case "server":
        return view.id === null ? gt`Add custom server` : gt`Edit ${{ server: view.id }}`;
      case "localSkill":
        return gt`Local skill library`;
    }
  };

  const idOfView = (view: MarketplaceView): string => {
    switch (view.kind) {
      case "browse":
        return `browse:${tab}`;
      case "app":
        return `app:${view.id}`;
      case "appGroup":
        return `appGroup:${view.category}`;
      case "server":
        return `server:${view.id ?? "new"}`;
      case "localSkill":
        return `localSkill:${view.botId ?? "all"}`;
    }
  };

  const crumbs = stack.map((view) => ({
    id: idOfView(view),
    label: titleOfView(view),
  }));

  const isListingPage = state?.page._tag === "skills" || state?.page._tag === "agents";
  const isShowingSignIn = Boolean(
    state?.page._tag === "account" && !state.page.email && state.showSignIn,
  );
  const activeSkillPage = state?.page._tag === "skill" ? state.page : null;
  const activeAgentPage = state?.page._tag === "agent" ? state.page : null;
  const activeDetailPage =
    state &&
    (state.page._tag === "agent" || state.page._tag === "template" || state.page._tag === "skill")
      ? state.page
      : null;
  const showMultiBotSkillInstall = Boolean(
    !props.botId && activeSkillPage && (!props.incoming || availableBots.length > 1),
  );
  const allItems = state ? marketplaceItems(state, props, m) : [];
  const { controls, cards } = splitMarketplaceItems(allItems, isListingPage);

  const filteredAppsCount = apps.filter((app) => matchesMarketplaceApp(app, appQuery)).length;
  const tabCounts: Readonly<Record<MarketplaceTab, string | null>> = {
    apps: String(filteredAppsCount),
    agents: state?.page._tag === "agents" ? String(state.page.items.length) : null,
    skills: state?.page._tag === "skills" ? String(state.page.items.length) : null,
  };

  const activeApp =
    topView.kind === "app" ? apps.find((entry) => entry.id === topView.id) : undefined;
  const rawGatewaySignIn =
    activeApp?.kind === "custom" ? gatewayByName.get(activeApp.serverName)?.signIn : undefined;
  const activeGatewaySignIn =
    rawGatewaySignIn === "signed-in" || rawGatewaySignIn === "signed-out"
      ? rawGatewaySignIn
      : undefined;

  const canShowLocalSkills =
    canReadSkills && canChangeSkills && (props.botId !== null || availableBots.length > 0);

  return (
    <div className="flex max-h-[38rem] min-w-0 flex-col gap-3 overflow-auto rounded-lg border border-border bg-background p-3 sm:flex-row">
      <MarketplaceNav
        tab={tab}
        topView={topView}
        apps={apps}
        searching={appQuery.trim().length > 0}
        tabCounts={tabCounts}
        onSelectTab={selectTab}
        onOpenApp={(id) => openAppView(id)}
      />

      <div className="min-w-0 flex-1 space-y-3">
        <MarketplaceBreadcrumbs crumbs={crumbs} onBack={popView} onSelectIndex={backToIndex} />

        {topView.kind === "app" ? (
          <MarketplaceAppPage
            environmentId={environmentId}
            app={activeApp}
            bots={availableBots}
            modelSelection={props.modelSelection}
            setup={topView.setup === true}
            gatewaySignInState={activeGatewaySignIn}
            onEditServer={(serverName) => openServerForm(serverName)}
            onBack={popView}
          />
        ) : topView.kind === "appGroup" ? (
          <MarketplaceAppGroupPage
            category={topView.category}
            apps={apps}
            query={appQuery}
            onQueryChange={setAppQuery}
            onOpenApp={(id, setup) => pushAppView(id, setup === true)}
          />
        ) : topView.kind === "server" ? (
          <MarketplaceServerPage
            environmentId={environmentId}
            serverName={topView.id}
            existingServers={mcpServers}
            onSaved={(savedName, isNew) => {
              if (isNew) {
                setStack((current) => [
                  ...current.slice(0, -1),
                  { kind: "app", id: `custom:${savedName}` },
                ]);
              } else {
                popView();
              }
            }}
            onCancel={popView}
          />
        ) : topView.kind === "localSkill" ? (
          <MarketplaceLocalSkillPanel
            environmentId={environmentId}
            fixedBotId={topView.botId}
            bots={availableBots}
          />
        ) : tab === "apps" ? (
          <MarketplaceAppsBrowse
            environmentId={environmentId}
            apps={apps}
            query={appQuery}
            onQueryChange={setAppQuery}
            onOpenApp={(id, setup) => pushAppView(id, setup === true)}
            onOpenGroup={openAppGroup}
            onAddServer={() => openServerForm(null)}
          />
        ) : (
          <div key={state?.page._tag ?? tab} className="grid min-w-0 gap-3">
            {tab === "skills" && canShowLocalSkills && !activeDetailPage ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <BookOpenIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-foreground">
                      <T>Your local skills</T>
                    </div>
                    <p className="text-2xs text-muted-foreground">
                      <T>Manage installed skills, edit instructions, or import from GitHub.</T>
                    </p>
                  </div>
                </div>
                <Button type="button" size="xs" variant="outline" onClick={openLocalSkills}>
                  <T>Manage local skills</T>
                  <ChevronRightIcon className="size-3" aria-hidden />
                </Button>
              </div>
            ) : null}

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
            {!state ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  disabled={busy}
                  onClick={() => void run({ _tag: tab === "skills" ? "skills" : "agents" })}
                >
                  {tab === "skills" ? <T>Browse public skills</T> : <T>Browse public bots</T>}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run({ _tag: "account" })}
                >
                  <T>Account &amp; share links</T>
                </Button>
              </div>
            ) : null}
            {controls.length > 0 ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {controls
                  .filter((item) => !(activeDetailPage && item.kind === "text"))
                  .map((item) => {
                    if (item.kind == "field")
                      return (
                        <Input
                          key={item.type}
                          className="min-w-48 flex-1"
                          aria-label={item.label}
                          placeholder={item.label}
                          value={state?.value ?? ""}
                          maxLength={item.maxLength}
                          disabled={busy}
                          type={
                            item.type == "code"
                              ? "password"
                              : item.type == "email"
                                ? "email"
                                : "text"
                          }
                          autoComplete={item.type == "code" ? "one-time-code" : "off"}
                          onChange={(event) => {
                            if (state) setState({ ...state, value: event.target.value });
                          }}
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

            {activeDetailPage ? (
              <MarketplaceDetailPane
                environmentId={environmentId}
                page={activeDetailPage}
                bots={availableBots}
                busy={busy}
                onOpenUpdateDialog={
                  activeAgentPage?.installedBotId ? onOpenUpdateDialog : undefined
                }
              />
            ) : null}

            {showMultiBotSkillInstall && activeSkillPage ? (
              <div className="flex flex-wrap items-center gap-2">
                {availableBots.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Create a bot first to install this skill.</T>
                  </p>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant={props.incoming ? "outline" : "default"}
                    disabled={busy}
                    onClick={onOpenSkillPicker}
                  >
                    <BotIcon className="size-3.5" aria-hidden />
                    {props.incoming ? <T>Choose bots…</T> : <T>Install on bots…</T>}
                  </Button>
                )}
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
        )}
      </div>
    </div>
  );
}

export function BotMarketplace(
  props: MarketplaceProps & {
    environmentId: EnvironmentId;
    onInstall?: () => void;
    defaultOpen?: boolean;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(() =>
    Boolean(props.incoming?.autoOpen || props.defaultOpen),
  );
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const request = useAtomCommand(serverEnvironment.openBotMarketplace);
  const activeInstalledBotId = state?.page._tag === "agent" ? state.page.installedBotId : null;
  const installedSkillsResult = useAtomValue(
    activeInstalledBotId
      ? serverEnvironment.openbotSkillsLive({
          environmentId,
          input: { botId: activeInstalledBotId },
        })
      : EMPTY_INSTALLED_SKILLS_ATOM,
  );
  const installedSkills =
    installedSkillsResult && AsyncResult.isSuccess(installedSkillsResult)
      ? installedSkillsResult.value.skills
      : [];
  const liveBots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const availableBots: readonly SelectableBot[] =
    props.bots && props.bots.length > 0
      ? props.bots
      : props.incoming && props.incoming.bots.length > 0
        ? props.incoming.bots
        : liveBots;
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
  const installSkillOnBots = async (botIds: readonly string[]) => {
    if (!state || state.page._tag !== "skill" || botIds.length === 0) return;
    const skill = state.page;
    setErrorText(null);
    setBusy(true);
    const errors: string[] = [];
    let installedCount = 0;
    for (const targetBotId of botIds) {
      const result = await request({
        environmentId,
        input: {
          _tag: "installSkill",
          botId: targetBotId,
          skillId: skill.id,
          versionId: skill.versionId,
        },
      });
      if (result._tag === "Success") {
        installedCount += 1;
      } else {
        const botName = availableBots.find((bot) => bot.id === targetBotId)?.name ?? targetBotId;
        const detail = formatEnvironmentQueryError(result.cause, m);
        errors.push(`${botName}: ${detail}`);
      }
    }
    setBusy(false);
    setSkillPickerOpen(false);
    if (errors.length > 0) {
      setErrorText(errors.join(" · "));
    }
    if (installedCount > 0) {
      toastManager.add({
        type: "success",
        title: gt`Installed ${{ name: skill.name }} on ${plural(
          { count: installedCount },
          {
            one: part`${{ count: installedCount }} bot`,
            other: part`${{ count: installedCount }} bots`,
          },
        )}`,
      });
    }
  };
  const opened = useRef(false);
  const previewLink = useEffectEvent(() => {
    setExpanded(true);
    if (initialMarketplaceTab(props) !== "apps") {
      void run({ _tag: "account" });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resume the inbound link or auto-open the marketplace when this host first grants access.
  useEffect(() => {
    if (opened.current || !allowed || (!props.incoming?.autoOpen && !props.defaultOpen)) return;
    opened.current = true;
    previewLink();
  }, [allowed, props.incoming?.autoOpen, props.defaultOpen]);
  if (!allowed) return null;

  const activeSkillPage = state?.page._tag === "skill" ? state.page : null;
  const activeAgentPage = state?.page._tag === "agent" ? state.page : null;

  const applyAgentUpdate = async (replaceSkillIds: readonly string[]) => {
    if (!activeAgentPage || !activeAgentPage.installedBotId) return;
    const botId = activeAgentPage.installedBotId;
    setBusy(true);
    setErrorText(null);

    const result = await request({
      environmentId,
      input: {
        _tag: "installAgent",
        listingId: activeAgentPage.id,
        versionId: activeAgentPage.versionId,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        botId,
        ...(replaceSkillIds.length > 0 ? { replaceSkillIds: [...replaceSkillIds] } : {}),
        ...(props.modelSelection ? { modelSelection: props.modelSelection } : {}),
      },
    });
    setBusy(false);
    setUpdateDialogOpen(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }

    if (result.value._tag === "installed" && result.value.updated === false) {
      toastManager.add({
        type: "info",
        title: gt`Already up to date`,
        description: activeAgentPage.name,
      });
      return;
    }

    setState((current) =>
      current && current.page._tag === "agent" && current.page.id === activeAgentPage.id
        ? {
            ...current,
            page: {
              ...current.page,
              installedBotId: botId,
              installedVersionId: activeAgentPage.versionId,
            },
          }
        : current,
    );
    toastManager.add({
      type: "success",
      title: gt`Updated ${{ name: activeAgentPage.name }}`,
    });
  };

  const handleToggleOpen = () => {
    if (expanded) {
      setExpanded(false);
      setState(null);
      return;
    }
    setExpanded(true);
    if (initialMarketplaceTab(props) !== "apps") {
      void run({ _tag: "account" });
    }
  };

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
                Browse apps, public skills, and local skills, or paste a marketplace link to
                install.
              </T>
            ) : (
              <T>
                Connect apps and MCP servers, browse public bots and skills, or manage local skills.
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
          onClick={handleToggleOpen}
        >
          {expanded ? (
            <T>Collapse</T>
          ) : props.incoming ? (
            <T>Preview</T>
          ) : (
            <T>OpenBot marketplace</T>
          )}
        </Button>
      </div>
      {expanded ? (
        <MarketplaceExpandedBody
          props={props}
          state={state}
          setState={setState}
          busy={busy}
          errorText={errorText}
          availableBots={availableBots}
          run={run}
          onOpenSkillPicker={() => setSkillPickerOpen(true)}
          onOpenUpdateDialog={() => setUpdateDialogOpen(true)}
        />
      ) : null}
      {skillPickerOpen && activeSkillPage ? (
        <SkillBotPickerDialog
          skillName={activeSkillPage.name}
          bots={availableBots}
          installing={busy}
          onInstall={installSkillOnBots}
          onClose={() => setSkillPickerOpen(false)}
        />
      ) : null}
      {updateDialogOpen && activeAgentPage && activeAgentPage.installedBotId
        ? (() => {
            const changed: AgentUpdateChangedSkill[] = [];
            for (const skill of activeAgentPage.skills) {
              const localMatch = installedSkills.find(
                (entry) =>
                  (skill.skillId !== undefined && entry.id === skill.skillId) ||
                  entry.name === skill.name ||
                  entry.id === skill.name,
              );
              if (localMatch?.installed?.state === "modified") {
                changed.push({
                  skillId: skill.skillId ?? localMatch.id,
                  name: skill.name,
                });
              }
            }
            return (
              <AgentUpdateDialog
                agentName={activeAgentPage.name}
                changed={changed}
                othersCount={activeAgentPage.skills.length - changed.length}
                busy={busy}
                onCancel={() => setUpdateDialogOpen(false)}
                onConfirm={(replaceSkillIds) => void applyAgentUpdate(replaceSkillIds)}
              />
            );
          })()
        : null}
    </section>
  );
}

type MarketCategory = (typeof OPENBOT_MARKET_CATEGORIES)[number];
type PreparedAgentResult = Extract<OpenBotMarketplaceResult, { readonly _tag: "preparedAgent" }>;
type PreparedTemplateResult = Extract<
  OpenBotMarketplaceResult,
  { readonly _tag: "preparedTemplate" }
>;
type SubmittedResult = Extract<OpenBotMarketplaceResult, { readonly _tag: "submitted" }>;
type MyAgentListing = Extract<
  OpenBotMarketplaceResult,
  { readonly _tag: "mine" }
>["agents"][number];

const MARKET_CATEGORY_LABELS: Readonly<Record<MarketCategory, string>> = {
  productivity: msg("Productivity"),
  documents: msg("Documents"),
  design: msg("Design"),
  research: msg("Research"),
  "data-analytics": msg("Data analytics"),
  automation: msg("Automation"),
  coding: msg("Coding"),
  other: msg("Other"),
};

const SUBMISSION_STATUS_LABELS = {
  pending: msg("Pending review"),
  approved: msg("Approved"),
  rejected: msg("Rejected"),
} as const;

export interface PublishAgentDialogProps {
  readonly environmentId: EnvironmentId;
  readonly bot: Pick<
    OpenBotBot,
    "id" | "name" | "title" | "avatarUrl" | "avatarHue" | "avatarSeed"
  >;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function PublishAgentDialog(props: PublishAgentDialogProps) {
  if (!props.open) return null;
  return (
    <PublishAgentDialogBody
      key={`${props.environmentId}:${props.bot.id}`}
      environmentId={props.environmentId}
      bot={props.bot}
      onClose={() => props.onOpenChange(false)}
    />
  );
}

function parseTagList(raw: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const piece of raw.split(",")) {
    const trimmed = piece.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    tags.push(trimmed);
    if (tags.length >= 8) break;
  }
  return tags;
}

function PublishAgentDialogBody({
  environmentId,
  bot,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Pick<
    OpenBotBot,
    "id" | "name" | "title" | "avatarUrl" | "avatarHue" | "avatarSeed"
  >;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const summaryId = useId();
  const tagsId = useId();
  const emailId = useId();
  const codeId = useId();

  const request = useAtomCommand(serverEnvironment.openBotMarketplace);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const [mode, setMode] = useState<"marketplace" | "template">("marketplace");
  const [phase, setPhase] = useState<"loading" | "signIn" | "challenge" | "ready">("loading");
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [emailInput, setEmailInput] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [preparedAgent, setPreparedAgent] = useState<PreparedAgentResult | null>(null);
  const [preparedTemplate, setPreparedTemplate] = useState<PreparedTemplateResult | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [myListings, setMyListings] = useState<ReadonlyArray<MyAgentListing>>([]);
  const [selectedListingId, setSelectedListingId] = useState<string>("__new__");
  const [title, setTitle] = useState(bot.title || bot.name);
  const [summary, setSummary] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [category, setCategory] = useState<MarketCategory>("other");
  const [showCreatorAvatar, setShowCreatorAvatar] = useState(true);
  const [submitted, setSubmitted] = useState<SubmittedResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadPreviews = async () => {
    setErrorText(null);
    const [agentRes, templateRes, mineRes] = await Promise.all([
      request({ environmentId, input: { _tag: "prepareAgent", botId: bot.id } }),
      request({ environmentId, input: { _tag: "prepareTemplate", botId: bot.id } }),
      request({ environmentId, input: { _tag: "mine" } }),
    ]);

    if (agentRes._tag === "Success" && agentRes.value._tag === "preparedAgent") {
      const prepared = agentRes.value;
      setPreparedAgent(prepared);
      setTitle((current) => current.trim() || prepared.title || prepared.name);
      setSummary((current) => current.trim() || prepared.description);
    } else if (agentRes._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(agentRes.cause, m));
    }

    if (templateRes._tag === "Success" && templateRes.value._tag === "preparedTemplate") {
      const template = templateRes.value;
      setPreparedTemplate(template);
      setShareUrl(template.shareUrl);
      if (agentRes._tag !== "Success") {
        setTitle((current) => current.trim() || template.title || template.name);
        setSummary((current) => current.trim() || template.description);
      }
    }

    if (mineRes._tag === "Success" && mineRes.value._tag === "mine") {
      setMyListings(mineRes.value.agents);
      const matching = mineRes.value.agents.find(
        (entry) => entry.name.toLowerCase() === bot.name.toLowerCase(),
      );
      if (matching) setSelectedListingId(matching.listingId);
    }

    setPhase("ready");
  };

  const initialize = useEffectEvent(() => {
    void request({ environmentId, input: { _tag: "account" } }).then((result) => {
      if (result._tag === "Failure") {
        setErrorText(formatEnvironmentQueryError(result.cause, m));
        setPhase("signIn");
        return;
      }
      if (result.value._tag === "account" && result.value.email) {
        setAccountEmail(result.value.email);
        void loadPreviews();
        return;
      }
      setPhase("signIn");
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check OpenBot marketplace sign-in status and load the bot publication preview when the dialog opens.
  useEffect(() => {
    initialize();
  }, []);

  const handleStartSignIn = async () => {
    const email = emailInput.trim();
    if (!email || busy) return;
    setErrorText(null);
    setBusy(true);
    const result = await request({ environmentId, input: { _tag: "start", email } });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag === "challenge") {
      setChallengeId(result.value.challengeId);
      setAccountEmail(result.value.email);
      setPhase("challenge");
    }
  };

  const handleVerifySignIn = async () => {
    const code = codeInput.trim();
    if (!code || !challengeId || busy) return;
    setErrorText(null);
    setBusy(true);
    const result = await request({
      environmentId,
      input: { _tag: "verify", challengeId, code },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag === "account" && result.value.email) {
      setAccountEmail(result.value.email);
      setPhase("loading");
      await loadPreviews();
    }
  };

  const handleSubmitMarketplace = async () => {
    if (!preparedAgent || busy) return;
    setErrorText(null);
    setBusy(true);
    const result = await request({
      environmentId,
      input: {
        _tag: "submitAgent",
        botId: bot.id,
        expectedPreview: preparedAgent.preview,
        category,
        showCreatorAvatar,
        ...(selectedListingId !== "__new__" ? { listingId: selectedListingId } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag === "submitted") {
      setSubmitted(result.value);
      toastManager.add({
        type: "success",
        title:
          selectedListingId !== "__new__"
            ? gt`Updated "${{ name: bot.name }}" on Marketplace`
            : gt`Submitted "${{ name: bot.name }}" to Marketplace`,
      });
    }
  };

  const handlePublishTemplate = async () => {
    if (!preparedTemplate || busy) return;
    setErrorText(null);
    setBusy(true);
    const result = await request({
      environmentId,
      input: {
        _tag: "publishTemplate",
        botId: bot.id,
        expectedPreview: preparedTemplate.preview,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag === "published") {
      setShareUrl(result.value.shareUrl);
      toastManager.add({
        type: "success",
        title: shareUrl ? gt`Share link updated` : gt`Share link created`,
      });
    }
  };

  const handleUnpublishTemplate = async () => {
    if (!shareUrl || busy) return;
    const confirmed = await requestConfirmDialog(
      gt`Disable the share link for ${{ bot: bot.name }}?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setErrorText(null);
    setBusy(true);
    const result = await request({
      environmentId,
      input: { _tag: "unpublishTemplate", botId: bot.id },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag === "unpublished") {
      setShareUrl(null);
      toastManager.add({
        type: "info",
        title: gt`Share link disabled`,
      });
    }
  };

  const activePreview =
    mode === "marketplace"
      ? (preparedAgent ?? preparedTemplate)
      : (preparedTemplate ?? preparedAgent);
  const parsedTags = parseTagList(tagsText);
  const listingLabelOf = (value: string) => {
    if (value === "__new__") return gt`Publish as new listing`;
    const found = myListings.find((entry) => entry.listingId === value);
    return found ? `${found.name} · v${found.version}` : value;
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <StoreIcon className="size-4" aria-hidden />
              <T>
                Publish <Var>{bot.name}</Var>
              </T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Review what will be shared and publish this bot to the OpenBot Marketplace or via a
              shareable link.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {errorText ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {errorText}
              </p>
            ) : null}

            {phase === "loading" ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                <T>Preparing bot preview…</T>
              </p>
            ) : phase === "signIn" ? (
              <form
                className="grid gap-3 rounded-xl border bg-card p-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleStartSignIn();
                }}
              >
                <p className="text-xs text-muted-foreground">
                  <T>Sign in with your OpenBot account email to publish bots to the Marketplace.</T>
                </p>
                <div className="grid gap-1.5">
                  <Label htmlFor={emailId}>
                    <T>OpenBot account email</T>
                  </Label>
                  <Input
                    id={emailId}
                    type="email"
                    autoFocus
                    value={emailInput}
                    disabled={busy}
                    placeholder="you@example.com"
                    onChange={(event) => setEmailInput(event.target.value)}
                  />
                </div>
                <div className="flex justify-end">
                  <Button type="submit" size="sm" disabled={busy || emailInput.trim().length === 0}>
                    <T>Send verification code</T>
                  </Button>
                </div>
              </form>
            ) : phase === "challenge" ? (
              <form
                className="grid gap-3 rounded-xl border bg-card p-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleVerifySignIn();
                }}
              >
                <p className="text-xs text-muted-foreground">
                  <T>
                    Enter the verification code sent to <Var>{accountEmail ?? ""}</Var>.
                  </T>
                </p>
                <div className="grid gap-1.5">
                  <Label htmlFor={codeId}>
                    <T>Verification code</T>
                  </Label>
                  <Input
                    id={codeId}
                    type="password"
                    autoComplete="one-time-code"
                    autoFocus
                    value={codeInput}
                    disabled={busy}
                    onChange={(event) => setCodeInput(event.target.value)}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setPhase("signIn")}
                  >
                    <T>Back</T>
                  </Button>
                  <Button type="submit" size="sm" disabled={busy || codeInput.trim().length === 0}>
                    <T>Sign in</T>
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    aria-label={gt`Publish destination`}
                    size="sm"
                    value={[mode]}
                    onValueChange={(next) => {
                      const val = next[0];
                      if (val === "marketplace" || val === "template") setMode(val);
                    }}
                  >
                    <Toggle value="marketplace">
                      <StoreIcon aria-hidden />
                      <T>Marketplace listing</T>
                    </Toggle>
                    <Toggle value="template">
                      <Link2Icon aria-hidden />
                      <T>Share link</T>
                    </Toggle>
                  </ToggleGroup>
                  {accountEmail ? (
                    <span className="text-xs text-muted-foreground">{accountEmail}</span>
                  ) : null}
                </div>

                {submitted ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">
                      {submitted.name} · v{submitted.version}
                    </span>
                    <Badge
                      variant={
                        submitted.status === "approved"
                          ? "success"
                          : submitted.status === "rejected"
                            ? "error"
                            : "warning"
                      }
                      size="sm"
                    >
                      {m(SUBMISSION_STATUS_LABELS[submitted.status])}
                    </Badge>
                    {submitted.rejectionNote ? (
                      <p className="w-full text-destructive">{submitted.rejectionNote}</p>
                    ) : null}
                  </div>
                ) : null}

                {mode === "marketplace" ? (
                  <div className="grid gap-3">
                    {myListings.length > 0 ? (
                      <div className="grid gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">
                          <T>Target listing</T>
                        </span>
                        <Select
                          value={selectedListingId}
                          onValueChange={(value) => {
                            if (value) setSelectedListingId(value);
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={gt`Target listing`}>
                            <SelectValue>{(value: string) => listingLabelOf(value)}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="start">
                            <SelectItem value="__new__">
                              <T>Publish as new listing</T>
                            </SelectItem>
                            {myListings.map((entry) => (
                              <SelectItem key={entry.listingId} value={entry.listingId}>
                                {entry.name} · v{entry.version} (
                                {m(SUBMISSION_STATUS_LABELS[entry.status])})
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    ) : null}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor={titleId}>
                          <T>Title</T>
                        </Label>
                        <Input
                          id={titleId}
                          size="sm"
                          maxLength={120}
                          value={title}
                          disabled={busy}
                          placeholder={gt`Short role or listing title`}
                          onChange={(event) => setTitle(event.target.value)}
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <span className="text-sm font-medium">
                          <T>Category</T>
                        </span>
                        <Select
                          value={category}
                          onValueChange={(value) => {
                            if (
                              value &&
                              OPENBOT_MARKET_CATEGORIES.includes(value as MarketCategory)
                            ) {
                              setCategory(value as MarketCategory);
                            }
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={gt`Category`}>
                            <SelectValue>
                              {(value: string) =>
                                Object.hasOwn(MARKET_CATEGORY_LABELS, value)
                                  ? m(MARKET_CATEGORY_LABELS[value as MarketCategory])
                                  : value
                              }
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="start">
                            {OPENBOT_MARKET_CATEGORIES.map((key) => (
                              <SelectItem key={key} value={key}>
                                {m(MARKET_CATEGORY_LABELS[key])}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={summaryId}>
                        <T>Summary</T>
                      </Label>
                      <Textarea
                        id={summaryId}
                        rows={3}
                        maxLength={500}
                        value={summary}
                        disabled={busy}
                        placeholder={gt`Describe what this bot does and when to use it…`}
                        onChange={(event) => setSummary(event.target.value)}
                      />
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={tagsId}>
                        <T>Tags</T>
                      </Label>
                      <Input
                        id={tagsId}
                        size="sm"
                        value={tagsText}
                        disabled={busy}
                        placeholder={gt`engineering, review, automation`}
                        onChange={(event) => setTagsText(event.target.value)}
                      />
                    </div>

                    <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                      <Checkbox
                        checked={showCreatorAvatar}
                        disabled={busy}
                        onCheckedChange={(checked) => setShowCreatorAvatar(checked === true)}
                      />
                      <span>
                        <T>Show creator avatar on listing</T>
                      </span>
                    </label>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-xl border bg-muted/20 p-3">
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Anyone with the link can import this bot's profile, skills, and routines.
                      </T>
                    </p>
                    {shareUrl ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input value={shareUrl} readOnly size="sm" className="min-w-48 flex-1" />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => copyToClipboard(shareUrl)}
                        >
                          {isCopied ? (
                            <CheckIcon className="size-3.5" aria-hidden />
                          ) : (
                            <CopyIcon className="size-3.5" aria-hidden />
                          )}
                          {isCopied ? <T>Copied</T> : <T>Copy link</T>}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void handleUnpublishTemplate()}
                        >
                          <Link2OffIcon className="size-3.5" aria-hidden />
                          <T>Disable link</T>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}

                <div className="space-y-3 rounded-xl border bg-card p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      <T>Listing preview</T>
                    </span>
                    <Badge variant="outline" size="sm">
                      {m(MARKET_CATEGORY_LABELS[category])}
                    </Badge>
                  </div>
                  <div className="flex items-start gap-3">
                    <MemberAvatar
                      id={bot.id}
                      name={bot.name}
                      environmentId={environmentId}
                      avatarUrl={bot.avatarUrl}
                      avatarSeed={bot.avatarSeed}
                      avatarHue={bot.avatarHue}
                      className="size-10 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-sm font-semibold text-foreground">{bot.name}</span>
                        {title.trim() && title.trim() !== bot.name ? (
                          <span className="text-xs text-muted-foreground">{title.trim()}</span>
                        ) : null}
                      </div>
                      <p className="line-clamp-3 text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                        {summary.trim() ||
                          activePreview?.description ||
                          gt`No summary provided yet.`}
                      </p>
                      {parsedTags.length > 0 ? (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {parsedTags.map((tag) => (
                            <Badge key={tag} variant="secondary" size="sm">
                              {tag}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {activePreview ? (
                    <div className="grid gap-2 border-t pt-2.5 text-xs">
                      <details>
                        <summary className="cursor-pointer font-medium text-foreground">
                          <T>
                            Included skills (<Var>{activePreview.skills.length}</Var>)
                          </T>
                        </summary>
                        {activePreview.skills.length === 0 ? (
                          <p className="mt-1 text-muted-foreground">
                            <T>No local skills attached.</T>
                          </p>
                        ) : (
                          <ul className="mt-1.5 space-y-1">
                            {activePreview.skills.map((skill) => (
                              <li key={skill.name} className="text-muted-foreground">
                                {skill.name}
                              </li>
                            ))}
                          </ul>
                        )}
                      </details>
                      <details>
                        <summary className="cursor-pointer font-medium text-foreground">
                          <T>
                            Included routines (<Var>{activePreview.routines.length}</Var>)
                          </T>
                        </summary>
                        {activePreview.routines.length === 0 ? (
                          <p className="mt-1 text-muted-foreground">
                            <T>No routines attached.</T>
                          </p>
                        ) : (
                          <ul className="mt-1.5 space-y-1">
                            {activePreview.routines.map((routine) => (
                              <li key={routine.name} className="text-muted-foreground">
                                <span className="font-medium text-foreground">{routine.name}</span>{" "}
                                · {routineScheduleSummary(routine.schedule, m)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </details>
                      <p className="text-muted-foreground">
                        <T>Workspace files and conversation history are not published.</T>
                      </p>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            <T>Close</T>
          </Button>
          {phase === "ready" && mode === "marketplace" ? (
            <Button
              type="button"
              disabled={busy || preparedAgent === null}
              onClick={() => void handleSubmitMarketplace()}
            >
              <UploadIcon className="size-3.5" aria-hidden />
              {busy ? (
                <T>Publishing…</T>
              ) : selectedListingId !== "__new__" ? (
                <T>Update listing</T>
              ) : (
                <T>Publish to Marketplace</T>
              )}
            </Button>
          ) : phase === "ready" && mode === "template" ? (
            <Button
              type="button"
              disabled={busy || preparedTemplate === null}
              onClick={() => void handlePublishTemplate()}
            >
              <Link2Icon className="size-3.5" aria-hidden />
              {busy ? <T>Updating…</T> : shareUrl ? <T>Update link</T> : <T>Create share link</T>}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
