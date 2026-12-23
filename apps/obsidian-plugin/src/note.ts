import { type App, MarkdownView, Notice } from "obsidian";
import { redactSecrets } from "./redaction.ts";
import { t } from "./text.ts";

export const MESSAGE_TEXT_LIMIT = 100_000;

export interface NoteContext {
  readonly label: string;
  readonly text: string;
}

export function redactNote(note: NoteContext): NoteContext {
  return { label: redactSecrets(note.label), text: redactSecrets(note.text) };
}

function showNotice(message: string): Notice {
  return new Notice(message);
}

export function noteContext(name: string, value: string, selection: boolean): NoteContext | null {
  if (!value.trim()) {
    showNotice(selection ? t("extension.obsidian.noSelection") : t("extension.obsidian.empty"));
    return null;
  }
  if (value.length > MESSAGE_TEXT_LIMIT) {
    showNotice(t("extension.obsidian.tooLong"));
    return null;
  }
  const label = t(selection ? "extension.obsidian.selection" : "extension.obsidian.note", {
    name: redactSecrets(name.replace(/[\r\n]/gu, " ")),
  });
  return { label, text: redactSecrets(value) };
}

export function openNote(app: App, selection: boolean): NoteContext | null {
  const { workspace } = app;
  const view = workspace.getActiveViewOfType(MarkdownView) ?? workspace.getMostRecentLeaf()?.view;
  if (!(view instanceof MarkdownView) || !view.file || view.file !== workspace.getActiveFile()) {
    showNotice(t("extension.obsidian.noNote"));
    return null;
  }
  const editing = view.getMode() === "source";
  if (selection)
    return noteContext(view.file.name, editing ? view.editor.getSelection() : "", true);
  return noteContext(view.file.name, editing ? view.editor.getValue() : view.getViewData(), false);
}

export function messageText(question: string, note: NoteContext | null): string {
  const prompt = redactSecrets(question.trim());
  if (!note) return prompt;
  const { label, text } = redactNote(note);
  const quote = text
    .split(/\r\n?|\n/u)
    .map((line) => `> ${line}`)
    .join("\n");
  return `${prompt}\n\n${label}\n${t("extension.obsidian.reference")}\n\n${quote}`;
}
