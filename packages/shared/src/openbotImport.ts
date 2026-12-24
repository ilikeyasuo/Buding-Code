import {
  OPENBOT_IMPORT_PART_BYTES,
  type OpenBotImportInput,
  type OpenBotImportResult,
} from "@t3tools/contracts/openbotImport";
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
type HermesPreview = Extract<OpenBotImportResult, { _tag: "hermesPreview" }>;
type HermesItem = HermesPreview["profiles"][number]["items"][number];
type HermesSelection = Extract<OpenBotImportInput, { _tag: "applyHermes" }>["profiles"][number];
type HermesReview = {
  readonly _tag: "hermesReview";
  readonly preview: HermesPreview;
  readonly excluded: ReadonlySet<string>;
  readonly unchanged: ReadonlySet<string>;
  readonly expanded: ReadonlySet<string>;
  readonly approved: ReadonlySet<string>;
};
type ImportActions = {
  readonly canManageProviders: boolean;
  readonly pickHermesFolder?: ((home: string | null) => Promise<string | null>) | undefined;
  readonly openBot: (id: string) => void;
};
type Page =
  | { readonly _tag: "idle" | "error" | "applying" | "readingHermes" }
  | Extract<OpenBotImportResult, { _tag: "hermesMissing" }>
  | { readonly _tag: "upload"; readonly received: number; readonly size: number }
  | Review
  | HermesReview
  | (Extract<OpenBotImportResult, { _tag: "imported" }> & {
      readonly updated?: ReadonlySet<string>;
    });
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

const hermesReasons = {
  defaultSoul: msg("The default Hermes persona is skipped. The bot keeps its own instructions."),
  scripts: msg("This skill runs scripts. Allow it only if you trust the code."),
  unsafeFile: msg("The skill contains a secret file, a private key or an archive."),
  invalidSkill: msg("SKILL.md needs a valid name and description."),
  duplicateSkill: msg("Another skill in this profile has the same name."),
  builtIn: msg("These skills come with Hermes."),
  mcpOff: msg("The server starts disabled. Review it in Tools before enabling it."),
  mcpNameTaken: msg("An MCP server with this name already exists."),
  routineSchedule: msg("The schedule is unsupported or its time has passed."),
  routineScript: msg("This job runs a script without a bot."),
  terminalBackend: msg("The bot uses the terminal on this server."),
  gateway: msg("Reconnect delivery separately. The routines keep their instructions."),
  secrets: msg("Enter these keys again when a tool needs them."),
  history: msg("Chat history stays in Hermes. The bot can use imported memories."),
} satisfies Record<NonNullable<HermesItem["reason"]>, string>;

function hermesLabel(item: HermesItem, m: M) {
  const names = item.names.join(", ");
  const count = String(item.count);
  switch (item.kind) {
    case "instructions":
      return m(msg("SOUL.md → bot instructions"));
    case "memories":
      return m(msg("MEMORY.md and USER.md → memories")) + " · " + count;
    case "skills":
      return [m(msg("Skills")), count, names].join(" · ");
    case "builtInSkills":
      return m(msg("Built-in skills")) + " · " + count;
    case "skill":
      return m(msg("Skill")) + " · " + names;
    case "mcpServer":
      return m(msg("MCP server")) + " · " + names;
    case "routines":
      return [m(msg("Cron jobs → routines")), count, names].join(" · ");
    case "routine":
      return m(msg("Routine")) + " · " + names;
    case "terminal":
      return m(msg("Terminal backend")) + " · " + names;
    case "gateway":
      return m(msg("Delivery")) + " · " + names;
    case "secrets":
      return [m(msg("Secrets")), count, names].join(" · ");
    case "history":
      return m(msg("Past sessions"));
  }
}

function toggled(current: ReadonlySet<string>, key: string) {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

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
    if (page._tag == "hermesReview")
      void this.#request({ _tag: "discardHermes", token: page.preview.token });
  }

  async #readHermes(page: Page, pick?: ImportActions["pickHermesFolder"]) {
    const home =
      page._tag == "hermesReview"
        ? page.preview.home
        : page._tag == "hermesMissing"
          ? page.home
          : null;
    const directory = pick ? await pick(home) : null;
    if (this.#page != page || (pick && !directory)) return;
    const reading = { _tag: "readingHermes" } as const;
    this.#show(reading);
    const result = await this.#request({ _tag: "readHermes", ...(directory ? { directory } : {}) });
    if (this.snapshot() != reading) {
      if (result?._tag == "hermesPreview")
        await this.#request({ _tag: "discardHermes", token: result.token });
      return;
    }
    if (result?._tag == "hermesMissing") return this.#show(result);
    if (result?._tag != "hermesPreview") return this.#show(page);
    this.#show({
      _tag: "hermesReview",
      preview: result,
      excluded: new Set(),
      unchanged: new Set(),
      expanded: new Set(result.profiles.slice(0, 1).map((profile) => profile.key)),
      approved: new Set(),
    });
  }

  async #applyHermes(page: HermesReview, profiles: HermesSelection[]) {
    if (this.#page != page || !profiles.length) return;
    const working = { _tag: "applying" } as const;
    this.#show(working);
    const result = await this.#request({
      _tag: "applyHermes",
      token: page.preview.token,
      profiles,
    });
    if (this.snapshot() != working) return;
    if (result?._tag != "imported") return this.#show(page);
    const updated = new Set(page.preview.profiles.flatMap((p) => (p.agent ? [p.agent.id] : [])));
    this.#show({ ...result, updated });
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

  items(page: Page, m: M, actions: ImportActions): Item[] {
    const items: Item[] = [];
    const notes = new Map<string, number>();
    const note = (label: string) => {
      const n = notes.get(label) ?? 0;
      notes.set(label, n + 1);
      items.push({ key: "note/" + label + "/" + n, kind: "note", label });
    };
    const button = (
      label: string,
      run: () => void,
      primary = false,
      disabled = false,
      key = label,
    ) => items.push({ key: "button/" + key, kind: "button", label, run, primary, disabled });
    if (page._tag == "idle" || page._tag == "error")
      button(m(msg("Import from Hermes Agent")), () => void this.#readHermes(page));
    if (page._tag == "readingHermes") {
      note(m(msg("Reading Hermes profiles…")));
      button(m(msg("Back")), () => this.cancel());
    }
    if (page._tag == "hermesMissing") {
      note(
        actions.pickHermesFolder
          ? m(msg("No Hermes profiles found. Choose the folder containing config.yaml or SOUL.md."))
          : m(
              msg(
                "No Hermes profiles found on this server. To import from another computer, export a ZIP from Hermes.",
              ),
            ),
      );
      if (actions.pickHermesFolder)
        button(
          m(msg("Choose the Hermes folder")),
          () => void this.#readHermes(page, actions.pickHermesFolder),
        );
      button(m(msg("Back")), () => this.cancel());
    }
    if (page._tag == "hermesReview") {
      const { profiles, home } = page.preview;
      note([m(msg("Hermes profiles")), profiles.length, home].join(" · "));
      note(m(msg("The source folder is read-only. Values from .env are never copied.")));
      if (actions.pickHermesFolder)
        button(
          m(msg("Choose another folder")),
          () => void this.#readHermes(page, actions.pickHermesFolder),
        );
      const selected: HermesSelection[] = [];
      let updates = 0;
      for (const profile of profiles) {
        const { key, agent } = profile;
        const excluded = page.excluded.has(key);
        const unchanged = page.unchanged.has(key);
        const included = !excluded && !unchanged;
        const expanded = page.expanded.has(key);
        items.push({
          key: "profile/" + key,
          kind: "choice",
          label: profile.name,
          detail: [profile.path, profile.model].filter(Boolean).join(" · "),
          checked: !excluded,
          disabled: false,
          run: () => this.#show({ ...page, excluded: toggled(page.excluded, key) }),
        });
        if (agent) {
          items.push({
            key: "update/" + key,
            kind: "choice",
            label: m(msg`Update ${{ name: agent.name }}`),
            detail: m(
              msg(
                "Imported before. Updating keeps its chats. Turn this off to leave the bot unchanged.",
              ),
            ),
            checked: !unchanged,
            disabled: excluded,
            run: () => this.#show({ ...page, unchanged: toggled(page.unchanged, key) }),
          });
          if (included) updates++;
        }
        button(
          [expanded ? m(msg("Hide items")) : m(msg("Show items")), profile.items.length].join(
            " · ",
          ),
          () => this.#show({ ...page, expanded: toggled(page.expanded, key) }),
          false,
          false,
          "expand/" + key,
        );
        const allow: string[] = [];
        for (const [index, item] of profile.items.entries()) {
          const approval = key + "/" + item.id;
          const permitted = item.kind != "mcpServer" || actions.canManageProviders;
          const checked = permitted && page.approved.has(approval);
          if (item.status == "approve" && checked) allow.push(item.id);
          if (!expanded) continue;
          const label = hermesLabel(item, m);
          const reason = item.reason ? m(hermesReasons[item.reason]) : "";
          if (item.status == "approve") {
            items.push({
              key: "allow/" + approval + "/" + index,
              kind: "choice",
              label: m(msg`Allow ${{ name: label }}`),
              detail: permitted
                ? reason
                : m(msg("Managing MCP servers requires permission to manage providers.")),
              checked,
              disabled: !included || !permitted,
              run: () => this.#show({ ...page, approved: toggled(page.approved, approval) }),
            });
          } else {
            note(
              [item.status == "ready" ? m(msg("Ready")) : m(msg("Skipped")), label, reason]
                .filter(Boolean)
                .join(" · "),
            );
          }
        }
        if (included) selected.push({ key, allow });
      }
      const creates = selected.length - updates;
      const summary = [
        creates || !updates ? m(msg("Import")) + " " + creates : null,
        updates ? m(msg("Update")) + " " + updates : null,
      ]
        .filter(Boolean)
        .join(" · ");
      button(m(msg("Cancel")), () => this.cancel());
      button(summary, () => void this.#applyHermes(page, selected), true, !selected.length);
    }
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
      const imported = [
        ...page.agents.filter((bot) => !page.updated?.has(bot.id)),
        ...page.channels,
      ];
      const updated = page.agents.filter((bot) => page.updated?.has(bot.id));
      if (!imported.length && !updated.length) note(m(msg("No bots were imported.")));
      if (imported.length)
        note(m(msg("Imported")) + " · " + imported.map((row) => row.name).join(", "));
      if (updated.length)
        note(m(msg("Updated")) + " · " + updated.map((row) => row.name).join(", "));
      for (const bot of page.agents)
        button(
          m(msg`Open ${{ name: bot.name }}`),
          () => actions.openBot(bot.id),
          false,
          false,
          bot.id,
        );
      for (const row of [...page.skipped, ...page.skippedChannels])
        note(row.name + " · " + row.reason);
      for (const warning of page.warnings) note(warning);
      button(m(msg("Done")), () => this.cancel(), true);
    }
    return items;
  }
}
