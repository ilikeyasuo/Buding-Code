import type {
  OpenBotBot,
  OpenBotGenerateProfileInput,
  OpenBotProfileDraft,
} from "@t3tools/contracts";

export type ProfileAppearance = Pick<OpenBotProfileDraft, "avatarSeed" | "avatarHue">;

export function profileAppearance(draft: OpenBotProfileDraft): ProfileAppearance {
  return { avatarSeed: draft.avatarSeed, avatarHue: draft.avatarHue };
}

// Existing T3 workspaces keep the identity header and any sections after Duties.
export function profileDuties(text: string, editing: boolean) {
  const heading = editing ? /^## Duties[ \t]*\r?\n/m.exec(text) : null;
  if (editing && !heading && text.trim())
    return {
      description: "",
      replace: (description: string) => text.trimEnd() + "\n\n## Duties\n\n" + description + "\n",
    };
  const start = heading ? heading.index + heading[0].length : 0;
  const next = heading ? /^## /m.exec(text.slice(start)) : null;
  const end = next ? start + next.index : text.length;
  return {
    description: text.slice(start, end).trim(),
    replace: (description: string) =>
      heading
        ? text.slice(0, start) + "\n" + description + "\n" + (next ? "\n" + text.slice(end) : "")
        : description,
  };
}

export function profileDraft(input: {
  bot: OpenBotBot | null;
  name: string;
  title: string;
  duties: string;
  appearance: ProfileAppearance | null;
  sectionId: string | null;
}): OpenBotGenerateProfileInput["draft"] {
  const { bot, name, title, duties, appearance, sectionId } = input;
  const { description } = profileDuties(duties, bot != null);
  if (!name && !title && !description && !appearance && !sectionId) return undefined;

  return {
    name,
    title,
    description,
    sectionId,
    avatarSeed: appearance ? appearance.avatarSeed : (bot?.avatarSeed ?? "openbot"),
    avatarHue: appearance ? appearance.avatarHue : (bot?.avatarHue ?? null),
  };
}
