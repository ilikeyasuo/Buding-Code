import * as HostProcess from "@t3tools/shared/HostProcess";

export const BROWSER_URL_MAX_LENGTH = 8_192;
const DEFAULT_CHROME_VERSION = "134.0.0.0";
const HINT_ORIGIN_LIMIT = 500;

const GREASE_CHARACTERS = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"] as const;
const GREASE_VERSIONS = ["8", "99", "24"] as const;

export interface BrowserHintSystem {
  readonly chromeVersion: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly systemVersion: string;
}

export interface BrowserRequestHeadersRuntime {
  readonly appVersion?: string | undefined;
  readonly chromeVersion?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly systemVersion?: string | undefined;
}

export function isPersistableBrowserUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeBrowserUrl(input: string): string {
  const value = input.trim();
  if (!value) throw new Error("A browser URL is required.");
  if (value.length > BROWSER_URL_MAX_LENGTH) throw new Error("The browser URL is too long.");
  const withProtocol = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  const url = new URL(withProtocol);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only HTTP(S) browser URLs are allowed.");
  }
  return url.toString();
}

export function browserLoadOptions(): { readonly extraHeaders: string } {
  return { extraHeaders: "Cache-Control: no-cache\nPragma: no-cache" };
}

export function browserLoadHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
  };
}

export function sessionBrowserUserAgent(userAgent: string): string {
  return userAgent
    .replace(/\s(?:Electron|OpenBot)\/[^\s]+/gu, "")
    .replace(/(\sChrome\/\d+)\.[\d.]+/u, "$1.0.0.0")
    .replace(/\(X11; Linux [^;)]+\)/u, "(X11; Linux x86_64)");
}

export function browserRequestUserAgent(
  url: string,
  userAgent: string,
  appVersion: string,
): string {
  const cleanAgent = sessionBrowserUserAgent(userAgent);
  const hostname = URL.parse(url)?.hostname.replace(/\.+$/u, "");
  if (hostname !== "accounts.google.com") return cleanAgent;
  return cleanAgent.replace(/(Chrome\/[^\s]+)/u, `$1 OpenBot/${appVersion}`);
}

function browserBrandHeader(chromeVersion: string, full: boolean): string {
  const majorVersion = Number.parseInt(chromeVersion, 10);
  const safeMajor = Number.isFinite(majorVersion) ? majorVersion : 134;
  const greaseVersion = GREASE_VERSIONS[safeMajor % GREASE_VERSIONS.length];
  const grease = `"Not${GREASE_CHARACTERS[safeMajor % GREASE_CHARACTERS.length]}A${
    GREASE_CHARACTERS[(safeMajor + 1) % GREASE_CHARACTERS.length]
  }Brand";v="${full ? `${greaseVersion}.0.0.0` : greaseVersion}"`;
  const chromium = `"Chromium";v="${full ? chromeVersion : safeMajor}"`;
  return safeMajor % 2 === 0 ? `${grease}, ${chromium}` : `${chromium}, ${grease}`;
}

export function browserClientHints(
  chromeVersion: string,
  platform: NodeJS.Platform,
): Record<string, string> {
  const platformName = platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux";
  return {
    "Sec-CH-UA": browserBrandHeader(chromeVersion, false),
    "Sec-CH-UA-Mobile": "?0",
    "Sec-CH-UA-Platform": `"${platformName}"`,
  };
}

export function browserHighEntropyClientHints(system: BrowserHintSystem): Record<string, string> {
  const hints: Record<string, string> = {
    "Sec-CH-UA-Full-Version-List": browserBrandHeader(system.chromeVersion, true),
    "Sec-CH-UA-Full-Version": `"${system.chromeVersion}"`,
    "Sec-CH-UA-Model": '""',
    "Sec-CH-UA-WoW64": "?0",
    "Sec-CH-UA-Form-Factors": '"Desktop"',
  };
  const arch = system.arch === "arm64" ? "arm" : system.arch === "x64" ? "x86" : undefined;
  if (arch) {
    hints["Sec-CH-UA-Arch"] = `"${arch}"`;
    hints["Sec-CH-UA-Bitness"] = '"64"';
  }
  const numbers = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/u.exec(system.systemVersion);
  if (system.platform === "linux") hints["Sec-CH-UA-Platform-Version"] = '""';
  else if (numbers && system.platform === "darwin") {
    hints["Sec-CH-UA-Platform-Version"] = `"${numbers[1]}.${numbers[2] ?? 0}.${numbers[3] ?? 0}"`;
  }
  return hints;
}

export class BrowserHintRequests {
  readonly #origins = new Map<string, ReadonlySet<string>>();

  note(url: string, responseHeaders: Record<string, string[]> | undefined): void {
    const origin = URL.parse(url)?.origin;
    const header = Object.entries(responseHeaders ?? {}).find(
      ([name]) => name.toLowerCase() === "accept-ch",
    );
    if (!origin || !header) return;
    const names = header[1]
      .flatMap((value) => value.split(","))
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean);
    this.#origins.delete(origin);
    if (names.length === 0) return;
    this.#origins.set(origin, new Set(names));
    const oldest = this.#origins.keys().next().value;
    if (this.#origins.size > HINT_ORIGIN_LIMIT && oldest !== undefined) {
      this.#origins.delete(oldest);
    }
  }

  requested(url: string, pageUrl: string): ReadonlySet<string> | undefined {
    const origin = URL.parse(url)?.origin;
    if (!origin || URL.parse(pageUrl)?.origin !== origin) return undefined;
    return this.#origins.get(origin);
  }
}

export function browserRequestHeaders(
  url: string,
  requestHeaders: Record<string, string>,
  requestedHints?: ReadonlySet<string>,
  runtime?: BrowserRequestHeadersRuntime,
): Record<string, string> {
  const headers = { ...requestHeaders };
  const appVersion = runtime?.appVersion ?? process.env.npm_package_version ?? "0.0.0";
  const chromeVersion = runtime?.chromeVersion ?? process.versions.chrome ?? DEFAULT_CHROME_VERSION;
  const platform = runtime?.platform ?? HostProcess.Platform.defaultValue();
  const arch = runtime?.arch ?? HostProcess.Architecture.defaultValue();
  const systemVersion = runtime?.systemVersion ?? HostProcess.KernelRelease.defaultValue();

  const userAgent = Object.entries(headers).find(([name]) => name.toLowerCase() === "user-agent");
  if (userAgent) {
    setRequestHeader(headers, "User-Agent", browserRequestUserAgent(url, userAgent[1], appVersion));
  }
  const target = URL.parse(url);
  if (
    target?.protocol === "https:" ||
    (target?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))
  ) {
    const requested = requestedHints
      ? Object.entries(
          browserHighEntropyClientHints({
            chromeVersion,
            platform,
            arch,
            systemVersion,
          }),
        ).filter(([name]) => requestedHints.has(name.toLowerCase()))
      : [];
    for (const [name, value] of [
      ...Object.entries(browserClientHints(chromeVersion, platform)),
      ...requested,
    ]) {
      if (
        !Object.keys(headers).some((candidate) => candidate.toLowerCase() === name.toLowerCase())
      ) {
        headers[name] = value;
      }
    }
  }
  return headers;
}

function defaultSystemLanguages(): string[] {
  const fromLanguage = process.env.LANGUAGE?.split(":").filter(Boolean) ?? [];
  if (fromLanguage.length > 0) {
    return fromLanguage.map(normalizePosixLocaleTag);
  }
  const envLocale = process.env.LC_ALL ?? process.env.LC_MESSAGES ?? process.env.LANG;
  if (envLocale) {
    return [normalizePosixLocaleTag(envLocale)];
  }
  return [];
}

function defaultLocale(): string {
  const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
  return resolved || "en-US";
}

function normalizePosixLocaleTag(value: string): string {
  const stripped = value.split(".")[0]?.split("@")[0] ?? value;
  return stripped.replaceAll("_", "-");
}

export function preferredBrowserLanguageCodes(
  preferredLanguages: readonly string[] = defaultSystemLanguages(),
  locale: string = defaultLocale(),
): string {
  const languages = validLanguageTags(preferredLanguages);
  const codes = languages.length > 0 ? languages : [locale];
  const base = (code: string) => code.split("-")[0] ?? code;
  const expanded: string[] = [];
  for (const [index, code] of codes.entries()) {
    if (!expanded.includes(code)) expanded.push(code);
    const next = codes[index + 1];
    if (
      code.includes("-") &&
      (next === undefined || base(next) !== base(code)) &&
      !expanded.includes(base(code))
    ) {
      expanded.push(base(code));
    }
  }
  return expanded.join(",");
}

export function replaceInvalidLinuxSystemLanguages(
  preferredLanguages: readonly string[] = defaultSystemLanguages(),
  locale: string = defaultLocale(),
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  if (platform !== "linux") return;
  const valid = validLanguageTags(preferredLanguages);
  if (valid.length === preferredLanguages.length) return;
  const [fallback = "en-US"] = validLanguageTags([locale]);
  process.env.LANGUAGE = (valid.length > 0 ? valid : [fallback])
    .map((tag) => tag.replaceAll("-", "_"))
    .join(":");
}

function validLanguageTags(values: readonly string[]): string[] {
  return values.filter((value) => {
    try {
      return /^[a-z]{2,3}(?:-|$)/.test(Intl.getCanonicalLocales(value)[0] ?? "");
    } catch {
      return false;
    }
  });
}

function setRequestHeader(headers: Record<string, string>, name: string, value: string): void {
  const existingName = Object.keys(headers).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  if (existingName && existingName !== name) delete headers[existingName];
  headers[name] = value;
}

export function isAllowedMainUrl(value: string): boolean {
  return value === "about:blank" || isPersistableBrowserUrl(value);
}

export function isAllowedBrowserPermission(permission: string): boolean {
  return permission === "clipboard-sanitized-write" || permission === "storage-access";
}

export function logUrlHost(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
}

export function diagnosticUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().slice(0, BROWSER_URL_MAX_LENGTH);
  } catch {
    return undefined;
  }
}

export function withoutFragment(url: string): string {
  const fragment = url.indexOf("#");
  return fragment === -1 ? url : url.slice(0, fragment);
}
