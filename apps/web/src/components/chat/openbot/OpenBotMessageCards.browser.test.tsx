import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { OpenBotMessageCards } from "./OpenBotMessageCards";
import type { OpenBotChatCardPayload } from "./parseOpenBotChatCards";

const envId = EnvironmentId.make("env-cards");

describe("OpenBotMessageCards", () => {
  it("renders all 9 OpenBot chat action cards and handles core interactions", async () => {
    const onReply = vi.fn(() => true);
    const cards: OpenBotChatCardPayload[] = [
      {
        kind: "skill-suggestion",
        action: "create",
        skillName: "Release Checklist",
        question: "Save this release checklist for future deploys?",
      },
      {
        kind: "marketplace-suggestion",
        itemKind: "plugin",
        appId: "linear-sync",
        name: "Linear Sync",
        description: "Keep issues in sync with your channel.",
      },
      {
        kind: "routine",
        action: "created",
        routineId: "rtn-1",
        routineName: "Morning Standup",
        scheduleLabel: "Daily at 09:00",
        timezone: "UTC",
        active: true,
      },
      {
        kind: "routine-webhook",
        action: "created",
        routineId: "wh-1",
        routineName: "Deploy Webhook",
        url: "https://hooks.example.com/deploy",
        secret: "whsec_test_1234",
        eventType: "release.published",
        connected: true,
      },
      {
        kind: "dashboard-page",
        action: "published",
        pageId: "pg-1",
        title: "Weekly Metrics",
        publicUrl: "https://pages.example.com/metrics",
        protected: true,
      },
      {
        kind: "setting-link",
        settingId: "browser",
      },
      {
        kind: "setting-link",
        settingId: "notifications.desktop",
        title: "Desktop Notifications Link",
      },
      {
        kind: "setting-link",
        settingId: "custom-voice-link",
        title: "Dictation Language Link",
        route: "/settings/voice#speech-language",
      },
      {
        kind: "chat-visual",
        title: "Revenue Chart",
        html: "<div><strong>$128,400</strong></div>",
      },
      {
        kind: "media-approval",
        mediaKind: "file",
        fileName: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4096,
        destination: "Slack #ops",
        reason: "Share weekly status PDF",
      },
      {
        kind: "server-install",
        name: "edge-node-1",
        command: "curl -fsSL https://openbot.run/install.sh | sh",
        step: "waiting",
      },
      {
        kind: "google-apps-stop",
        stop: "limit",
        app: "gmail",
        message: "Monthly Gmail allowance reached.",
        limitCredits: 25,
        callsUsed: 250,
        allowance: 250,
      },
    ];

    await using screen = await render(
      <OpenBotMessageCards
        environmentId={envId}
        messageId="msg-1"
        cards={cards}
        botId="bot-1"
        onReply={onReply}
      />,
    );

    await expect.element(page.getByText("Release Checklist")).toBeVisible();
    await expect.element(page.getByText("Linear Sync")).toBeVisible();
    await expect.element(page.getByText("Morning Standup")).toBeVisible();
    await expect.element(page.getByText("Deploy Webhook")).toBeVisible();
    await expect.element(page.getByText("Weekly Metrics")).toBeVisible();
    await expect.element(page.getByText("Revenue Chart")).toBeVisible();
    await expect.element(page.getByText("report.pdf")).toBeVisible();
    await expect.element(page.getByText("edge-node-1")).toBeVisible();
    await expect
      .element(page.getByText("curl -fsSL https://openbot.run/install.sh | sh"))
      .toBeVisible();
    await expect.element(page.getByText("Monthly Gmail allowance reached.")).toBeVisible();

    // Sandboxed visual preview defaults to static mode, switches to interactive, and can return to static preview.
    const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="Revenue Chart"]');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).toBe("");
    await userEvent.click(page.getByRole("button", { name: "Run scripts" }));
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
    await userEvent.click(page.getByRole("button", { name: "Return to static preview" }));
    expect(iframe?.getAttribute("sandbox")).toBe("");

    // Media approval card submits decision via onReply.
    await userEvent.click(page.getByRole("button", { name: "Allow" }));
    expect(onReply).toHaveBeenCalledWith(expect.stringContaining("Approved file request"));
    await expect.element(page.getByText("Approved")).toBeVisible();

    // Setting link card navigates the real router to the mapped Settings route (including canonical dotted IDs & hash anchors).
    const openButtons = page.getByRole("button", { name: "Open", exact: true });
    await userEvent.click(openButtons.nth(0));
    expect(screen.router?.state.location.pathname).toBe("/settings/browser");

    await userEvent.click(openButtons.nth(1));
    expect(screen.router?.state.location.pathname).toBe("/settings/general");
    expect(screen.router?.state.location.hash).toBe("thread-notifications");

    await userEvent.click(openButtons.nth(2));
    expect(screen.router?.state.location.pathname).toBe("/settings/voice");
    expect(screen.router?.state.location.hash).toBe("speech-language");

    // Webhook secret starts masked and reveals on toggle.
    expect(document.body.textContent).not.toContain("whsec_test_1234");
    await userEvent.click(page.getByRole("button", { name: "Reveal signing secret" }));
    await expect.element(page.getByText("whsec_test_1234")).toBeVisible();
  });
});
