import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDetachedBrowserTabDescriptors,
  formatBrowserNotesPrompt,
  mergeBrowserDockNotes,
  normalizeBrowserNoteUrlKey,
  previewAnnotationToBrowserDockNote,
  type ActiveBrowserTab,
  type BrowserDockNote,
} from "./BrowserDock";

describe("BrowserDock DOM-anchored notes & multi-tab detached helpers", () => {
  it("maps live PreviewAnnotationPayload into DOM-anchored notes and merges with URL-keyed offline notes", () => {
    const annotation: PreviewAnnotationPayload = {
      id: "ann-1",
      pageUrl: "https://example.com/pricing?ref=nav",
      pageTitle: "Pricing",
      comment: "Increase contrast on CTA button",
      elements: [
        {
          id: "el-1",
          rect: { x: 10, y: 20, width: 120, height: 40 },
          element: {
            pageUrl: "https://example.com/pricing?ref=nav",
            pageTitle: "Pricing",
            tagName: "button",
            selector: "main button.cta-primary",
            htmlPreview: '<button class="cta-primary">Start free trial</button>',
            componentName: "PricingCta",
            source: {
              functionName: "PricingCta",
              fileName: "src/PricingCta.tsx",
              lineNumber: 42,
              columnNumber: 5,
            },
            stack: [],
            styles: "",
            pickedAt: "2026-12-20T10:00:00.000Z",
          },
        },
      ],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot: null,
      createdAt: "2026-12-20T10:00:00.000Z",
    };

    const mapped = previewAnnotationToBrowserDockNote(annotation, "tab-1");
    expect(mapped).toMatchObject({
      id: "ann-1",
      urlKey: "https://example.com/pricing",
      tabId: "tab-1",
      text: "Increase contrast on CTA button",
      selector: "main button.cta-primary",
      anchorText: "PricingCta",
      snippet: '<button class="cta-primary">Start free trial</button>',
      source: "src/PricingCta.tsx:42",
      origin: "preview-annotation",
    });

    const localNotes: BrowserDockNote[] = [
      {
        id: "local-1",
        urlKey: "https://example.com/pricing",
        text: "Double check annual discount copy",
        selector: "#annual-toggle",
        anchorText: "Annual billing",
        origin: "local",
        createdAt: "2026-12-20T10:05:00.000Z",
      },
      {
        id: "other-page",
        urlKey: "https://example.com/about",
        text: "Should not match pricing page",
        origin: "local",
        createdAt: "2026-12-20T10:06:00.000Z",
      },
    ];

    const urlKey = normalizeBrowserNoteUrlKey("https://example.com/pricing#enterprise");
    const merged = mergeBrowserDockNotes({
      localNotes,
      liveAnnotations: [annotation],
      urlKey,
      tabId: "tab-1",
    });

    expect(merged.map((note) => note.id)).toEqual(["ann-1", "local-1"]);

    const prompt = formatBrowserNotesPrompt(
      "Apply these updates",
      merged,
      "https://example.com/pricing",
      "Pricing",
    );
    expect(prompt).toContain("[Browser context: Pricing (https://example.com/pricing)]");
    expect(prompt).toContain("1. Increase contrast on CTA button");
    expect(prompt).toContain("- Element: PricingCta");
    expect(prompt).toContain("- Selector: `main button.cta-primary`");
    expect(prompt).toContain("- Source: `src/PricingCta.tsx:42`");
    expect(prompt).toContain("2. Double check annual discount copy");
    expect(prompt).toContain("- Selector: `#annual-toggle`");
    expect(prompt).toContain("Apply these updates");
  });

  it("builds multi-tab descriptors for detached browser window / PiP header switching", () => {
    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-1");
    const tabs: ActiveBrowserTab[] = [
      {
        key: "env-1:thread-1:tab-a",
        threadKey: "env-1:thread-1",
        threadRef: { environmentId: envId, threadId },
        tabId: "tab-a",
        serverEpoch: "epoch-1",
        runtime: "desktop",
        profileId: "shared",
        url: "https://example.com/docs",
        title: "Docs",
        loading: false,
        controller: "human",
        updatedAt: "2026-12-20T10:00:00.000Z",
        isThreadActive: true,
        bot: null,
        botThread: null,
        channel: null,
        takeoverActivity: null,
        takeover: null,
        workingActivity: null,
      },
      {
        key: "env-1:thread-1:tab-b",
        threadKey: "env-1:thread-1",
        threadRef: { environmentId: envId, threadId },
        tabId: "tab-b",
        serverEpoch: "epoch-1",
        runtime: "server",
        profileId: "bot-dana",
        url: "https://example.com/app",
        title: "App",
        loading: true,
        controller: "agent",
        updatedAt: "2026-12-20T10:01:00.000Z",
        isThreadActive: false,
        bot: null,
        botThread: null,
        channel: null,
        takeoverActivity: null,
        takeover: null,
        workingActivity: null,
      },
    ];

    const descriptors = buildDetachedBrowserTabDescriptors(tabs, "env-1:thread-1:tab-b");
    expect(descriptors).toEqual([
      {
        tabId: "tab-a",
        threadId,
        environmentId: envId,
        url: "https://example.com/docs",
        title: "Docs",
        botId: null,
        botName: null,
        profileId: "shared",
        controller: "human",
        takeoverActive: false,
        loading: false,
        active: false,
      },
      {
        tabId: "tab-b",
        threadId,
        environmentId: envId,
        url: "https://example.com/app",
        title: "App",
        botId: null,
        botName: null,
        profileId: "bot-dana",
        controller: "agent",
        takeoverActive: false,
        loading: true,
        active: true,
      },
    ]);
  });
});
