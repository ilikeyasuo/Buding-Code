import { describe, expect, it } from "vite-plus/test";

import { chartFrameToCsv, chartRowsToCsv } from "./chart-format";
import {
  arcBounds,
  arcPath,
  buildAreaPath,
  buildLinePath,
  computeSankeyLayout,
  computeSunburstLayout,
  createLinearScale,
  createTimeScale,
  fitArc,
  niceTicks,
  sparklineBarSegment,
} from "./chart-math";
import { buildValueAxis, buildXAxis, linearFit, nearestIndex, xPosition } from "./chart-scales";
import { canonicalChatChartSource, normalizeChatChartDate, parseChatChart } from "./chart-spec";
import { ganttExtent, ganttLinkGeometry, ganttRows, ganttStartOfDay } from "./gantt-math";

describe("chart-math & scales", () => {
  it("computes linear scale mappings, nice ticks, and inversions", () => {
    const scale = createLinearScale([0, 93], [200, 0], { niceCount: 5 });
    expect(scale.domain()[0]).toBe(0);
    expect(scale.domain()[1]).toBeGreaterThanOrEqual(93);
    expect(scale(0)).toBeCloseTo(200, 5);
    expect(scale.invert(200)).toBeCloseTo(0, 5);
    const ticks = niceTicks(0, 100, 5);
    expect(ticks).toEqual([0, 20, 40, 60, 80, 100]);
  });

  it("computes time scales and ticks across multi-day spans", () => {
    const d0 = new Date(2026, 0, 1);
    const d1 = new Date(2026, 0, 31);
    const scale = createTimeScale([d0, d1], [0, 300]);
    expect(scale(d0)).toBe(0);
    expect(scale(d1)).toBe(300);
    const ticks = scale.ticks(4);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks[0]!.getTime()).toBeGreaterThanOrEqual(d0.getTime());
    expect(ticks.at(-1)!.getTime()).toBeLessThanOrEqual(d1.getTime());
  });

  it("builds monotone, linear, and step paths while splitting null gaps", () => {
    const points = [
      { x: 0, y: 100 },
      { x: 50, y: 40 },
      { x: 100, y: 60 },
      { x: 150, y: null },
      { x: 200, y: 20 },
      { x: 250, y: 80 },
    ];
    const monotone = buildLinePath(points, "monotone");
    expect(monotone).toContain("C");
    expect(monotone.match(/M/gu)?.length).toBe(2);

    const linear = buildLinePath(points, "linear");
    expect(linear).toBe("M0,100L50,40L100,60M200,20L250,80");

    const step = buildLinePath(points, "step");
    expect(step).toContain("H50V40");

    const area = buildAreaPath(points, 120, "linear");
    expect(area.match(/Z/gu)?.length).toBe(2);
  });

  it("builds arc paths, radial bounds, and rounded sparkline bar segments", () => {
    const donut = arcPath({ inner: 40, outer: 80, start: 0, end: Math.PI / 2, pad: 0.02 });
    expect(donut.startsWith("M")).toBe(true);
    expect(donut.endsWith("Z")).toBe(true);

    const fullRing = arcPath({ inner: 30, outer: 60, start: 0, end: Math.PI * 2 });
    expect(fullRing).toContain("A60,60");
    expect(fullRing).toContain("A30,30");

    const bounds = arcBounds(-Math.PI * 0.7, Math.PI * 0.7, 0.35);
    const frame = fitArc(300, 180, bounds, 1.05);
    expect(frame.radius).toBeGreaterThan(0);

    const bar = sparklineBarSegment(20, 8, 10, 40, 2);
    expect(bar.startsWith("M16,40")).toBe(true);
    expect(bar.endsWith("Z")).toBe(true);
  });

  it("computes Sankey multi-column layout and cubic ribbon links", () => {
    const layout = computeSankeyLayout({
      nodes: [
        { id: "organic", label: "Organic" },
        { id: "paid", label: "Paid" },
        { id: "signup", label: "Signup" },
        { id: "pro", label: "Pro" },
      ],
      links: [
        { source: "organic", target: "signup", value: 80 },
        { source: "paid", target: "signup", value: 40 },
        { source: "signup", target: "pro", value: 60 },
      ],
      width: 400,
      height: 200,
    });
    expect(layout.nodes).toHaveLength(4);
    expect(layout.links).toHaveLength(3);
    const signup = layout.nodes.find((n) => n.id === "signup")!;
    const pro = layout.nodes.find((n) => n.id === "pro")!;
    expect(signup.column).toBe(1);
    expect(pro.column).toBe(2);
    expect(pro.x0).toBeGreaterThan(signup.x1);
    expect(layout.links[0]!.d).toContain("C");
  });

  it("computes Sunburst hierarchical partition arcs summing to 2π", () => {
    const layout = computeSunburstLayout({
      label: "All",
      children: [
        {
          label: "Web",
          children: [
            { label: "React", value: 30 },
            { label: "CSS", value: 20 },
          ],
        },
        { label: "Mobile", value: 50 },
      ],
    });
    expect(layout.total).toBe(100);
    expect(layout.maxDepth).toBe(2);
    expect(layout.arcs).toHaveLength(4);
    const topLevel = layout.arcs.filter((a) => a.depth === 1);
    expect(topLevel[0]!.x0).toBeCloseTo(0, 6);
    expect(topLevel[1]!.x1).toBeCloseTo(Math.PI * 2, 6);
  });

  it("computes X/Y axes, linear regression, nearest index, and CSV formatting", () => {
    const rows = [
      { day: "Mon", rev: 100 },
      { day: "Tue", rev: 200 },
      { day: "Wed", rev: 300 },
    ];
    const xAxis = buildXAxis(rows, "day", 300);
    expect(xAxis.positions).toEqual([0, 150, 300]);
    expect(nearestIndex(xAxis.positions, 140)).toBe(1);
    expect(xPosition(["Mon", "Tue", "Wed"], xAxis.positions, "Tue")).toBe(150);

    const yAxis = buildValueAxis([100, 300], [200, 0], true);
    expect(yAxis.scale.domain()[0]).toBe(0);

    const fit = linearFit([
      { x: 0, y: 10 },
      { x: 1, y: 20 },
      { x: 2, y: 30 },
    ]);
    expect(fit?.slope).toBeCloseTo(10, 6);
    expect(fit?.intercept).toBeCloseTo(10, 6);

    expect(chartRowsToCsv(["Name", "Note"], [["A, B", 'He said "hi"']])).toBe(
      'Name,Note\n"A, B","He said ""hi"""',
    );
    expect(chartFrameToCsv(rows, "day", "Day", [{ key: "rev", label: "Revenue" }])).toBe(
      "Day,Revenue\nMon,100\nTue,200\nWed,300",
    );
  });
});

describe("parseChatChart (OpenBot tabular chart DSL)", () => {
  it("parses line/bar/pie/sankey/gauge/candlestick/gantt DSL specs", () => {
    const bar = parseChatChart(
      [
        "type: bar",
        "title: Q4 Revenue",
        "unit: USD",
        "stacked: true",
        "Month,Web,Mobile",
        'Oct,"$12,400","$5,200"',
        'Nov,"$15,000","$6,100"',
      ].join("\n"),
    );
    expect(bar).toEqual({
      type: "bar",
      title: "Q4 Revenue",
      unit: "USD",
      stacked: true,
      horizontal: false,
      columns: ["Month", "Web", "Mobile"],
      rows: [
        ["Oct", 12400, 5200],
        ["Nov", 15000, 6100],
      ],
    });

    const donut = parseChatChart("Label,Share\nChrome,62%\nSafari,24%\nFirefox,14%", "donut");
    expect(donut?.type).toBe("pie");
    expect(donut?.rows).toEqual([
      ["Chrome", 62],
      ["Safari", 24],
      ["Firefox", 14],
    ]);
    expect(canonicalChatChartSource("type: doughnut\nA,B\nx,1")).toBe("type: pie\nA,B\nx,1");

    const gauge = parseChatChart("type: gauge\nCPU Usage,Max\n72,100");
    expect(gauge?.type).toBe("gauge");
    expect(gauge?.rows).toEqual([[72, 100]]);

    const gantt = parseChatChart(
      "type: gantt\nDesign,2026-04-01,2026-04-05,Product\nBuild,2026-04-06,2026-04-14,Eng",
    );
    expect(gantt?.type).toBe("gantt");
    expect(gantt?.rows).toHaveLength(2);
    expect(normalizeChatChartDate("2026-04-01 09:30")).toBe("2026-04-01T09:30");
  });

  it("rejects unknown chart types and invalid radar row counts without fallback", () => {
    expect(parseChatChart("type: unknown-viz\nA,B\nx,1")).toBeNull();
    expect(parseChatChart("type: radar\nAxis,Score\nSpeed,80\nQuality,90")).toBeNull();
  });
});

describe("gantt-math", () => {
  it("computes rows, progress split, extent, and elbow dependency geometry", () => {
    const today = ganttStartOfDay(new Date(2026, 3, 1));
    const rows = ganttRows(
      [
        { id: "a", name: "Spec", start: "2026-04-01", end: "2026-04-03", progress: 0.5 },
        { id: "b", name: "Impl", start: "2026-04-04", end: "2026-04-08", dependencies: ["a"] },
      ],
      today,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.from).toBe(0);
    expect(rows[0]!.to).toBe(3);
    expect(rows[0]!.segments[0]!.progress).toBeCloseTo(0.5, 5);
    expect(rows[1]!.dependencies).toEqual([{ id: "a", type: "FS" }]);

    const extent = ganttExtent(rows, []);
    expect(extent).toEqual({ start: 0, end: 8 });

    const geom = ganttLinkGeometry({ x0: 60, y0: 20, x1: 120, y1: 52, type: "FS" }, 32, 9);
    expect(geom.d.startsWith("M60,20")).toBe(true);
    expect(geom.arrow.endsWith("Z")).toBe(true);
    expect(geom.length).toBeGreaterThan(0);
  });
});
