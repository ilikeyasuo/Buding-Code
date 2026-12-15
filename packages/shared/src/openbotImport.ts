import {
  OPENBOT_IMPORT_PART_BYTES,
  type OpenBotImportInput,
  type OpenBotImportResult,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";
import { formatBytes } from "./formatBytes.ts";

export interface OpenBotArchive {
  readonly size: number;
  readonly read: (offset: number, length: number) => Promise<Uint8Array>;
  readonly close?: () => void | Promise<void>;
}

type Preview = Extract<OpenBotImportResult, { _tag: "preview" }>;
type Review = {
  readonly _tag: "review";
  readonly preview: Preview;
  readonly excluded: ReadonlySet<string>;
  readonly confirming: boolean;
};
type Page =
  | { readonly _tag: "idle" | "error" | "applying" }
  | { readonly _tag: "upload"; readonly received: number; readonly size: number }
  | Review
  | Extract<OpenBotImportResult, { _tag: "imported" }>;
type Item = { key: string } & (
  | { kind: "note"; label: string }
  | {
      kind: "choice";
      label: string;
      detail: string;
      checked: boolean;
      disabled: boolean;
      run: () => void;
    }
  | { kind: "button"; label: string; primary: boolean; disabled: boolean; run: () => void }
);

// Each mounted import picker owns one single-use preview on its environment.
export class BotImportSession {
  #page: Page = { _tag: "idle" };
  #listener: (() => void) | undefined;
  readonly #request: (input: OpenBotImportInput) => Promise<OpenBotImportResult | null>;
  constructor(request: (input: OpenBotImportInput) => Promise<OpenBotImportResult | null>) {
    this.#request = request;
  }

  readonly snapshot = () => this.#page;
  readonly subscribe = (listener: () => void) => {
    this.#listener = listener;
    return () => {
      this.#listener = undefined;
      this.cancel();
    };
  };

  #show(page: Page) {
    this.#page = page;
    this.#listener?.();
  }

  cancel() {
    const page = this.#page;
    this.#show({ _tag: "idle" });
    if (page._tag == "review") void this.#request({ _tag: "discard", token: page.preview.token });
  }

  async choose(pick: () => Promise<OpenBotArchive | null>) {
    if (this.#page._tag == "upload" || this.#page._tag == "applying") return;
    const start = this.#page;
    try {
      const file = await pick();
      if (!file) return;
      try {
        if (this.#page != start) return;
        if (file.size <= 0) return this.#show({ _tag: "error" });
        await this.#upload(file);
      } finally {
        await file.close?.();
      }
    } catch {
      this.#show({ _tag: "error" });
    }
  }

  async #upload(file: OpenBotArchive) {
    const size = file.size;
    let current: Page = { _tag: "upload", received: 0, size };
    this.#show(current);
    const opened = await this.#request({ _tag: "open", size });
    if (this.#page != current) return;
    if (opened?._tag != "opened") return this.#show({ _tag: "idle" });
    const { uploadId } = opened;
    while (current.received < size) {
      const offset: number = current.received;
      const bytes = await file.read(offset, Math.min(OPENBOT_IMPORT_PART_BYTES, size - offset));
      if (this.#page != current) return;
      if (!bytes.length) return this.#show({ _tag: "error" });
      const ack = await this.#request({ _tag: "part", uploadId, offset, bytes });
      if (this.#page != current) return;
      if (ack?._tag != "received") return this.#show({ _tag: "idle" });
      if (ack.received != offset + bytes.length) return this.#show({ _tag: "error" });
      current = { _tag: "upload", received: ack.received, size };
      this.#show(current);
    }
    const preview = await this.#request({ _tag: "preview", uploadId });
    if (this.#page != current) {
      if (preview?._tag == "preview")
        await this.#request({ _tag: "discard", token: preview.token });
      return;
    }
    if (preview?._tag != "preview") return this.#show({ _tag: "idle" });
    this.#show({ _tag: "review", preview, excluded: new Set(), confirming: false });
  }

  async #apply(review: Review, keys: string[], channelKeys: string[]) {
    if (this.#page != review) return;
    const working = { _tag: "applying" } as const;
    this.#show(working);
    const result = await this.#request({
      _tag: "apply",
      token: review.preview.token,
      keys,
      channelKeys,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    if (this.snapshot() == working)
      this.#show(result?._tag == "imported" ? result : { _tag: "idle" });
  }

  items(page: Page, m: M): Item[] {
    const items: Item[] = [];
    const notes = new Map<string, number>();
    const note = (label: string) => {
      const n = notes.get(label) ?? 0;
      notes.set(label, n + 1);
      items.push({ key: "note/" + label + "/" + n, kind: "note", label });
    };
    const button = (label: string, run: () => void, primary = false, disabled = false) =>
      items.push({ key: "button/" + label, kind: "button", label, run, primary, disabled });
    if (page._tag == "error") note(m(msg("Could not read the ZIP file.")));
    if (page._tag == "upload") {
      note(
        m(msg("Uploading…")) + " " + formatBytes(page.received) + " / " + formatBytes(page.size),
      );
      button(m(msg("Cancel")), () => this.cancel());
    }
    if (page._tag == "applying") note(m(msg("Importing…")));
    if (page._tag == "review") {
      const { agents, channels, warnings, sourceApp, exportedAt } = page.preview;
      const sizes = agents.reduce((total, agent) => total + agent.fileBytes, 0);
      const selected = agents.filter((a) => !page.excluded.has("a/" + a.key));
      const names = new Map(selected.map((a) => [a.key, a.name]));
      const excludedNames = new Map(
        agents.filter((a) => !names.has(a.key)).map((a) => [a.key, a.name]),
      );
      const channelKeys: string[] = [];
      const choice = (id: string, label: string, detail: string, disabled = false) => {
        const checked = !disabled && !page.excluded.has(id);
        items.push({
          key: id,
          kind: "choice",
          label,
          detail,
          checked,
          disabled,
          run: () => {
            const excluded = new Set(page.excluded);
            if (checked) excluded.add(id);
            else excluded.delete(id);
            this.#show({ ...page, excluded, confirming: false });
          },
        });
        return checked;
      };
      const counts = (row: { memoryCount: number; routineCount: number }) => [
        m(msg("Memories")) + " " + row.memoryCount,
        m(msg("Routines")) + " " + row.routineCount,
      ];
      note(
        [
          sourceApp,
          exportedAt && DateTime.toDateUtc(DateTime.makeUnsafe(exportedAt)).toLocaleString(),
          formatBytes(sizes),
        ]
          .filter(Boolean)
          .join(" · "),
      );
      for (const warning of warnings) note(warning);
      note(m(msg("Bots")) + " " + selected.length + " / " + agents.length);
      for (const agent of agents) {
        choice(
          "a/" + agent.key,
          agent.name,
          [
            agent.title,
            agent.description,
            [
              m(msg("Skills")) + " " + agent.skillCount,
              ...counts(agent),
              m(msg("Files")) + " " + agent.fileCount,
              formatBytes(agent.fileBytes),
            ].join(" · "),
          ]
            .filter(Boolean)
            .join("\n"),
        );
      }
      if (channels.length) note(m(msg("Channels")));
      for (const channel of channels) {
        const members = channel.memberKeys.filter((key) => names.has(key));
        const skipped = channel.memberKeys.flatMap((key) => excludedNames.get(key) ?? []);
        const detail = [
          channel.title,
          members.length
            ? members.map((key) => names.get(key)).join(", ")
            : m(msg("No members selected")),
          members.length && skipped.length ? m(msg("Skipped")) + " · " + skipped.join(", ") : null,
          channel.leadKey && names.has(channel.leadKey)
            ? m(msg("Lead")) + " · " + names.get(channel.leadKey)
            : null,
          counts(channel).join(" · "),
        ]
          .filter(Boolean)
          .join("\n");
        if (choice("c/" + channel.key, channel.name, detail, !members.length))
          channelKeys.push(channel.key);
      }
      const duplicates = selected.filter((agent) => agent.nameExists);
      if (duplicates.length)
        note(
          m(msg("Bots with the same name will be added as separate copies.")) +
            " " +
            duplicates.map((a) => a.name).join(", "),
        );
      const apply = () => void this.#apply(page, [...names.keys()], channelKeys);
      if (page.confirming) {
        button(m(msg("Back")), () => this.#show({ ...page, confirming: false }));
        button(m(msg("Import copies")), apply, true);
      } else {
        button(m(msg("Cancel")), () => this.cancel());
        button(
          m(msg("Import")),
          duplicates.length ? () => this.#show({ ...page, confirming: true }) : apply,
          true,
          !selected.length,
        );
      }
    }
    if (page._tag == "imported") {
      const imported = [...page.agents, ...page.channels].map((row) => row.name);
      note(
        imported.length
          ? m(msg("Imported")) + " · " + imported.join(", ")
          : m(msg("No bots were imported.")),
      );
      for (const row of [...page.skipped, ...page.skippedChannels])
        note(row.name + " · " + row.reason);
      for (const warning of page.warnings) note(warning);
      button(m(msg("Done")), () => this.cancel(), true);
    }
    return items;
  }
}
