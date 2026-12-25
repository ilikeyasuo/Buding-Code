import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SandboxId } from "@t3tools/contracts/sandbox";
import type { SharedLinkUsageTotals } from "@t3tools/client-runtime/usage/shared-link-usage";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SharedLinkUsageReport } from "./SharedLinkUsageReport";

function makeLinks(): readonly SharedLinkUsageTotals[] {
  return [
    {
      pairingLinkId: "link-active",
      label: "Alex review",
      sandboxId: SandboxId.make("sbx-api"),
      sandboxName: "api-sandbox",
      status: "active",
      environmentIds: [EnvironmentId.make("env-1")],
      totals: {
        uncachedInputTokens: 12000,
        cachedInputTokens: 8000,
        cacheCreationTokens: 0,
        outputTokens: 3000,
        reasoningTokens: 500,
      },
      totalTokens: 23000,
      costUsd: 1.25,
      turns: 4,
      models: [
        {
          provider: "antigravity",
          model: "gemini-2.5-pro",
          totals: {
            uncachedInputTokens: 9000,
            cachedInputTokens: 6000,
            cacheCreationTokens: 0,
            outputTokens: 2000,
            reasoningTokens: 400,
          },
          totalTokens: 17000,
          costUsd: 0.9,
          turns: 3,
        },
        {
          provider: "claude",
          model: "claude-sonnet-4",
          totals: {
            uncachedInputTokens: 3000,
            cachedInputTokens: 2000,
            cacheCreationTokens: 0,
            outputTokens: 1000,
            reasoningTokens: 100,
          },
          totalTokens: 6000,
          costUsd: 0.35,
          turns: 1,
        },
      ],
      lastActiveAt: "2026-05-10T10:00:00.000Z",
      costShare: 0.625,
      tokenShare: 0.6,
    },
    {
      pairingLinkId: "link-expired",
      label: null,
      sandboxId: SandboxId.make("sbx-web"),
      sandboxName: "web-sandbox",
      status: "expired",
      environmentIds: [EnvironmentId.make("env-1")],
      totals: {
        uncachedInputTokens: 4000,
        cachedInputTokens: 1000,
        cacheCreationTokens: 0,
        outputTokens: 1000,
        reasoningTokens: 0,
      },
      totalTokens: 6000,
      costUsd: 0.5,
      turns: 2,
      models: [
        {
          provider: "codex",
          model: "gpt-5",
          totals: {
            uncachedInputTokens: 4000,
            cachedInputTokens: 1000,
            cacheCreationTokens: 0,
            outputTokens: 1000,
            reasoningTokens: 0,
          },
          totalTokens: 6000,
          costUsd: 0.5,
          turns: 2,
        },
      ],
      lastActiveAt: "2026-05-09T10:00:00.000Z",
      costShare: 0.25,
      tokenShare: 0.25,
    },
    {
      pairingLinkId: "link-revoked",
      label: "Temp guest",
      sandboxId: SandboxId.make("sbx-cli"),
      sandboxName: "cli-sandbox",
      status: "revoked",
      environmentIds: [EnvironmentId.make("env-1")],
      totals: {
        uncachedInputTokens: 1000,
        cachedInputTokens: 500,
        cacheCreationTokens: 0,
        outputTokens: 500,
        reasoningTokens: 0,
      },
      totalTokens: 2000,
      costUsd: 0.25,
      turns: 1,
      models: [
        {
          provider: "antigravity",
          model: "gemini-2.5-flash",
          totals: {
            uncachedInputTokens: 1000,
            cachedInputTokens: 500,
            cacheCreationTokens: 0,
            outputTokens: 500,
            reasoningTokens: 0,
          },
          totalTokens: 2000,
          costUsd: 0.25,
          turns: 1,
        },
      ],
      lastActiveAt: "2026-05-08T10:00:00.000Z",
      costShare: 0.125,
      tokenShare: 0.15,
    },
  ];
}

describe("SharedLinkUsageReport", () => {
  it("renders sandbox names, status badges, token breakdowns, and per-model breakdown", async () => {
    await using screen = await render(
      <SharedLinkUsageReport
        links={makeLinks()}
        metric="tokens"
        loading={false}
        timeZone="UTC"
        hour12={true}
      />,
    );

    await expect.element(screen.getByText("Alex review")).toBeVisible();
    await expect.element(screen.getByText("api-sandbox")).toBeVisible();
    await expect.element(screen.getByText("web-sandbox")).toBeVisible();
    await expect.element(screen.getByText("cli-sandbox")).toBeVisible();

    await expect.element(screen.getByText("Active")).toBeVisible();
    await expect.element(screen.getByText("Expired")).toBeVisible();
    await expect.element(screen.getByText("Revoked")).toBeVisible();

    await expect.element(screen.getByText("23K")).toBeVisible();
    await expect.element(screen.getByText("12K in · 8K cached · 3K out")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Alex review/ }));

    await expect.element(screen.getByText("By model")).toBeVisible();
    await expect.element(screen.getByText("17K")).toBeVisible();
    await expect.element(screen.getByText("9K in · 6K cached · 2K out")).toBeVisible();
    await expect.element(screen.getByText("claude-sonnet-4").first()).toBeVisible();
    await expect.element(screen.getByText("3K in · 2K cached · 1K out")).toBeVisible();
  });
});
