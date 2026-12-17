import { useAtomValue } from "@effect/atom-react";
import {
  AGENT_SKILL_TARGETS,
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  OPENBOT_SKILL_LEARNING_MODES,
  type AgentSkillTargetId,
  type AgentSkillTargetInfo,
  type EnvironmentId,
  type InstalledAgentSkill,
  type OnlineAgentSkillItem,
  type OpenBotBot,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  DownloadIcon,
  EyeIcon,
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
      setPreview(res.value);
    }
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

  const installedIds = new Set(installedSkills.map((item) => item.id.toLowerCase()));
  const targetLabels = new Map(targets.map((item) => [item.id, item.label]));
  const filteredInstalled = installedFilter.trim()
    ? installedSkills.filter((item) => {
        const needle = installedFilter.trim().toLowerCase();
        return (
          item.name.toLowerCase().includes(needle) ||
          item.id.toLowerCase().includes(needle) ||
          item.description.toLowerCase().includes(needle)
        );
      })
    : installedSkills;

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
            Browse and install community coding agent skills directly from the online skills
            registry (skills.sh) with one click.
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
              aria-label={gt`Search online skills`}
              placeholder={gt`Search online skills (e.g. react, nextjs, rust, review, ui)...`}
              value={onlineQuery}
              onChange={(event) => setOnlineQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  setActiveTopic("");
                  void searchOnline(onlineQuery);
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              disabled={loadingOnline}
              onClick={() => {
                setActiveTopic("");
                void searchOnline(onlineQuery);
              }}
            >
              <SearchIcon className="size-3.5" aria-hidden />
              <T>Search</T>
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
          ) : onlineItems.length === 0 ? (
            <p className="py-4 text-xs text-muted-foreground">
              <T>No matching skills found. Try another search keyword.</T>
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {onlineItems.map((item) => {
                const isInstalled = installedIds.has(item.skillId.toLowerCase());
                const installing = busyKey === `install:${item.source}/${item.skillId}`;
                const previewing = busyKey === `preview:${item.source}/${item.skillId}`;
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
                    <div className="flex items-center gap-1.5">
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
              {filteredInstalled.map((skill) => (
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
              ))}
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
