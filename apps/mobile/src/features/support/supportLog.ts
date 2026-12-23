export type SupportLogLevel = "info" | "warn" | "error";
export type SupportLogSource = "app" | "network" | "connection" | "console";

export interface SupportLogEntry {
  readonly id: number;
  readonly time: number;
  readonly level: SupportLogLevel;
  readonly source: SupportLogSource;
  readonly message: string;
}

const MAX_ENTRIES = 5_000;
export const SUPPORT_LOG_CACHE_LINES = MAX_ENTRIES + MAX_ENTRIES / 2;
const MAX_MESSAGE_LENGTH = 600;
const EXCERPT_LINES = 60;
const SERVER_ID_LENGTH = 8;
const LEVELS: readonly SupportLogLevel[] = ["info", "warn", "error"];
const SOURCES: readonly SupportLogSource[] = ["app", "network", "connection", "console"];
const REQUEST_LINE =
  /^(?:\S+ |unknown server )?(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \S+ -> /u;

const REDACT_PATTERNS: readonly [RegExp, string][] = [
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/-]+=*/giu, "$1 [redacted]"],
  [
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|authorization)\s*[:=]\s*["']?[^\s"',;}{]+["']?/giu,
    "$1=[redacted]",
  ],
  [/\b(?:sk|pk|rk|ghp|gho|github_pat|xoxb|xoxp)-[A-Za-z0-9_-]{12,}\b/gu, "[redacted-key]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu, "[redacted-jwt]"],
];

export function redactSupportText(raw: string): string {
  let out = raw;
  for (const [pattern, replacement] of REDACT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function maskIdentifiers(text: string): string {
  return text.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
    "[id]",
  );
}

function supportLogMessage(text: string): string {
  const line = redactSupportText(text.slice(0, MAX_MESSAGE_LENGTH * 8))
    .replace(/[\r\n]+\s*/gu, " | ")
    .replace(/\p{Cc}/gu, " ");
  return line.length > MAX_MESSAGE_LENGTH ? `${line.slice(0, MAX_MESSAGE_LENGTH)}…` : line;
}

export function supportLogUrl(url: string): string {
  return url.replace(/[?#].*$/su, "").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/iu, "$1");
}

export function supportLogValue(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return "[unserializable]";
  }
}

export function formatSupportLogEntry(entry: SupportLogEntry): string {
  return `${new Date(entry.time).toISOString()} ${entry.level.toUpperCase().padEnd(5)} ${entry.source.padEnd(10)} ${entry.message}`;
}

function serverNames(entries: readonly SupportLogEntry[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const entry of entries) {
    if (entry.source !== "connection") continue;
    const id = /^(\S+) /u.exec(entry.message)?.[1];
    if (id && id !== "unknown" && !names.has(id)) names.set(id, `server-${names.size + 1}`);
  }
  return names;
}

function publicMessage(message: string, servers: ReadonlyMap<string, string>): string {
  let text = message;
  for (const [id, name] of servers) {
    if (text.startsWith(`${id} `)) text = `${name}${text.slice(id.length)}`;
    if (id.length >= SERVER_ID_LENGTH) text = text.replaceAll(id, name);
  }
  return maskIdentifiers(text.replace(/, capabilities: .*$/u, ""));
}

export function supportLogExcerpt(entries: readonly SupportLogEntry[], maxLength = 12_000): string {
  const taken: SupportLogEntry[] = [];
  for (let index = entries.length - 1; index >= 0 && taken.length < EXCERPT_LINES; index -= 1) {
    const entry = entries[index];
    if (!entry || entry.source === "console") continue;
    const event = entry.source === "connection" || entry.source === "app";
    if (entry.level === "info" && (!event || REQUEST_LINE.test(entry.message))) continue;
    taken.push(entry);
  }
  taken.reverse();
  const servers = serverNames(taken);
  const lines = taken.map((entry) =>
    formatSupportLogEntry({ ...entry, message: publicMessage(entry.message, servers) }),
  );
  let length = lines.reduce((sum, line) => sum + line.length + 1, 0);
  while (length > maxLength) length -= (lines.shift()?.length ?? 0) + 1;
  return lines.join("\n");
}

type StoredEntry = Omit<SupportLogEntry, "id">;

function decodeStoredEntry(item: unknown, redact: boolean): StoredEntry | null {
  if (typeof item !== "object" || item === null) return null;
  const candidate = item as Record<string, unknown>;
  const time = candidate.time;
  const level = LEVELS.find((lvl) => candidate.level === lvl);
  const source = SOURCES.find((src) => candidate.source === src);
  const message = candidate.message;
  if (typeof time !== "number" || !level || !source || typeof message !== "string") return null;
  return { time, level, source, message: redact ? supportLogMessage(message) : message };
}

function storedLine(entry: SupportLogEntry): string {
  return `${JSON.stringify({ time: entry.time, level: entry.level, source: entry.source, message: entry.message })}\n`;
}

export function supportLogCacheLines(entries: readonly SupportLogEntry[]): string {
  return entries.map(storedLine).join("");
}

export function supportLogCacheText(
  redaction: string | null,
  entries: readonly SupportLogEntry[],
): string {
  return `${JSON.stringify({ redaction })}\n${supportLogCacheLines(entries)}`;
}

export function parseSupportLogCache(
  text: string,
  redaction: string | null,
): { readonly entries: StoredEntry[]; readonly lines: number; readonly rewrite: boolean } {
  const rawLines = text.split("\n").filter((line) => line.trim().length > 0);
  let startIndex = 0;
  let needsRedaction = true;
  if (rawLines.length > 0) {
    try {
      const header: unknown = JSON.parse(rawLines[0]!);
      if (typeof header === "object" && header !== null && "redaction" in header) {
        startIndex = 1;
        needsRedaction = (header as { redaction: unknown }).redaction !== redaction;
      }
    } catch {
      // Treat as legacy line without header.
    }
  }
  const decoded: StoredEntry[] = [];
  for (let i = startIndex; i < rawLines.length; i += 1) {
    try {
      const parsed: unknown = JSON.parse(rawLines[i]!);
      const entry = decodeStoredEntry(parsed, needsRedaction);
      if (entry) decoded.push(entry);
    } catch {
      // Ignore corrupted lines.
    }
  }
  const trimmed = decoded.slice(-MAX_ENTRIES);
  return {
    entries: trimmed,
    lines: rawLines.length - startIndex,
    rewrite: needsRedaction || rawLines.length - startIndex > SUPPORT_LOG_CACHE_LINES,
  };
}

class SupportLogStore {
  private items: SupportLogEntry[] = [];
  private nextId = 1;
  private listeners = new Set<() => void>();
  private persistHook: ((entries: readonly SupportLogEntry[]) => void) | null = null;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly entries = (): readonly SupportLogEntry[] => this.items;

  setPersistHook(hook: ((entries: readonly SupportLogEntry[]) => void) | null): void {
    this.persistHook = hook;
  }

  hydrate(stored: readonly StoredEntry[]): void {
    if (stored.length === 0) return;
    const hydrated: SupportLogEntry[] = stored.map((entry) => ({
      ...entry,
      id: this.nextId++,
    }));
    const merged = [...hydrated, ...this.items].slice(-MAX_ENTRIES);
    this.items = merged;
    this.emit();
  }

  add(level: SupportLogLevel, source: SupportLogSource, message: string, time = Date.now()): void {
    const clean = supportLogMessage(message);
    if (!clean) return;
    const entry: SupportLogEntry = {
      id: this.nextId++,
      time,
      level,
      source,
      message: clean,
    };
    const next =
      this.items.length >= MAX_ENTRIES
        ? [...this.items.slice(this.items.length - MAX_ENTRIES + 1), entry]
        : [...this.items, entry];
    this.items = next;
    this.emit();
    this.persistHook?.(this.items);
  }

  clear(): void {
    if (this.items.length === 0) return;
    this.items = [];
    this.emit();
    this.persistHook?.(this.items);
  }

  exportText(header?: string): string {
    const body = this.items.map(formatSupportLogEntry).join("\n");
    return header ? `${header}\n\n${body}` : body;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const supportLog = new SupportLogStore();
