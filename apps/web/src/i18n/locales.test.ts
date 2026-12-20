import { describe, expect, it } from "vite-plus/test";

import {
  isRtlLocale,
  localeDirection,
  resolveWebLocaleSelection,
  SUPPORTED_LOCALES,
  webNativeLanguageName,
} from "./locales";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["zh-TW", "en-GB"], "zh-Hant", undefined],
    ["system", ["ar-SA", "en-US"], "ar", undefined],
    ["system", ["he-IL"], "he", undefined],
    ["de", ["en-US"], "de", "de"],
    ["zh-Hant", ["en-US"], "zh-Hant", "zh-Hant"],
  ] as const)("%s with browser languages %j", (language, browserLocales, catalog, formatting) => {
    expect(resolveWebLocaleSelection(language, browserLocales)).toEqual({
      catalogLocale: catalog,
      formattingLocale: formatting,
    });
  });

  it("system follows the desktop OS languages over the pinned browser list", () => {
    const pinned = ["en-US", "fr-FR", "fr"];
    expect(resolveWebLocaleSelection("system", pinned, ["fr-FR", "fr"])).toEqual({
      catalogLocale: "fr",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("system", pinned, [])).toEqual({
      catalogLocale: "en",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("de", pinned, ["fr-FR"])).toEqual({
      catalogLocale: "de",
      formattingLocale: "de",
    });
  });

  it("exposes all 18 locales including upstream OpenBot locales and RTL direction", () => {
    for (const locale of ["ar", "he", "it", "nl", "th", "tr", "zh-Hant"]) {
      expect(SUPPORTED_LOCALES).toContain(locale);
      expect(webNativeLanguageName(locale)).not.toBe(locale);
    }
    expect(isRtlLocale("ar")).toBe(true);
    expect(isRtlLocale("ar-EG")).toBe(true);
    expect(isRtlLocale("he")).toBe(true);
    expect(isRtlLocale("en")).toBe(false);
    expect(localeDirection("ar")).toBe("rtl");
    expect(localeDirection("he")).toBe("rtl");
    expect(localeDirection("it")).toBe("ltr");
  });
});
