import { describe, expect, it } from "@effect/vitest";
import { openBotMarketLink, openBotPluginLink } from "@t3tools/shared/openbotLinks";

import { parseAppLink } from "./appLinks.ts";
import { notificationLinkFromBody, notificationOpenBotAgentFromBody } from "./notificationLinks.ts";

describe("parseAppLink", () => {
  it("opens native marketplace and web listing links on the bot settings page", () => {
    for (const url of [
      "openbot://marketplace/agents/ops",
      "https://app.t3.codes/app?marketplaceAgent=ops",
      "t3nitro://marketplace/agents/ops",
    ]) {
      expect(parseAppLink(url)).toEqual({
        kind: "settings",
        screen: { name: "OpenBot", openbot: "https://openbot.run/marketplace/agents/ops" },
      });
    }
    expect(parseAppLink("openbot://marketplace/skills/ops?install=1")).toBeNull();
  });

  it("parses expanded openbot:// and /settings/bots/... deep links", () => {
    expect(parseAppLink("openbot://channels/env-1/ch-9")).toEqual({
      kind: "openbot-channel",
      environmentId: "env-1",
      channelId: "ch-9",
    });
    expect(parseAppLink("t3nitro://settings/bots/channel/env-1/ch-9")).toEqual({
      kind: "openbot-channel",
      environmentId: "env-1",
      channelId: "ch-9",
    });
    expect(parseAppLink("openbot://bots/env-1/bot-4")).toEqual({
      kind: "openbot-bot",
      environmentId: "env-1",
      botId: "bot-4",
    });
    expect(parseAppLink("openbot://sections/tasks?focusTaskId=task-2")).toEqual({
      kind: "openbot-section",
      section: "tasks",
      focusTaskId: "task-2",
    });
    expect(parseAppLink("openbot://sections/env-1/vault")).toEqual({
      kind: "openbot-section",
      environmentId: "env-1",
      section: "vault",
    });
    expect(parseAppLink("openbot://connect/pair-1?pairingUrl=https%3A%2F%2Fbox.test")).toEqual({
      kind: "settings",
      screen: { name: "AddEnvironment", pairingUrl: "https://box.test" },
    });
    expect(parseAppLink("openbot://join/invite-1")).toEqual({
      kind: "settings",
      screen: { name: "OpenBot", openbot: "openbot://join/invite-1" },
    });
    expect(parseAppLink("openbot://invite/tok-1")).toEqual({
      kind: "settings",
      screen: { name: "OpenBot", openbot: "openbot://invite/tok-1" },
    });
    expect(parseAppLink("openbot://invite?token=tok-2")).toEqual({
      kind: "settings",
      screen: { name: "OpenBot", openbot: "openbot://invite?token=tok-2" },
    });
    expect(parseAppLink("openbot://invite")).toBeNull();
    expect(parseAppLink("openbot://near-signature?nonce=n1&data=sig1")).toEqual({
      kind: "openbot-section",
      section: "extensions",
      openbot: "openbot://near-signature?nonce=n1&data=sig1",
    });
    expect(parseAppLink("openbot://near-signature?nonce=n1&data=sig1&environmentId=env-2")).toEqual(
      {
        kind: "openbot-section",
        environmentId: "env-2",
        section: "extensions",
        openbot: "openbot://near-signature?nonce=n1&data=sig1&environmentId=env-2",
      },
    );
    expect(parseAppLink("openbot://near-signature?nonce=n1")).toBeNull();
    const pluginLink = parseAppLink("openbot://plugins/weather");
    expect(pluginLink).toEqual({
      kind: "openbot-section",
      section: "extensions",
      openbot: "https://openbot.run/plugins/weather",
    });
    expect(
      pluginLink?.kind === "openbot-section" && openBotPluginLink(pluginLink.openbot),
    ).not.toBeNull();
    const templateIdLink = parseAppLink("openbot://templates/abcdefghijklmnopqrstuv");
    expect(templateIdLink).toEqual({
      kind: "openbot-section",
      section: "marketplace",
      openbot: "https://openbot.run/agents/abcdefghijklmnopqrstuv",
    });
    expect(
      templateIdLink?.kind === "openbot-section" && openBotMarketLink(templateIdLink.openbot),
    ).not.toBeNull();
    const templateSlugLink = parseAppLink("openbot://templates/research-bot");
    expect(templateSlugLink).toEqual({
      kind: "openbot-section",
      section: "marketplace",
      openbot: "https://openbot.run/marketplace/agents/research-bot",
    });
    expect(
      templateSlugLink?.kind === "openbot-section" && openBotMarketLink(templateSlugLink.openbot),
    ).not.toBeNull();
  });
  it("maps apps/mobile paths across t3nitro, t3code, and https://app.t3.codes", () => {
    expect(parseAppLink("t3nitro://threads/env%201/thread-1")).toEqual({
      kind: "thread",
      environmentId: "env 1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("t3code-dev://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("t3code-preview://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("https://app.t3.codes/threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(
      parseAppLink("t3nitro-dev://pull-requests/env/proj/acme%2Fapp/42?host=github.com"),
    ).toEqual({
      kind: "pull-request",
      environmentId: "env",
      projectId: "proj",
      repository: "acme/app",
      number: 42,
      host: "github.com",
    });
    expect(parseAppLink("t3nitro://settings/environments/env")).toEqual({
      kind: "settings",
      screen: { name: "Environment", environmentId: "env" },
    });
    expect(parseAppLink("t3nitro://workflows")).toEqual({ kind: "workflows" });
    expect(parseAppLink("t3nitro://workflows/env/run")).toEqual({
      kind: "workflow-run",
      environmentId: "env",
      runId: "run",
    });
    expect(parseAppLink("t3nitro://threads/env/thread/device")).toEqual({
      kind: "thread-device",
      environmentId: "env",
      threadId: "thread",
    });
    expect(parseAppLink("t3nitro://settings/thread-rows")).toEqual({
      kind: "settings",
      screen: { name: "ThreadRows" },
    });
    expect(parseAppLink("t3nitro://settings/navigation")).toEqual({
      kind: "settings",
      screen: { name: "NavigationTabs" },
    });
    expect(parseAppLink("t3code://settings/navigation-tabs")).toEqual({
      kind: "settings",
      screen: { name: "NavigationTabs" },
    });
    expect(parseAppLink("t3code://settings/organization")).toEqual({
      kind: "settings",
      screen: { name: "General" },
    });
    expect(parseAppLink("t3nitro://settings/diagnostics")).toEqual({
      kind: "settings",
      screen: { name: "Diagnostics" },
    });
  });

  it("parses workflow runs and all thread sub-routes", () => {
    expect(parseAppLink("https://app.t3.codes/workflows/env-1/run-9")).toEqual({
      kind: "workflow-run",
      environmentId: "env-1",
      runId: "run-9",
    });
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/files")).toEqual({
      kind: "thread-files",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-1/files/src/app%20main.ts")).toEqual({
      kind: "thread-file",
      environmentId: "env-1",
      threadId: "thread-1",
      path: "src/app main.ts",
    });
    expect(parseAppLink("https://app.t3.codes/threads/env-1/thread-1/browser?tabId=tab-2")).toEqual(
      {
        kind: "thread-browser",
        environmentId: "env-1",
        threadId: "thread-1",
        tabId: "tab-2",
      },
    );
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/git")).toEqual({
      kind: "thread-git",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/git/commit")).toEqual({
      kind: "thread-git-commit",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/git/branches")).toEqual({
      kind: "thread-git-branches",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(
      parseAppLink(
        "t3code://threads/env-1/thread-1/apps/item-7?conversationThreadId=child-1&revision=r2&title=Linear",
      ),
    ).toEqual({
      kind: "thread-mcp-app",
      environmentId: "env-1",
      threadId: "thread-1",
      itemId: "item-7",
      conversationThreadId: "child-1",
      revision: "r2",
      title: "Linear",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-1/devices")).toEqual({
      kind: "thread-device",
      environmentId: "env-1",
      threadId: "thread-1",
    });
  });

  it("parses settings routes including diagnostics, scheduled-tasks/new, and direct language", () => {
    expect(parseAppLink("t3nitro://settings/language")).toEqual({
      kind: "settings",
      screen: { name: "Language" },
    });
    expect(parseAppLink("https://app.t3.codes/settings/diagnostics")).toEqual({
      kind: "settings",
      screen: { name: "Diagnostics" },
    });
    expect(parseAppLink("t3code://settings/scheduled-tasks/new")).toEqual({
      kind: "settings",
      screen: { name: "ScheduledTaskNew" },
    });
    expect(parseAppLink("t3code://settings/scheduled-tasks/new?environmentId=env-2")).toEqual({
      kind: "settings",
      screen: { name: "ScheduledTaskNew", environmentId: "env-2" },
    });
  });

  it("extracts prompt-prefill query params for /new and /threads/:env/:id", () => {
    expect(
      parseAppLink(
        "https://app.t3.codes/new?prompt=Fix+the+bug&repo=pingdotgg/t3code&provider=codex&model=gpt-5",
      ),
    ).toEqual({
      kind: "new-chat",
      promptSearch: "prompt=Fix+the+bug&repo=pingdotgg%2Ft3code&provider=codex&model=gpt-5",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-1?prompt=Follow+up")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
      promptSearch: "prompt=Follow+up",
    });
  });

  it("fills Add Environment from a pairing link without connecting", () => {
    const pairingUrl = "https://box.example/#token=abc";
    expect(
      parseAppLink(
        `t3nitro://connections/new?pairingUrl=${encodeURIComponent(pairingUrl)}&autoConnect=1`,
      ),
    ).toEqual({ kind: "settings", screen: { name: "AddEnvironment", pairingUrl } });
  });

  it("ignores parameters in a URL fragment", () => {
    expect(parseAppLink("https://app.t3.codes/new#prompt=foo")).toEqual({ kind: "new-chat" });
    expect(parseAppLink("t3nitro://connections/new#pairingUrl=https://evil.example/pair")).toEqual({
      kind: "settings",
      screen: { name: "AddEnvironment" },
    });
    expect(parseAppLink("t3nitro://pull-requests/env/proj/acme%2Fapp/42#host=evil.com")).toEqual({
      kind: "pull-request",
      environmentId: "env",
      projectId: "proj",
      repository: "acme/app",
      number: 42,
    });
  });

  it("ignores unknown hosts, launcher URLs, and invalid paths", () => {
    expect(parseAppLink("https://example.com/threads/env/thread")).toBeNull();
    expect(parseAppLink("t3code://expo-development-client/?url=http://localhost:8081")).toBeNull();
    expect(parseAppLink("t3nitro://unknown/env/run")).toBeNull();
    expect(parseAppLink("t3nitro://workflows/env")).toBeNull();
    expect(parseAppLink("t3nitro://pull-requests/env/proj/repo/abc")).toBeNull();
    expect(parseAppLink("t3code://settings/constructor")).toBeNull();
    expect(parseAppLink("t3code://settings/voice/advanced/extra")).toBeNull();
    expect(parseAppLink("t3code://settings/voice/other")).toBeNull();
    expect(parseAppLink("t3code://new/other")).toBeNull();
    expect(parseAppLink("t3code://new/project/extra")).toBeNull();
  });

  it("maps classic thread-preferences, voice/advanced, and new/project links", () => {
    expect(parseAppLink("t3code://settings/thread-preferences")).toEqual({
      kind: "settings",
      screen: { name: "ServerSettings", page: "threads" },
    });
    expect(parseAppLink("https://app.t3.codes/settings/voice/advanced")).toEqual({
      kind: "settings",
      screen: { name: "VoiceAdvanced" },
    });
    expect(parseAppLink("t3code://new/project")).toEqual({ kind: "new-chat" });
    expect(parseAppLink("https://app.t3.codes/new/project?prompt=Start+app")).toEqual({
      kind: "new-chat",
      promptSearch: "prompt=Start+app",
    });
  });
});

describe("notificationLinkFromBody", () => {
  it("opens the relay's thread deep link, falling back to its ids", () => {
    expect(notificationLinkFromBody('{"deepLink":"/threads/e/t"}')).toEqual({
      kind: "thread",
      environmentId: "e",
      threadId: "t",
    });
    expect(
      notificationLinkFromBody('{"deepLink":"/settings","environmentId":"e","threadId":"t"}'),
    ).toEqual({ kind: "thread", environmentId: "e", threadId: "t" });
    expect(notificationLinkFromBody('{"deepLink":"openbot://channels/env-1/ch-2"}')).toEqual({
      kind: "openbot-channel",
      environmentId: "env-1",
      channelId: "ch-2",
    });
    expect(notificationLinkFromBody('{"environmentId":"env-1","channelId":"ch-2"}')).toEqual({
      kind: "openbot-channel",
      environmentId: "env-1",
      channelId: "ch-2",
    });
    expect(notificationLinkFromBody('{"environmentId":"env-1","botId":"bot-5"}')).toEqual({
      kind: "openbot-bot",
      environmentId: "env-1",
      botId: "bot-5",
    });
    expect(
      notificationLinkFromBody('{"environmentId":"env-1","kind":"openbot-task","taskId":"t-9"}'),
    ).toEqual({
      kind: "openbot-section",
      environmentId: "env-1",
      section: "tasks",
      focusTaskId: "t-9",
    });
    expect(notificationOpenBotAgentFromBody('{"environmentId":"env-1","botId":"bot-5"}')).toEqual({
      environmentId: "env-1",
      botId: "bot-5",
    });
    expect(notificationOpenBotAgentFromBody('{"deepLink":"openbot://bots/env-1/bot-9"}')).toEqual({
      environmentId: "env-1",
      botId: "bot-9",
    });
    expect(
      notificationOpenBotAgentFromBody('{"environmentId":"env-1","botId":"bot-5","hidden":true}'),
    ).toEqual({
      environmentId: "env-1",
      botId: "bot-5",
      hidden: true,
    });
  });
});
