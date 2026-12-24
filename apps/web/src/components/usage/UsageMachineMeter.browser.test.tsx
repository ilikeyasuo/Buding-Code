import type { UsageMachineMetrics } from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { UsageMachineMeter, UsageMachineMeterTrigger } from "./UsageMachineMeter";

function makeMetrics(overrides: Partial<UsageMachineMetrics> = {}): UsageMachineMetrics {
  return {
    capturedAt: "2026-12-19T02:00:00.000Z",
    hostname: "dev-mac",
    platform: "darwin",
    cpuCount: 8,
    cpuLoad1m: 18.6,
    memoryTotalBytes: 16 * 1024 ** 3,
    memoryUsedBytes: 8 * 1024 ** 3,
    diskTotalBytes: 500 * 1024 ** 3,
    diskUsedBytes: 250 * 1024 ** 3,
    openbotDataBytes: 100 * 1024 ** 2,
    activeBots: 4,
    activeChannels: 2,
    uptimeSeconds: 3600 * 5,
    ...overrides,
  };
}

describe("UsageMachineMeter", () => {
  it("prefers cpuUsagePercent over cpuLoad1m/cpuCount while keeping the load subtitle", async () => {
    const metrics = makeMetrics({ cpuLoad1m: 18.6, cpuCount: 8, cpuUsagePercent: 24.4 });
    await using screen = await render(
      <>
        <UsageMachineMeterTrigger machine={metrics} machines={[]} />
        <UsageMachineMeter machine={metrics} machines={[]} />
      </>,
    );

    const trigger = screen.getByRole("button", { name: /Host machine: CPU 24%, Memory 50%/ });
    await expect.element(trigger).toBeVisible();

    const progress = screen.getByRole("progressbar", { name: "CPU load" });
    await expect.element(progress).toHaveAttribute("aria-valuenow", "24");
    await expect.element(screen.getByText("Load 18.60 · 8 cores")).toBeVisible();
  });

  it("falls back to cpuLoad1m/cpuCount when cpuUsagePercent is absent or invalid", async () => {
    const legacy = makeMetrics({ cpuLoad1m: 4, cpuCount: 8 });
    await using screen = await render(<UsageMachineMeter machine={legacy} machines={[]} />);

    const progress = screen.getByRole("progressbar", { name: "CPU load" });
    await expect.element(progress).toHaveAttribute("aria-valuenow", "50");
    await expect.element(screen.getByText("Load 4.00 · 8 cores")).toBeVisible();
  });

  it("clamps cpuUsagePercent to 0..100 and ignores negative values", async () => {
    const negative = makeMetrics({ cpuLoad1m: 2, cpuCount: 8, cpuUsagePercent: -5 });
    await using screen = await render(<UsageMachineMeter machine={negative} machines={[]} />);

    await expect
      .element(screen.getByRole("progressbar", { name: "CPU load" }))
      .toHaveAttribute("aria-valuenow", "25");
  });
});
