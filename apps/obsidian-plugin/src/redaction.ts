const SECRET_LABEL = `[A-Za-z0-9_.-]{0,64}(?:password|passwd|passphrase|secret|token|credential|authorization|cookie|api[_-]?key|private[_-]?key|signing[_-]?key)[A-Za-z0-9_.-]{0,64}`;

const BEARER_SECRET = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const AUTH_HEADER_SECRET =
  /(authorization["']?\s*[=:]+\s*)[A-Za-z][A-Za-z0-9_-]{0,31}\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(["']?(?:${SECRET_LABEL})["']?\s*[=:]+\s*)(\[redacted\]|"[^"]*"|'[^']*'|[^\s,;)}\]]+)`,
  "giu",
);
const KNOWN_SECRET_PREFIXES =
  /(^|[^A-Za-z0-9_-])(?:(?:sk-ant|sk-|sk_|xai-|ghp_|gho_|ghu_|ghr_|ghs_|github_pat_|AKIA|xox[abeoprs]-|xapp-|glpat-|rk_live_|rk_test_|obcb_)[A-Za-z0-9._-]{8,}|whsec_[A-Za-z0-9+/=._-]{8,}|AIza[A-Za-z0-9_-]{30,}|(?:npm|hf|gsk)_[A-Za-z0-9]{30,}|ASIA[A-Z0-9]{16}(?![A-Za-z0-9])|ya29\.[A-Za-z0-9_-]{20,}|oba1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|1\/\/0[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,}|(?:bot)?\d{6,12}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-]))/g;
const WEBHOOK_URL_SECRET =
  /(https:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)\/|(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/))(?!\[redacted\])[^\s"'<>?#)\]]+/giu;
const JSON_WEB_TOKEN =
  /(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const PEM_PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|(?:\\[rn]|\s)*[A-Za-z0-9+/=]{16,}[\s\S]*$)/gu;
const COOKIE_HEADER =
  /(\bcookie["']?\s*:\s*["']?)[^\s=;,"'\\]{1,256}=(?:\\.|"[^"\r\n\\]{0,4096}"(?=;|[ \t]*(?:[\r\n]|$))|[^\r\n"'\\])*/giu;
const QUERY_SECRET =
  /([?&](?:key|code|ticket|sig|token)=)(?!\[redacted\])(?=[^&#\s"'<>)\]]{0,256}\d)[^&#\s"'<>)\]]{8,}/giu;
const URL_PASSWORD =
  /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/?#@[\]"'<>]{0,256}:)[^\s/?#@"'<>]{1,256}(?=@)/giu;
const JSON_BARE_KEY = /("keys?"\s*:\s*)(\[redacted\]|"[^"]*"|'[^']*'|[^\s,;)}\]]+)/giu;

const MIN_REGISTERED_SECRET_LENGTH = 8;
const TOKEN_CHARACTER = /[A-Za-z0-9._~+/@%-]/u;

export interface SecretValueSet {
  readonly values: Iterable<string>;
  readonly allowShort?: boolean;
}

const secretGroups = new Map<string, Set<string>>();
let registeredSecretPattern: RegExp | null = null;

function uriEncoded(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

function addSecretForms(
  forms: Set<string>,
  values: Iterable<string>,
  options: { readonly allowShort?: boolean },
): void {
  for (const value of values) {
    if (!value || (!options.allowShort && value.length < MIN_REGISTERED_SECRET_LENGTH)) continue;
    for (const form of [value, JSON.stringify(value).slice(1, -1), uriEncoded(value)]) {
      if (form) forms.add(form);
    }
  }
}

function rebuildRegisteredSecretPattern(): void {
  const secrets = new Set<string>();
  for (const forms of secretGroups.values()) {
    for (const form of forms) secrets.add(form);
  }
  const ordered = [...secrets]
    .filter((value) => value.length > 0)
    .toSorted((left, right) => right.length - left.length);
  const alternatives = ordered.map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  registeredSecretPattern =
    alternatives.length === 0 ? null : new RegExp(alternatives.join("|"), "gu");
}

export function replaceSecretValueGroup(group: string, sets: readonly SecretValueSet[]): void {
  const forms = new Set<string>();
  for (const set of sets) addSecretForms(forms, set.values, set);
  if (forms.size > 0) secretGroups.set(group, forms);
  else if (!secretGroups.delete(group)) return;
  rebuildRegisteredSecretPattern();
}

function redactRegisteredSecrets(value: string): string {
  const pattern = registeredSecretPattern;
  if (!pattern) return value;
  pattern.lastIndex = 0;
  const ranges: Array<{ start: number; end: number }> = [];
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    let start = match.index;
    let end = start + match[0].length;
    const previous = ranges.at(-1);
    const floor = previous?.end ?? 0;
    while (start > floor && TOKEN_CHARACTER.test(value.charAt(start - 1))) start -= 1;
    if (previous && end <= previous.end) continue;
    while (end < value.length && TOKEN_CHARACTER.test(value.charAt(end))) end += 1;
    if (previous && start <= previous.end) previous.end = end;
    else ranges.push({ start, end });
  }
  if (ranges.length === 0) return value;
  let result = "";
  let copied = 0;
  for (const { start, end } of ranges) {
    result += `${value.slice(copied, start)}[redacted]`;
    copied = end;
  }
  return result + value.slice(copied);
}

function redactAssignedValue(_match: string, prefix: string, value: string): string {
  const unquoted =
    (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))
      ? value.slice(1, -1)
      : value;
  if (
    unquoted === "" ||
    unquoted === "[redacted]" ||
    unquoted === "true" ||
    unquoted === "false" ||
    unquoted === "null" ||
    unquoted === "undefined"
  ) {
    return `${prefix}${value}`;
  }
  if (value.startsWith('"') && value.endsWith('"')) return `${prefix}"[redacted]"`;
  if (value.startsWith("'") && value.endsWith("'")) return `${prefix}'[redacted]'`;
  return `${prefix}[redacted]`;
}

export function redactSecrets(value: string): string {
  return redactRegisteredSecrets(value)
    .replace(PEM_PRIVATE_KEY, "[redacted]")
    .replace(COOKIE_HEADER, "$1[redacted]")
    .replace(AUTH_HEADER_SECRET, "$1[redacted]")
    .replace(BEARER_SECRET, "[redacted]")
    .replace(CREDENTIAL_ASSIGNMENT, redactAssignedValue)
    .replace(JSON_BARE_KEY, redactAssignedValue)
    .replace(QUERY_SECRET, "$1[redacted]")
    .replace(URL_PASSWORD, "$1[redacted]")
    .replace(WEBHOOK_URL_SECRET, "$1[redacted]")
    .replace(KNOWN_SECRET_PREFIXES, "$1[redacted]")
    .replace(JSON_WEB_TOKEN, "$1[redacted]");
}

const COMPLETE_INTERNAL_CITATION = /\u{e200}cite(?:\u{e202}[^\u{e201}]*)?\u{e201}/gu;
const STREAMING_INTERNAL_CITATION = /\u{e200}(?:c(?:i(?:t(?:e(?:\u{e202}[^\u{e201}]*)?)?)?)?)?$/u;
const FILE_CITATION_OR_CODE =
  /(```[\s\S]*?(?:```|$)|`[^`\r\n]*`)|:codex-file-citation\{(?:(\s*(?:[A-Za-z_][\w-]*=(?:"[^"<>\r\n]*"|[^\s"<>{}]+)(?:\s+[A-Za-z_][\w-]*=(?:"[^"<>\r\n]*"|[^\s"<>{}]+))*\s*)?)\}|[^}\r\n]{0,4096}$)/gu;
const FILE_CITATION_ATTRIBUTE = /([A-Za-z_][\w-]*)=(?:"([^"]*)"|(\S+))/gu;
const LABEL_MARKDOWN = /[\\`*_[\]<>~$&|]/gu;
const MEMORY_CITATION_OR_CODE =
  /(```[\s\S]*?(?:```|$)|`[^`\r\n]*`)|(\s*)<oai-mem-(?:citation\s*>((?:(?!<oai-mem-citation)[\s\S])*?)(<\/oai-mem-citation\s*>|$)|(?:c(?:i(?:t(?:a(?:t(?:i(?:o(?:n\s*)?)?)?)?)?)?)?)?$)|\s+/gu;
const CITATION_ENTRIES_TAG = "<citation_entries>";

function startsLikeCitationEntries(body: string): boolean {
  const start = body.trimStart();
  return start.startsWith(CITATION_ENTRIES_TAG) || CITATION_ENTRIES_TAG.startsWith(start);
}

function withoutMemoryCitations(text: string): string {
  if (!text.includes("<oai-mem-")) return text;
  return text.replace(
    MEMORY_CITATION_OR_CODE,
    (
      match,
      code: string | undefined,
      leading: string | undefined,
      body: string | undefined,
      close: string | undefined,
      offset: number,
    ) => {
      if (code !== undefined || leading === undefined) return match;
      if (body !== undefined && close === "" && !startsLikeCitationEntries(body)) return match;
      const next = text[offset + match.length];
      return next === undefined || /\s/u.test(next) ? "" : leading;
    },
  );
}

function fileCitationLink(attributes: string): string | null {
  const values = new Map<string, string>();
  for (const [, name = "", quoted, bare] of attributes.matchAll(FILE_CITATION_ATTRIBUTE)) {
    values.set(name, quoted ?? bare ?? "");
  }
  const path = values.get("path")?.trim();
  if (!path) return null;
  const label = values.get("label")?.trim();
  if (/^https?:\/\/\S+$/iu.test(path)) {
    return label ? `[${label.replace(LABEL_MARKDOWN, "\\$&")}](<${path}>)` : `<${path}>`;
  }
  const name =
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() || path;
  const target = /(?:^|\/)OpenBot\/Shared\//u.test(path.replaceAll("\\", "/"))
    ? path
    : path.replaceAll("%", "%25");
  return `[${(label || name).replace(LABEL_MARKDOWN, "\\$&")}](<${target.replaceAll("\\", "\\\\")}>)`;
}

export function cleanAgentMessageText(message: string): string {
  const text = withoutMemoryCitations(message);
  if (!text.includes("\u{e200}") && !text.includes(":codex-file-citation{")) return text;
  const cleaned = text
    .replace(COMPLETE_INTERNAL_CITATION, "")
    .replace(STREAMING_INTERNAL_CITATION, "");
  if (!cleaned.includes(":codex-file-citation{")) return cleaned;
  return cleaned.replace(
    FILE_CITATION_OR_CODE,
    (match, code: string | undefined, attributes: string | undefined, offset: number) => {
      if (code !== undefined || cleaned[offset - 1] === ":" || cleaned[offset - 1] === "\\")
        return match;
      return attributes === undefined ? "" : (fileCitationLink(attributes) ?? match);
    },
  );
}
