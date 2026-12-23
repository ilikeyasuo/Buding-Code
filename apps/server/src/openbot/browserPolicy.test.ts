import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  BROWSER_URL_MAX_LENGTH,
  BrowserHintRequests,
  browserClientHints,
  browserHighEntropyClientHints,
  browserLoadHeaders,
  browserLoadOptions,
  browserRequestHeaders,
  browserRequestUserAgent,
  diagnosticUrl,
  isAllowedBrowserPermission,
  isAllowedMainUrl,
  isPersistableBrowserUrl,
  logUrlHost,
  normalizeBrowserUrl,
  preferredBrowserLanguageCodes,
  replaceInvalidLinuxSystemLanguages,
  sessionBrowserUserAgent,
  withoutFragment,
} from "./browserPolicy.ts";

describe("browserPolicy", () => {
  const originalLanguage = process.env.LANGUAGE;

  afterEach(() => {
    if (originalLanguage === undefined) {
      delete process.env.LANGUAGE;
    } else {
      process.env.LANGUAGE = originalLanguage;
    }
  });

  it("normalizes HTTP(S) URLs and rejects empty, oversized, or non-HTTP(S) URLs", () => {
    expect(normalizeBrowserUrl("  example.com/path?q=1#top  ")).toBe(
      "https://example.com/path?q=1#top",
    );
    expect(normalizeBrowserUrl("http://localhost:3000/test")).toBe("http://localhost:3000/test");
    expect(() => normalizeBrowserUrl("   ")).toThrow("A browser URL is required.");
    expect(() =>
      normalizeBrowserUrl(`https://example.com/${"a".repeat(BROWSER_URL_MAX_LENGTH)}`),
    ).toThrow("The browser URL is too long.");
    expect(() => normalizeBrowserUrl("javascript:alert(1)")).toThrow(
      "Only HTTP(S) browser URLs are allowed.",
    );
    expect(() => normalizeBrowserUrl("file:///etc/passwd")).toThrow(
      "Only HTTP(S) browser URLs are allowed.",
    );
  });

  it("checks persistable/main URLs and browser permissions", () => {
    expect(isPersistableBrowserUrl("https://example.com")).toBe(true);
    expect(isPersistableBrowserUrl("http://127.0.0.1:8080")).toBe(true);
    expect(isPersistableBrowserUrl("about:blank")).toBe(false);
    expect(isPersistableBrowserUrl("data:text/html,hi")).toBe(false);

    expect(isAllowedMainUrl("about:blank")).toBe(true);
    expect(isAllowedMainUrl("https://example.com")).toBe(true);
    expect(isAllowedMainUrl("javascript:void(0)")).toBe(false);
    expect(isAllowedMainUrl("file:///tmp/a.html")).toBe(false);

    expect(isAllowedBrowserPermission("clipboard-sanitized-write")).toBe(true);
    expect(isAllowedBrowserPermission("storage-access")).toBe(true);
    expect(isAllowedBrowserPermission("geolocation")).toBe(false);
    expect(isAllowedBrowserPermission("notifications")).toBe(false);
  });

  it("returns no-cache load options and strips secrets from diagnostic/log URLs", () => {
    expect(browserLoadOptions()).toEqual({
      extraHeaders: "Cache-Control: no-cache\nPragma: no-cache",
    });
    expect(browserLoadHeaders()).toEqual({
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
    });
    expect(logUrlHost("https://user:pass@sub.example.com:8443/path?secret=1")).toBe(
      "sub.example.com",
    );
    expect(logUrlHost("not a url")).toBeUndefined();
    expect(diagnosticUrl("https://user:pass@example.com/a/b?token=xyz#frag")).toBe(
      "https://example.com/a/b",
    );
    expect(diagnosticUrl("not a url")).toBeUndefined();
    expect(withoutFragment("https://example.com/page?x=1#section")).toBe(
      "https://example.com/page?x=1",
    );
    expect(withoutFragment("https://example.com/page")).toBe("https://example.com/page");
  });

  it("sanitizes User-Agent and applies low/high-entropy client hints on secure or loopback origins", () => {
    const rawUa =
      "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) OpenBot/1.2.3 Chrome/134.0.6998.165 Electron/35.0.0 Safari/537.36";
    expect(sessionBrowserUserAgent(rawUa)).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    );
    expect(browserRequestUserAgent("https://example.com/", rawUa, "2.0.0")).not.toContain(
      "OpenBot/",
    );
    expect(browserRequestUserAgent("https://accounts.google.com/signin", rawUa, "2.0.0")).toContain(
      "Chrome/134.0.0.0 OpenBot/2.0.0",
    );

    const hintRequests = new BrowserHintRequests();
    hintRequests.note("https://app.example.com/home", {
      "Accept-CH": ["Sec-CH-UA-Arch, Sec-CH-UA-Full-Version"],
    });
    expect(
      hintRequests.requested("https://app.example.com/api", "https://app.example.com/home"),
    ).toEqual(new Set(["sec-ch-ua-arch", "sec-ch-ua-full-version"]));
    expect(
      hintRequests.requested("https://other.example.com/api", "https://app.example.com/home"),
    ).toBeUndefined();

    const runtime = {
      appVersion: "2.0.0",
      chromeVersion: "134.0.6998.165",
      platform: "darwin" as const,
      arch: "arm64",
      systemVersion: "15.3.1",
    };

    const httpsHeaders = browserRequestHeaders(
      "https://app.example.com/api",
      { "user-agent": rawUa, "sec-ch-ua-mobile": "?1" },
      hintRequests.requested("https://app.example.com/api", "https://app.example.com/home"),
      runtime,
    );
    expect(httpsHeaders["User-Agent"]).toContain("Chrome/134.0.0.0");
    expect(httpsHeaders["user-agent"]).toBeUndefined();
    expect(httpsHeaders["sec-ch-ua-mobile"]).toBe("?1");
    expect(httpsHeaders["Sec-CH-UA-Mobile"]).toBeUndefined();
    expect(httpsHeaders["Sec-CH-UA-Platform"]).toBe('"macOS"');
    expect(httpsHeaders["Sec-CH-UA-Arch"]).toBe('"arm"');
    expect(httpsHeaders["Sec-CH-UA-Full-Version"]).toBe('"134.0.6998.165"');
    expect(httpsHeaders["Sec-CH-UA-Model"]).toBeUndefined();

    const plainHttpHeaders = browserRequestHeaders("http://example.com/", {}, undefined, runtime);
    expect(plainHttpHeaders["Sec-CH-UA"]).toBeUndefined();

    const loopbackHeaders = browserRequestHeaders("http://localhost:5173/", {}, undefined, runtime);
    expect(loopbackHeaders["Sec-CH-UA"]).toBe(
      browserClientHints("134.0.6998.165", "darwin")["Sec-CH-UA"],
    );

    const linuxHighEntropy = browserHighEntropyClientHints({
      chromeVersion: "134.0.6998.165",
      platform: "linux",
      arch: "x64",
      systemVersion: "6.8.0",
    });
    expect(linuxHighEntropy["Sec-CH-UA-Arch"]).toBe('"x86"');
    expect(linuxHighEntropy["Sec-CH-UA-Platform-Version"]).toBe('""');
  });

  it("expands preferred browser language codes and repairs invalid Linux LANGUAGE env", () => {
    expect(preferredBrowserLanguageCodes(["en-US", "fr-CA", "fr-FR"], "en-US")).toBe(
      "en-US,en,fr-CA,fr-FR,fr",
    );
    expect(preferredBrowserLanguageCodes(["invalid_locale_!!!"], "de-DE")).toBe("de-DE,de");

    process.env.LANGUAGE = "bad_lang";
    replaceInvalidLinuxSystemLanguages(["bad_lang", "en-US"], "en-US", "darwin");
    expect(process.env.LANGUAGE).toBe("bad_lang");

    replaceInvalidLinuxSystemLanguages(["bad_lang", "en-US"], "fr-FR", "linux");
    expect(process.env.LANGUAGE).toBe("en_US");

    replaceInvalidLinuxSystemLanguages(["bad_lang"], "fr-FR", "linux");
    expect(process.env.LANGUAGE).toBe("fr_FR");
  });
});
