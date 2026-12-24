import { useAtomValue } from "@effect/atom-react";
import {
  AGENT_SKILL_TARGETS,
  type AgentSkillTargetId,
  type AgentSkillTargetInfo,
  type InstalledAgentSkill,
  type OnlineAgentSkillItem,
  type OnlineRepoSkillSummary,
} from "@t3tools/contracts/agentSkills";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { OPENBOT_SKILL_LEARNING_MODES } from "@t3tools/contracts/settings";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  EyeIcon,
  Link2Icon,
  PackageIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openBotDialog } from "../BotDialog";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { BotMarketplace } from "./BotMarketplace";
import { BotSkillLibrary } from "./BotSkills";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type SkillsTab = "agents" | "bots";

interface SkillDraft {
  readonly skillId?: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly targets: ReadonlyArray<AgentSkillTargetId>;
}

interface OnlinePreview {
  readonly source: string;
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly files: ReadonlyArray<string>;
}

interface InspectedSourceBundle {
  readonly source: string;
  readonly repoUrl: string;
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly hasPluginExtras: boolean;
  readonly skills: ReadonlyArray<OnlineRepoSkillSummary>;
}

type OnlineStoreEntry =
  | {
      readonly kind: "bundle";
      readonly source: string;
      readonly items: ReadonlyArray<OnlineAgentSkillItem>;
      readonly maxInstalls: number;
    }
  | {
      readonly kind: "single";
      readonly item: OnlineAgentSkillItem;
    };

type InstalledListEntry =
  | {
      readonly kind: "bundle";
      readonly source: string;
      readonly sourceName: string;
      readonly skills: ReadonlyArray<InstalledAgentSkill>;
      readonly targets: ReadonlyArray<AgentSkillTargetId>;
    }
  | {
      readonly kind: "single";
      readonly skill: InstalledAgentSkill;
    };

function looksLikeSkillSource(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/u.test(trimmed)) return false;
  if (/^(?:https?:\/\/)?(?:www\.)?(?:github\.com|skills\.sh)\/[^/\s]+\/[^/\s]+/iu.test(trimmed)) {
    return true;
  }
  if (/^git@github\.com:[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+/iu.test(trimmed)) {
    return true;
  }
  return /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/u.test(trimmed);
}

function groupOnlineStoreEntries(
  items: ReadonlyArray<OnlineAgentSkillItem>,
): ReadonlyArray<OnlineStoreEntry> {
  const bySource = new Map<string, OnlineAgentSkillItem[]>();
  const order: string[] = [];
  for (const item of items) {
    const existing = bySource.get(item.source);
    if (existing) {
      existing.push(item);
    } else {
      bySource.set(item.source, [item]);
      order.push(item.source);
    }
  }
  const entries: OnlineStoreEntry[] = [];
  for (const source of order) {
    const group = bySource.get(source) ?? [];
    if (group.length >= 2) {
      entries.push({
        kind: "bundle",
        source,
        items: group,
        maxInstalls: group.reduce((max, item) => Math.max(max, item.installs), 0),
      });
    } else if (group[0]) {
      entries.push({ kind: "single", item: group[0] });
    }
  }
  return entries;
}

function groupInstalledSkills(
  skills: ReadonlyArray<InstalledAgentSkill>,
): ReadonlyArray<InstalledListEntry> {
  const bySource = new Map<string, InstalledAgentSkill[]>();
  for (const skill of skills) {
    if (!skill.source) continue;
    const list = bySource.get(skill.source);
    if (list) list.push(skill);
    else bySource.set(skill.source, [skill]);
  }
  const emittedSources = new Set<string>();
  const entries: InstalledListEntry[] = [];
  for (const skill of skills) {
    const source = skill.source;
    const group = source ? bySource.get(source) : undefined;
    if (source && group && group.length >= 2) {
      if (emittedSources.has(source)) continue;
      emittedSources.add(source);
      const targetSet = new Set<AgentSkillTargetId>();
      for (const member of group) {
        for (const t of member.targets) targetSet.add(t);
      }
      entries.push({
        kind: "bundle",
        source,
        sourceName: group[0]?.sourceName ?? source,
        skills: group,
        targets: AGENT_SKILL_TARGETS.filter((t) => targetSet.has(t)),
      });
    } else {
      entries.push({ kind: "single", skill });
    }
  }
  return entries;
}

function formatInstalls(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

export function SkillsSettingsPanel() {
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const [tab, setTab] = useState<SkillsTab>("agents");
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;

  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={tab === "agents" ? "default" : "outline"}
              aria-pressed={tab === "agents"}
              onClick={() => setTab("agents")}
            >
              <T>Agent Skills</T>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={tab === "bots" ? "default" : "outline"}
              aria-pressed={tab === "bots"}
              onClick={() => setTab("bots")}
            >
              <T>Bot Skills</T>
            </Button>
          </div>
          {tab === "agents" ? (
            <AgentSkillsMarketplace
              key={environment.environmentId}
              environmentId={environment.environmentId}
            />
          ) : (
            <EnvironmentBotSkills key={environment.environmentId} environment={environment} />
          )}
        </>
      ) : (
        <SettingsSection {...setting("skills")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to browse the skills marketplace and manage agent skills.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function AgentSkillsMarketplace({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const canManage = useAtomValue(serverEnvironment.agentSkillsAction.permissionAtom(environmentId));
  const runAction = useAtomCommand(serverEnvironment.agentSkillsAction);

  const [targets, setTargets] = useState<ReadonlyArray<AgentSkillTargetInfo>>([]);
  const [installedSkills, setInstalledSkills] = useState<ReadonlyArray<InstalledAgentSkill>>([]);
  const [selectedTargets, setSelectedTargets] = useState<ReadonlyArray<AgentSkillTargetId>>([
    "agents",
    "claude",
    "codex",
  ]);
  const [targetsInitialized, setTargetsInitialized] = useState(false);
  const [loadingLocal, setLoadingLocal] = useState(canManage);

  const [onlineQuery, setOnlineQuery] = useState("");
  const [activeTopic, setActiveTopic] = useState("skill");
  const [onlineItems, setOnlineItems] = useState<ReadonlyArray<OnlineAgentSkillItem>>([]);
  const [loadingOnline, setLoadingOnline] = useState(canManage);
  const [preview, setPreview] = useState<OnlinePreview | null>(null);
  const [inspectedBundle, setInspectedBundle] = useState<InspectedSourceBundle | null>(null);
  const [selectedBundleSkills, setSelectedBundleSkills] = useState<ReadonlyArray<string>>([]);
  const [expandedBundles, setExpandedBundles] = useState<ReadonlyArray<string>>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [installedFilter, setInstalledFilter] = useState("");
  const [draft, setDraft] = useState<SkillDraft | null>(null);

  const applyListed = (
    nextTargets: ReadonlyArray<AgentSkillTargetInfo>,
    nextSkills: ReadonlyArray<InstalledAgentSkill>,
  ) => {
    setTargets(nextTargets);
    setInstalledSkills(nextSkills);
    if (!targetsInitialized) {
      const detected = nextTargets.filter((item) => item.detected).map((item) => item.id);
      if (detected.length > 0) {
        setSelectedTargets(detected);
      }
      setTargetsInitialized(true);
    }
  };

  const loadInitial = useEffectEvent(() => {
    void runAction({ environmentId, input: { _tag: "list" } }).then((res) => {
      setLoadingLocal(false);
      if (res._tag === "Success" && res.value._tag === "listed") {
        applyListed(res.value.targets, res.value.skills);
      }
    });
    void runAction({
      environmentId,
      input: { _tag: "searchOnline", query: "", limit: 24 },
    }).then((res) => {
      setLoadingOnline(false);
      if (res._tag === "Success" && res.value._tag === "online") {
        setOnlineItems(res.value.items);
      }
    });
  });

  const searchOnline = async (query: string) => {
    setLoadingOnline(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "searchOnline", query, limit: 24 },
    });
    setLoadingOnline(false);
    if (res._tag === "Success" && res.value._tag === "online") {
      setOnlineItems(res.value.items);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Initial fetch of installed agent skills and online skills catalog when this environment mounts.
  useEffect(() => {
    if (!canManage) return;
    loadInitial();
  }, [canManage]);

  const toggleTarget = (id: AgentSkillTargetId) => {
    setSelectedTargets((current) => {
      if (current.includes(id)) {
        return current.length > 1 ? current.filter((item) => item !== id) : current;
      }
      return AGENT_SKILL_TARGETS.filter((item) => item === id || current.includes(item));
    });
  };

  const handleInstallOnline = async (source: string, skillId: string) => {
    const key = `install:${source}/${skillId}`;
    setBusyKey(key);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "installOnline",
        source,
        skillId,
        targets: [...selectedTargets],
      },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      toastManager.add({
        type: "success",
        title: gt`Installed ${{ skill: skillId }}`,
      });
    }
  };

  const handlePreviewOnline = async (source: string, skillId: string) => {
    const key = `preview:${source}/${skillId}`;
    setBusyKey(key);
    const res = await runAction({
      environmentId,
      input: { _tag: "previewOnline", source, skillId },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "preview") {
      setInspectedBundle(null);
      setPreview(res.value);
    }
  };

  const handleInspectSource = async (source: string) => {
    const trimmed = source.trim();
    if (!trimmed) return;
    setBusyKey(`inspect:${trimmed}`);
    const res = await runAction({
      environmentId,
      input: { _tag: "inspectSource", source: trimmed },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "sourceInspected") {
      setPreview(null);
      setInspectedBundle({
        source: res.value.source,
        repoUrl: res.value.repoUrl,
        name: res.value.name,
        description: res.value.description,
        ...(res.value.version ? { version: res.value.version } : {}),
        hasPluginExtras: res.value.hasPluginExtras,
        skills: res.value.skills,
      });
      setSelectedBundleSkills(res.value.skills.map((item) => item.skillId));
    }
  };

  const handleInstallSource = async (
    source: string,
    skillIds?: ReadonlyArray<string>,
    targetsOverride?: ReadonlyArray<AgentSkillTargetId>,
  ) => {
    const key = `install-source:${source}`;
    setBusyKey(key);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "installSource",
        source,
        ...(skillIds && skillIds.length > 0 ? { skillIds: [...skillIds] } : {}),
        targets: [
          ...(targetsOverride && targetsOverride.length > 0 ? targetsOverride : selectedTargets),
        ],
      },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      toastManager.add({
        type: "success",
        title: gt`Installed bundle ${{ source }}`,
      });
    }
  };

  const handleSyncSource = async (source: string) => {
    setBusyKey(`sync-source:${source}`);
    const res = await runAction({
      environmentId,
      input: { _tag: "syncSource", source, targets: [...selectedTargets] },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      toastManager.add({ type: "success", title: gt`Synced bundle across selected agents` });
    }
  };

  const handleRemoveSource = async (source: string) => {
    setBusyKey(`remove-source:${source}`);
    const res = await runAction({
      environmentId,
      input: { _tag: "removeSource", source },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      toastManager.add({ type: "success", title: gt`Bundle removed` });
    }
  };

  const handleQuerySubmit = () => {
    const trimmed = onlineQuery.trim();
    if (looksLikeSkillSource(trimmed)) {
      void handleInspectSource(trimmed);
      return;
    }
    setActiveTopic("");
    void searchOnline(onlineQuery);
  };

  const toggleBundleSkill = (skillId: string, checked: boolean) => {
    setSelectedBundleSkills((current) => {
      if (checked) {
        return current.includes(skillId) ? current : [...current, skillId];
      }
      return current.filter((item) => item !== skillId);
    });
  };

  const toggleExpandedBundle = (source: string) => {
    setExpandedBundles((current) =>
      current.includes(source) ? current.filter((item) => item !== source) : [...current, source],
    );
  };

  const handleEditInstalled = async (skillId: string) => {
    setBusyKey(`read:${skillId}`);
    const res = await runAction({ environmentId, input: { _tag: "read", skillId } });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "detail") {
      setDraft({
        skillId: res.value.skill.id,
        name: res.value.skill.name,
        description: res.value.skill.description,
        instructions: res.value.skill.instructions,
        targets: res.value.skill.targets,
      });
    }
  };

  const handleSaveDraft = async () => {
    if (!draft || !draft.name.trim()) return;
    setBusyKey("save-draft");
    const res = await runAction({
      environmentId,
      input: {
        _tag: "save",
        ...(draft.skillId ? { skillId: draft.skillId } : {}),
        name: draft.name.trim(),
        description: draft.description.trim(),
        instructions: draft.instructions,
        targets: [...(draft.targets.length > 0 ? draft.targets : selectedTargets)],
      },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      setDraft(null);
      toastManager.add({ type: "success", title: gt`Skill saved` });
    }
  };

  const handleSyncSkill = async (skillId: string) => {
    setBusyKey(`sync:${skillId}`);
    const res = await runAction({
      environmentId,
      input: { _tag: "syncTargets", skillId, targets: [...selectedTargets] },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      toastManager.add({ type: "success", title: gt`Synced skill across selected agents` });
    }
  };

  const handleRemoveSkill = async (skillId: string) => {
    setBusyKey(`remove:${skillId}`);
    const res = await runAction({
      environmentId,
      input: { _tag: "remove", skillId },
    });
    setBusyKey(null);
    if (res._tag === "Success" && res.value._tag === "listed") {
      applyListed(res.value.targets, res.value.skills);
      toastManager.add({ type: "success", title: gt`Skill removed` });
    }
  };

  const installedTargetsById = new Map(
    installedSkills.map((item) => [item.id.toLowerCase(), new Set(item.targets)]),
  );
  const targetLabels = new Map(targets.map((item) => [item.id, item.label]));
  const filteredInstalled = installedFilter.trim()
    ? installedSkills.filter((item) => {
        const needle = installedFilter.trim().toLowerCase();
        return (
          item.name.toLowerCase().includes(needle) ||
          item.id.toLowerCase().includes(needle) ||
          item.description.toLowerCase().includes(needle) ||
          (item.source?.toLowerCase().includes(needle) ?? false)
        );
      })
    : installedSkills;
  const queryIsSource = looksLikeSkillSource(onlineQuery);
  const storeEntries = groupOnlineStoreEntries(onlineItems);
  const installedEntries = groupInstalledSkills(filteredInstalled);
  const isSkillInstalledInSelected = (skillId: string) => {
    const installedTargets = installedTargetsById.get(skillId.toLowerCase());
    return (
      installedTargets !== undefined &&
      selectedTargets.every((target) => installedTargets.has(target))
    );
  };

  const topics = [
    { id: "skill", label: gt`Popular` },
    { id: "react", label: gt`React` },
    { id: "typescript", label: "TypeScript" },
    { id: "python", label: "Python" },
    { id: "frontend", label: gt`Frontend` },
    { id: "testing", label: gt`Testing` },
    { id: "design", label: gt`Design` },
    { id: "git", label: gt`Git & PR` },
    { id: "mobile", label: gt`Mobile` },
    { id: "devops", label: "DevOps" },
  ];

  if (!canManage) {
    return (
      <SettingsSection {...setting("skills")}>
        <p className="px-4 py-3 text-sm text-muted-foreground">
          <T>You do not have permission to manage agent skills on this environment.</T>
        </p>
      </SettingsSection>
    );
  }

  return (
    <>
      <SettingsSection
        {...setting("skills")}
        description={
          <T>
            Select which coding agents receive newly installed or synced skills. Skills are stored
            as standard SKILL.md folders.
          </T>
        }
      >
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap gap-1.5">
            {targets.map((target) => {
              const selected = selectedTargets.includes(target.id);
              return (
                <Button
                  key={target.id}
                  type="button"
                  size="xs"
                  variant={selected ? "default" : "outline"}
                  aria-pressed={selected}
                  onClick={() => toggleTarget(target.id)}
                >
                  {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                  <span>{target.label}</span>
                  <Badge size="sm" variant={selected ? "secondary" : "outline"}>
                    {target.skillCount}
                  </Badge>
                </Button>
              );
            })}
          </div>
          {targets.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Selected targets:{" "}
                <Var>{selectedTargets.map((id) => targetLabels.get(id) ?? id).join(", ")}</Var>
              </T>
            </p>
          ) : null}
        </div>
      </SettingsSection>

      <SettingsSection
        title={gt`Online Skills Store`}
        description={
          <T>
            Browse community skill bundles from skills.sh or paste a GitHub repository URL to
            install a full suite in one click.
          </T>
        }
        headerAction={
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loadingOnline}
            onClick={() => void searchOnline(onlineQuery.trim() || activeTopic)}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Refresh</T>
          </Button>
        }
      >
        <div className="space-y-3 p-4">
          <div className="flex gap-2">
            <Input
              aria-label={gt`Search online skills or paste a GitHub URL`}
              placeholder={gt`Search skills or paste a GitHub URL (e.g. https://github.com/mattpocock/skills)...`}
              value={onlineQuery}
              onChange={(event) => setOnlineQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleQuerySubmit();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              disabled={loadingOnline || busyKey !== null}
              onClick={handleQuerySubmit}
            >
              {queryIsSource ? (
                <>
                  <Link2Icon className="size-3.5" aria-hidden />
                  {busyKey === `inspect:${onlineQuery.trim()}` ? (
                    <T>Inspecting…</T>
                  ) : (
                    <T>Inspect repo</T>
                  )}
                </>
              ) : (
                <>
                  <SearchIcon className="size-3.5" aria-hidden />
                  <T>Search</T>
                </>
              )}
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {topics.map((topic) => (
              <Button
                key={topic.id}
                type="button"
                size="xs"
                variant={activeTopic === topic.id && !onlineQuery.trim() ? "secondary" : "outline"}
                onClick={() => {
                  setOnlineQuery("");
                  setActiveTopic(topic.id);
                  void searchOnline(topic.id);
                }}
              >
                {topic.label}
              </Button>
            ))}
          </div>

          {inspectedBundle ? (
            <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <PackageIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <span className="text-sm font-medium">{inspectedBundle.name}</span>
                    <Badge size="sm" variant="secondary">
                      {gt`${plural(
                        { count: inspectedBundle.skills.length },
                        {
                          one: part`${{ count: inspectedBundle.skills.length }} skill`,
                          other: part`${{ count: inspectedBundle.skills.length }} skills`,
                        },
                      )}`}
                    </Badge>
                    {inspectedBundle.version ? (
                      <Badge size="sm" variant="outline">
                        {inspectedBundle.version}
                      </Badge>
                    ) : null}
                  </div>
                  {inspectedBundle.description ? (
                    <p className="text-xs text-muted-foreground">{inspectedBundle.description}</p>
                  ) : null}
                  {inspectedBundle.hasPluginExtras ? (
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Skills install into each selected agent&apos;s standard SKILL.md directory.
                      </T>
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Close repository inspector`}
                  onClick={() => setInspectedBundle(null)}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  <T>
                    <Var>{selectedBundleSkills.length}</Var> of{" "}
                    <Var>{inspectedBundle.skills.length}</Var> selected
                  </T>
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busyKey !== null}
                    onClick={() =>
                      setSelectedBundleSkills(inspectedBundle.skills.map((item) => item.skillId))
                    }
                  >
                    <T>Select all</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busyKey !== null}
                    onClick={() => setSelectedBundleSkills([])}
                  >
                    <T>Clear</T>
                  </Button>
                </div>
              </div>

              <div className="max-h-60 divide-y divide-border overflow-auto rounded-md border border-border bg-background">
                {inspectedBundle.skills.map((skill) => {
                  const checked = selectedBundleSkills.includes(skill.skillId);
                  const alreadyInstalled = isSkillInstalledInSelected(skill.skillId);
                  return (
                    <label
                      key={skill.skillId}
                      className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-xs hover:bg-muted/30"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={busyKey !== null}
                        onCheckedChange={(next) => toggleBundleSkill(skill.skillId, next === true)}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-medium text-foreground">
                            {skill.name}
                          </span>
                          {alreadyInstalled ? (
                            <Badge size="sm" variant="success">
                              <T>Installed</T>
                            </Badge>
                          ) : null}
                        </div>
                        {skill.description ? (
                          <p className="line-clamp-2 text-muted-foreground">{skill.description}</p>
                        ) : null}
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  disabled={busyKey !== null || selectedBundleSkills.length === 0}
                  onClick={() =>
                    void handleInstallSource(
                      inspectedBundle.source,
                      selectedBundleSkills.length === inspectedBundle.skills.length
                        ? undefined
                        : selectedBundleSkills,
                    )
                  }
                >
                  <DownloadIcon className="size-3" aria-hidden />
                  {busyKey === `install-source:${inspectedBundle.source}` ? (
                    <T>Installing…</T>
                  ) : selectedBundleSkills.length === inspectedBundle.skills.length ? (
                    <T>Install bundle</T>
                  ) : (
                    <T>
                      Install <Var>{selectedBundleSkills.length}</Var> selected
                    </T>
                  )}
                </Button>
              </div>
            </div>
          ) : null}

          {preview ? (
            <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{preview.name}</div>
                  <p className="text-xs text-muted-foreground">
                    {preview.source} · {preview.files.join(", ")}
                  </p>
                </div>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Close preview`}
                  onClick={() => setPreview(null)}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              </div>
              {preview.description ? (
                <p className="text-xs text-muted-foreground">{preview.description}</p>
              ) : null}
              <pre className="max-h-56 overflow-auto rounded border border-border bg-background p-2.5 text-xs whitespace-pre-wrap">
                {preview.instructions}
              </pre>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  disabled={busyKey !== null}
                  onClick={() => void handleInstallOnline(preview.source, preview.skillId)}
                >
                  <DownloadIcon className="size-3" aria-hidden />
                  <T>Install to selected agents</T>
                </Button>
              </div>
            </div>
          ) : null}

          {loadingOnline ? (
            <p className="py-4 text-xs text-muted-foreground">
              <T>Loading online skills…</T>
            </p>
          ) : storeEntries.length === 0 ? (
            <p className="py-4 text-xs text-muted-foreground">
              <T>No matching skills found. Try another search keyword or paste a GitHub URL.</T>
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {storeEntries.map((entry) => {
                if (entry.kind === "bundle") {
                  const allInstalled = entry.items.every((item) =>
                    isSkillInstalledInSelected(item.skillId),
                  );
                  const installingBundle = busyKey === `install-source:${entry.source}`;
                  const inspectingBundle = busyKey === `inspect:${entry.source}`;
                  const visibleSkills = entry.items.slice(0, 4);
                  const hiddenCount = entry.items.length - visibleSkills.length;
                  return (
                    <div
                      key={`bundle:${entry.source}`}
                      className="flex flex-col justify-between gap-2.5 rounded-lg border border-border p-3"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-sm font-medium">
                            <PackageIcon
                              className="size-3.5 shrink-0 text-muted-foreground"
                              aria-hidden
                            />
                            <span className="truncate font-mono">{entry.source}</span>
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            {allInstalled ? (
                              <Badge size="sm" variant="success">
                                <T>Installed</T>
                              </Badge>
                            ) : (
                              <Badge size="sm" variant="secondary">
                                <T>Bundle</T>
                              </Badge>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {visibleSkills.map((item) => (
                            <Badge key={item.id} size="sm" variant="outline">
                              {item.name}
                            </Badge>
                          ))}
                          {hiddenCount > 0 ? (
                            <Badge size="sm" variant="outline">
                              +{hiddenCount}
                            </Badge>
                          ) : null}
                          {entry.maxInstalls > 0 ? (
                            <Badge size="sm" variant="outline">
                              <T>
                                <Var>{formatInstalls(entry.maxInstalls)}</Var> installs
                              </T>
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant={allInstalled ? "outline" : "default"}
                          disabled={busyKey !== null}
                          onClick={() => void handleInstallSource(entry.source)}
                        >
                          <DownloadIcon className="size-3" aria-hidden />
                          {installingBundle ? (
                            <T>Installing…</T>
                          ) : allInstalled ? (
                            <T>Reinstall bundle</T>
                          ) : (
                            <T>Install bundle</T>
                          )}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={busyKey !== null}
                          onClick={() => void handleInspectSource(entry.source)}
                        >
                          <EyeIcon className="size-3" aria-hidden />
                          {inspectingBundle ? <T>Loading…</T> : <T>Inspect</T>}
                        </Button>
                      </div>
                    </div>
                  );
                }

                const { item } = entry;
                const isInstalled = isSkillInstalledInSelected(item.skillId);
                const installing = busyKey === `install:${item.source}/${item.skillId}`;
                const previewing = busyKey === `preview:${item.source}/${item.skillId}`;
                const inspectingSource = busyKey === `inspect:${item.source}`;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-2 rounded-lg border border-border p-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{item.name}</span>
                        {isInstalled ? (
                          <Badge size="sm" variant="success">
                            <T>Installed</T>
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="truncate font-mono">{item.source}</span>
                        {item.installs > 0 ? (
                          <Badge size="sm" variant="outline">
                            <T>
                              <Var>{formatInstalls(item.installs)}</Var> installs
                            </T>
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant={isInstalled ? "outline" : "default"}
                        disabled={busyKey !== null}
                        onClick={() => void handleInstallOnline(item.source, item.skillId)}
                      >
                        <DownloadIcon className="size-3" aria-hidden />
                        {installing ? (
                          <T>Installing…</T>
                        ) : isInstalled ? (
                          <T>Reinstall</T>
                        ) : (
                          <T>Install</T>
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busyKey !== null}
                        onClick={() => void handlePreviewOnline(item.source, item.skillId)}
                      >
                        <EyeIcon className="size-3" aria-hidden />
                        {previewing ? <T>Loading…</T> : <T>Preview</T>}
                      </Button>
                      {looksLikeSkillSource(item.source) ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={busyKey !== null}
                          onClick={() => void handleInspectSource(item.source)}
                        >
                          <PackageIcon className="size-3" aria-hidden />
                          {inspectingSource ? <T>Loading…</T> : <T>Bundle</T>}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        title={gt`Installed Agent Skills`}
        description={
          <T>Create custom SKILL.md skills, edit instructions, or sync skills across agents.</T>
        }
        headerAction={
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busyKey !== null}
            onClick={() =>
              setDraft({
                name: "",
                description: "",
                instructions: "",
                targets: [...selectedTargets],
              })
            }
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>New skill</T>
          </Button>
        }
      >
        <div className="space-y-3 p-4">
          {draft ? (
            <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
              <div className="text-xs font-medium">
                {draft.skillId ? <T>Edit skill</T> : <T>Create custom skill</T>}
              </div>
              <Input
                aria-label={gt`Skill name`}
                placeholder={gt`Skill name (e.g. code-review)`}
                value={draft.name}
                disabled={busyKey !== null || Boolean(draft.skillId)}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
              <Input
                aria-label={gt`Description`}
                placeholder={gt`Short description of when agents should use this skill`}
                value={draft.description}
                disabled={busyKey !== null}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
              <Textarea
                aria-label={gt`Instructions`}
                placeholder={gt`Markdown instructions for SKILL.md...`}
                rows={7}
                value={draft.instructions}
                disabled={busyKey !== null}
                onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {AGENT_SKILL_TARGETS.map((id) => {
                  const active = draft.targets.includes(id);
                  return (
                    <Button
                      key={id}
                      type="button"
                      size="xs"
                      variant={active ? "secondary" : "outline"}
                      onClick={() => {
                        const next = active
                          ? draft.targets.length > 1
                            ? draft.targets.filter((item) => item !== id)
                            : draft.targets
                          : [...draft.targets, id];
                        setDraft({ ...draft, targets: next });
                      }}
                    >
                      {active ? <CheckIcon className="size-3" aria-hidden /> : null}
                      {targetLabels.get(id) ?? id}
                    </Button>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="xs"
                  disabled={!draft.name.trim() || busyKey !== null}
                  onClick={() => void handleSaveDraft()}
                >
                  <T>Save skill</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyKey !== null}
                  onClick={() => setDraft(null)}
                >
                  <T>Cancel</T>
                </Button>
              </div>
            </div>
          ) : null}

          {installedSkills.length > 4 ? (
            <Input
              aria-label={gt`Filter installed skills`}
              placeholder={gt`Filter installed skills...`}
              value={installedFilter}
              onChange={(event) => setInstalledFilter(event.target.value)}
            />
          ) : null}

          {loadingLocal ? (
            <p className="text-xs text-muted-foreground">
              <T>Scanning agent skill directories…</T>
            </p>
          ) : filteredInstalled.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                No installed agent skills yet. Install any skill from the store above or create a
                custom skill.
              </T>
            </p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {installedEntries.map((entry) => {
                if (entry.kind === "bundle") {
                  const expanded = expandedBundles.includes(entry.source);
                  const updating = busyKey === `install-source:${entry.source}`;
                  const syncing = busyKey === `sync-source:${entry.source}`;
                  return (
                    <div key={`installed-bundle:${entry.source}`}>
                      <div className="flex flex-wrap items-start justify-between gap-2 p-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={expanded ? gt`Collapse bundle` : gt`Expand bundle`}
                              onClick={() => toggleExpandedBundle(entry.source)}
                            >
                              {expanded ? (
                                <ChevronDownIcon className="size-3.5" aria-hidden />
                              ) : (
                                <ChevronRightIcon className="size-3.5" aria-hidden />
                              )}
                            </Button>
                            <PackageIcon
                              className="size-3.5 shrink-0 text-muted-foreground"
                              aria-hidden
                            />
                            <span className="text-sm font-medium">{entry.sourceName}</span>
                            <Badge size="sm" variant="outline">
                              {gt`${plural(
                                { count: entry.skills.length },
                                {
                                  one: part`${{ count: entry.skills.length }} skill`,
                                  other: part`${{ count: entry.skills.length }} skills`,
                                },
                              )}`}
                            </Badge>
                            {entry.targets.map((targetId) => (
                              <Badge key={targetId} size="sm" variant="secondary">
                                {targetLabels.get(targetId) ?? targetId}
                              </Badge>
                            ))}
                          </div>
                          <p className="truncate pl-7 font-mono text-xs text-muted-foreground">
                            {entry.source}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busyKey !== null}
                            onClick={() => void handleSyncSource(entry.source)}
                          >
                            <RefreshCwIcon className="size-3" aria-hidden />
                            {syncing ? <T>Syncing…</T> : <T>Sync bundle</T>}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void handleInstallSource(entry.source, undefined, entry.targets)
                            }
                          >
                            <DownloadIcon className="size-3" aria-hidden />
                            {updating ? <T>Updating…</T> : <T>Update</T>}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            aria-label={gt`Uninstall bundle`}
                            disabled={busyKey !== null}
                            onClick={() => void handleRemoveSource(entry.source)}
                          >
                            <Trash2Icon className="size-3" aria-hidden />
                          </Button>
                        </div>
                      </div>

                      {expanded ? (
                        <div className="divide-y divide-border border-t border-border bg-muted/20 pl-7">
                          {entry.skills.map((skill) => (
                            <div
                              key={skill.id}
                              className="flex flex-wrap items-start justify-between gap-2 p-2.5"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-xs font-medium">
                                    {skill.name}
                                  </span>
                                  {skill.targets.map((targetId) => (
                                    <Badge key={targetId} size="sm" variant="secondary">
                                      {targetLabels.get(targetId) ?? targetId}
                                    </Badge>
                                  ))}
                                </div>
                                {skill.description ? (
                                  <p className="text-xs text-muted-foreground">
                                    {skill.description}
                                  </p>
                                ) : null}
                              </div>
                              <div className="flex shrink-0 flex-wrap items-center gap-1">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busyKey !== null}
                                  onClick={() => void handleEditInstalled(skill.id)}
                                >
                                  <PencilIcon className="size-3" aria-hidden />
                                  <T>Edit</T>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busyKey !== null}
                                  onClick={() => void handleSyncSkill(skill.id)}
                                >
                                  <RefreshCwIcon className="size-3" aria-hidden />
                                  <T>Sync</T>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  aria-label={gt`Uninstall`}
                                  disabled={busyKey !== null}
                                  onClick={() => void handleRemoveSkill(skill.id)}
                                >
                                  <Trash2Icon className="size-3" aria-hidden />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                }

                const { skill } = entry;
                return (
                  <div
                    key={skill.id}
                    className="flex flex-wrap items-start justify-between gap-2 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium">{skill.name}</span>
                        {skill.targets.map((targetId) => (
                          <Badge key={targetId} size="sm" variant="secondary">
                            {targetLabels.get(targetId) ?? targetId}
                          </Badge>
                        ))}
                      </div>
                      {skill.description ? (
                        <p className="text-xs text-muted-foreground">{skill.description}</p>
                      ) : null}
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        {skill.primaryPath}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyKey !== null}
                        onClick={() => void handleEditInstalled(skill.id)}
                      >
                        <PencilIcon className="size-3" aria-hidden />
                        <T>Edit</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyKey !== null}
                        onClick={() => void handleSyncSkill(skill.id)}
                      >
                        <RefreshCwIcon className="size-3" aria-hidden />
                        <T>Sync</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        aria-label={gt`Uninstall`}
                        disabled={busyKey !== null}
                        onClick={() => void handleRemoveSkill(skill.id)}
                      >
                        <Trash2Icon className="size-3" aria-hidden />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsSection>
    </>
  );
}

function EnvironmentBotSkills({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const messages = useMessages();
  const environmentId = environment.environmentId;
  const query = useEnvironmentQuery(
    serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    messages,
  );
  const canCreateBot = useAtomValue(
    serverEnvironment.createOpenBotBot.permissionAtom(environmentId),
  );
  const canReadSkills = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canChangeSkills = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const learning = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotSkillLearning,
  );
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const bots = query.data?.bots ?? [];
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const activeBot: OpenBotBot | null =
    bots.find((bot) => bot.id === selectedBotId) ?? bots[0] ?? null;

  return (
    <>
      <SettingsSection
        title={gt`Bot Skills`}
        description={<T>Manage local skills and GitHub imports for each persistent OpenBot bot.</T>}
        headerAction={
          canCreateBot ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => openBotDialog({ kind: "create", environmentId })}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>New bot</T>
            </Button>
          ) : null
        }
      >
        {query.error !== null && query.data === null ? (
          <p className="px-4 py-3 text-sm text-destructive">{query.error}</p>
        ) : bots.length === 0 ? (
          <SettingsRow
            title={query.isPending ? gt`Loading bots…` : gt`No bots yet.`}
            description={gt`Create a bot first to install marketplace skills or manage its local skills.`}
          />
        ) : (
          <div className="grid gap-3 p-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {bots.map((bot) => {
                const selected = activeBot?.id === bot.id;
                return (
                  <Button
                    key={bot.id}
                    type="button"
                    size="sm"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    onClick={() => setSelectedBotId(bot.id)}
                  >
                    <MemberAvatar
                      id={bot.id}
                      name={bot.name}
                      environmentId={environmentId}
                      avatarUrl={bot.avatarUrl}
                      avatarSeed={bot.avatarSeed}
                      avatarHue={bot.avatarHue}
                      className="size-4"
                    />
                    <span>{bot.name}</span>
                  </Button>
                );
              })}
            </div>
            {activeBot ? (
              <div className="grid gap-2 border-t pt-3">
                <p className="text-xs text-muted-foreground">{activeBot.title || activeBot.name}</p>
                {canReadSkills && canChangeSkills ? (
                  <BotSkillLibrary
                    key={activeBot.id}
                    environmentId={environmentId}
                    botId={activeBot.id}
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <T>You do not have permission to manage skills on this environment.</T>
                  </p>
                )}
              </div>
            ) : null}
          </div>
        )}
      </SettingsSection>

      {activeBot ? (
        <SettingsSection
          title={gt`OpenBot Skills Marketplace`}
          description={
            <T>
              Browse, search, and install skills from the OpenBot marketplace or publish local
              skills for the selected bot.
            </T>
          }
        >
          <div className="p-4">
            <BotMarketplace
              key={activeBot.id}
              environmentId={environmentId}
              botId={activeBot.id}
              modelSelection={activeBot.modelSelection}
              defaultOpen
            />
          </div>
        </SettingsSection>
      ) : null}

      {canConfigure && learning != null ? (
        <SettingsSection
          title={gt`Automatic skill learning`}
          description={
            <T>During memory reviews, bots can learn reusable skills from private chats.</T>
          }
        >
          <SettingsRow
            title={gt`Skill learning`}
            description={gt`Applies to all bots on this server.`}
            control={
              <ToggleGroup
                aria-label={gt`Skill learning`}
                value={[learning]}
                onValueChange={([id]) => {
                  const mode = OPENBOT_SKILL_LEARNING_MODES.find((value) => value == id);
                  if (mode && mode != learning)
                    void update({
                      environmentId,
                      input: { patch: { openbotSkillLearning: mode } },
                    });
                }}
              >
                {OPENBOT_SKILL_LEARNING_MODES.map((value) => (
                  <ToggleGroupItem key={value} value={value}>
                    {value == "automatic"
                      ? gt`Automatic`
                      : value == "ask"
                        ? gt`Ask first`
                        : gt`Off`}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            }
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
