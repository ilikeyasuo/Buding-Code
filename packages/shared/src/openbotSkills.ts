import type {
  OpenBotSkills,
  OpenBotSkillChange,
  OpenBotSkillText,
  OpenBotSkillRef,
} from "@t3tools/contracts/openbot";

export type SkillDraft = OpenBotSkillText & { name: string; source?: OpenBotSkillRef };
export const emptySkill: SkillDraft = { name: "", description: "", instructions: "" };
export function skillDraftChange({
  name,
  description,
  instructions,
  source,
}: SkillDraft): OpenBotSkillChange["change"] | null {
  if (
    !name.trim() ||
    !description.trim() ||
    !instructions.trim() ||
    name.length > 80 ||
    description.length > 500 ||
    instructions.length > 20000
  )
    return null;
  return source
    ? { _tag: "revise", ...source, description, instructions }
    : { _tag: "create", name, description, instructions };
}

type Action = {
  label: "accept" | "reject" | "install" | "update" | "enable" | "disable" | "uninstall" | "edit";
  change: OpenBotSkillChange["change"] | { _tag: "edit"; name: string; source: OpenBotSkillRef };
};
type Row = { id: string; name: string; summary: string; version?: number; actions: Action[] };

export function skillRows({ skills, suggestions }: OpenBotSkills): Row[] {
  const rows: Row[] = suggestions.map(({ id, name, message }) => ({
    id,
    name,
    summary: message,
    actions: [
      { label: "accept", change: { _tag: "decide", suggestionId: id, accept: true } },
      { label: "reject", change: { _tag: "decide", suggestionId: id, accept: false } },
    ],
  }));
  for (const { id, name, version, description, installed, github, marketplace } of skills) {
    const source = { skillId: id, version };
    const actions: Action[] = [];
    if (
      !marketplace &&
      (!installed || installed.version < version || installed.state == "needs-repair")
    ) {
      actions.push({
        label: installed ? "update" : "install",
        change: github ? { _tag: "github", skillId: id } : { _tag: "install", ...source },
      });
    }
    if (installed) {
      if (!github && !marketplace && installed.version == version)
        actions.push({ label: "edit", change: { _tag: "edit", name, source } });
      actions.push({
        label: installed.enabled ? "disable" : "enable",
        change: { _tag: "enable", skillId: id, enabled: !installed.enabled },
      });
      actions.push({ label: "uninstall", change: { _tag: "uninstall", skillId: id } });
    }
    rows.push({ id, name, version, summary: description, actions });
  }
  return rows;
}
export type SkillAction = Action["change"];
