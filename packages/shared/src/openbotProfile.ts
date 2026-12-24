import type {
  OpenBotBot,
  OpenBotGenerateProfileInput,
  OpenBotProfileDraft,
} from "@t3tools/contracts/openbot";

export type ProfileAppearance = Pick<OpenBotProfileDraft, "avatarSeed" | "avatarHue">;

export function profileAppearance(draft: OpenBotProfileDraft): ProfileAppearance {
  return { avatarSeed: draft.avatarSeed, avatarHue: draft.avatarHue };
}

// Examples inside fenced code are part of the instructions, even when they contain headings.
function* sectionOffsets(text: string) {
  let fence = "";
  for (const line of text.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$|^## /gm)) {
    const marker = line[1];
    if (!marker) {
      if (!fence) yield line.index;
    } else if (fence) {
      if (marker.startsWith(fence) && !line[2]?.trim()) fence = "";
    } else if (!marker.startsWith("`") || !line[2]?.includes("`")) fence = marker;
  }
}

// SOUL.md can have its own sections. Nest them so re-import replaces the whole persona.
export function hermesDuties(text: string) {
  const parts: string[] = [];
  let start = 0;
  for (const offset of sectionOffsets(text)) {
    parts.push(text.slice(start, offset), "#");
    start = offset;
  }
  return parts.join("") + text.slice(start);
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
  const next = heading ? sectionOffsets(text.slice(start)).next().value : undefined;
  const end = next != null ? start + next : text.length;
  return {
    description: text.slice(start, end).trim(),
    replace: (description: string) =>
      heading
        ? text.slice(0, start) +
          "\n" +
          description +
          "\n" +
          (next != null ? "\n" + text.slice(end) : "")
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
