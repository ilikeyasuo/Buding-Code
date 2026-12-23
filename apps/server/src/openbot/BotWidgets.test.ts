import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { makeBotWidgets, makePlaywrightWidgetPreviewCapture } from "./BotWidgets.ts";

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8m0AAAAASUVORK5CYII=";

const sampleDesign = () => ({
  background: { light: "#FFFFFF", dark: "#111827" },
  families: {
    small: {
      type: "vstack",
      children: [{ type: "text", text: "{metric}", style: "title", color: "primary" }],
    },
    medium: {
      type: "vstack",
      children: [{ type: "text", text: "{metric}", style: "title", color: "primary" }],
    },
    large: {
      type: "vstack",
      children: [{ type: "text", text: "{metric}", style: "title", color: "primary" }],
    },
    extraLarge: {
      type: "vstack",
      children: [{ type: "text", text: "{metric}", style: "title", color: "primary" }],
    },
  },
  values: { metric: "42" },
});

describe("BotWidgets", () => {
  it.effect(
    "creates, updates, renames, reads pictures, refreshes, and removes custom widgets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-widgets-" });
          let changedCount = 0;

          const widgets = yield* makeBotWidgets({
            stateDir,
            runCommand: async () => '{"values":{"metric":"99"}}',
            changed: () => {
              changedCount += 1;
            },
          });

          try {
            expect(widgets.snapshot().widgets).toEqual([]);

            const created = yield* widgets.action({
              _tag: "create",
              agentId: "bot-alpha",
              threadId: "thread-1",
              name: "Daily Revenue",
              accent: "blue",
              body: {
                layout: "number",
                value: "$1,240",
                caption: "Today",
                trend: { points: [800, 950, 1240], labels: ["Mon", "Tue", "Wed"] },
              },
            });
            expect(created._tag).toBe("widget");
            if (created._tag !== "widget") return;

            const widgetId = created.widget.id;
            expect(created.snapshot.widgets).toHaveLength(1);
            expect(changedCount).toBeGreaterThan(0);

            const renamed = yield* widgets.action({
              _tag: "rename",
              widgetId,
              name: "Revenue",
            });
            expect(renamed._tag).toBe("snapshot");
            expect(widgets.snapshot().widgets[0]?.name).toBe("Revenue");

            const updated = yield* widgets.action({
              _tag: "update",
              widgetId,
              accent: "green",
              body: {
                layout: "design",
                design: sampleDesign(),
              },
              pictures: [
                {
                  key: "hero",
                  type: "image/png",
                  dataBase64: ONE_PIXEL_PNG_BASE64,
                },
              ],
              refresh: {
                source: "command",
                command: "echo refreshed",
                everyMinutes: 60,
                on: true,
              },
            });
            expect(updated._tag).toBe("widget");

            const picture = yield* widgets.action({
              _tag: "readPicture",
              widgetId,
              key: "hero",
            });
            expect(picture._tag).toBe("picture");
            if (picture._tag === "picture") {
              expect(picture.picture?.key).toBe("hero");
              expect(picture.picture?.type).toBe("image/png");
              expect(picture.picture?.data).toBe(ONE_PIXEL_PNG_BASE64);
            }

            const refreshed = yield* widgets.action({
              _tag: "refresh",
              widgetId,
            });
            expect(refreshed._tag).toBe("refreshed");
            if (refreshed._tag === "refreshed") {
              expect(refreshed.result._tag).toBe("refreshed");
              if (refreshed.result._tag === "refreshed") {
                expect(refreshed.result.widget.body.layout).toBe("design");
                if (refreshed.result.widget.body.layout === "design") {
                  expect(refreshed.result.widget.body.design.values?.metric).toBe("99");
                }
              }
            }

            const removed = yield* widgets.action({ _tag: "remove", widgetId });
            expect(removed._tag).toBe("snapshot");
            if (removed._tag === "snapshot") {
              expect(removed.snapshot.widgets).toHaveLength(0);
            }
          } finally {
            yield* widgets.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("runs the home_screen_widget agent tool and persists across reloads", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-widgets-tool-" });
        const saved: string[] = [];

        const widgets = yield* makeBotWidgets({ stateDir });
        try {
          const created = yield* widgets.runTool(
            {
              action: "create",
              name: "Sprint Goal",
              accent: "purple",
              layout: "progress",
              value: 7,
              max: 10,
              caption: "Tasks done",
            },
            {
              agentId: "bot-alpha",
              threadId: "thread-2",
              onSaved: (kind, widget) => {
                saved.push(`${kind}:${widget.id}`);
              },
            },
          );
          expect(created.success).toBe(true);
          expect(saved).toHaveLength(1);
          expect(saved[0]?.startsWith("created:")).toBe(true);

          const listed = yield* widgets.runTool(
            { action: "list" },
            { agentId: "bot-alpha", threadId: "thread-2" },
          );
          expect(listed.success).toBe(true);

          const invalid = yield* widgets.runTool(
            { action: "invalid" },
            { agentId: "bot-alpha", threadId: "thread-2" },
          );
          expect(invalid.success).toBe(false);
        } finally {
          yield* widgets.close();
        }

        const reloaded = yield* makeBotWidgets({ stateDir });
        try {
          expect(reloaded.snapshot().widgets).toHaveLength(1);
          expect(reloaded.snapshot().widgets[0]?.name).toBe("Sprint Goal");
        } finally {
          yield* reloaded.close();
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "fails cleanly when capture is unbound, supports bindCapture/bindHtmlPreviewCapture/Playwright capture, and removes agent widgets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-widgets-cap-" });
          const widgets = yield* makeBotWidgets({ stateDir });
          try {
            // Without a capture backend, preview reports cleanly instead of returning a wireframe PNG.
            const unbound = yield* widgets.runTool(
              { action: "preview", design: sampleDesign() },
              { agentId: "bot-alpha", threadId: "thread-3" },
            );
            expect(unbound.success).toBe(false);

            // bindHtmlPreviewCapture returns real PNGs on success and fails cleanly on error.
            widgets.bindHtmlPreviewCapture(() => Effect.succeed({ png: ONE_PIXEL_PNG_BASE64 }));
            const htmlPreview = yield* widgets.runTool(
              { action: "preview", design: sampleDesign() },
              { agentId: "bot-alpha", threadId: "thread-3" },
            );
            expect(htmlPreview.success).toBe(true);
            const imageItems = htmlPreview.contentItems.filter(
              (item) => item.type === "inputImage",
            );
            expect(imageItems).toHaveLength(2);
            for (const item of imageItems) {
              if (item.type === "inputImage") {
                expect(item.imageUrl).toBe(`data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`);
              }
            }

            widgets.bindHtmlPreviewCapture(() =>
              Effect.fail({ message: "headless browser unavailable" }),
            );
            const failedHtmlPreview = yield* widgets.runTool(
              { action: "preview", design: sampleDesign() },
              { agentId: "bot-alpha", threadId: "thread-3" },
            );
            expect(failedHtmlPreview.success).toBe(false);

            // makePlaywrightWidgetPreviewCapture renders HTML via Playwright with scripts disabled & network blocked.
            const capturedContexts: Array<{
              colorScheme: string | undefined;
              javaScriptEnabled: boolean | undefined;
              width: number | undefined;
            }> = [];
            let browserClosed = false;
            const playwrightCapture = makePlaywrightWidgetPreviewCapture({
              loadPlaywrightModule: () => ({
                chromium: {
                  launch: async () =>
                    ({
                      newContext: async (opts?: {
                        viewport?: { width: number };
                        colorScheme?: string;
                        javaScriptEnabled?: boolean;
                      }) => {
                        capturedContexts.push({
                          colorScheme: opts?.colorScheme,
                          javaScriptEnabled: opts?.javaScriptEnabled,
                          width: opts?.viewport?.width,
                        });
                        return {
                          newPage: async () => ({
                            route: async () => {},
                            setContent: async () => {},
                            screenshot: async () => Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"),
                          }),
                          close: async () => {},
                        };
                      },
                      close: async () => {
                        browserClosed = true;
                      },
                    }) as never,
                } as never,
              }),
            });
            widgets.bindCapture(playwrightCapture);
            const playwrightPreview = yield* widgets.runTool(
              { action: "preview", design: sampleDesign() },
              { agentId: "bot-alpha", threadId: "thread-3" },
            );
            expect(playwrightPreview.success).toBe(true);
            expect(browserClosed).toBe(true);
            expect(capturedContexts.map((c) => c.colorScheme)).toEqual(["light", "dark"]);
            expect(capturedContexts.every((c) => c.javaScriptEnabled === false)).toBe(true);

            // bindCapture overrides the capture hook cleanly
            const appearances: string[] = [];
            widgets.bindCapture((_html, _width, appearance) =>
              Effect.sync(() => {
                appearances.push(appearance);
                return `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`;
              }),
            );
            const customPreview = yield* widgets.runTool(
              { action: "preview", design: sampleDesign() },
              { agentId: "bot-alpha", threadId: "thread-3" },
            );
            expect(customPreview.success).toBe(true);
            expect(appearances).toEqual(["light", "dark"]);

            // removeAgent removes only that agent's widgets
            yield* widgets.action({
              _tag: "create",
              agentId: "bot-alpha",
              name: "Alpha Metric",
              accent: "blue",
              body: { layout: "number", value: "10" },
            });
            yield* widgets.action({
              _tag: "create",
              agentId: "bot-beta",
              name: "Beta Metric",
              accent: "green",
              body: { layout: "number", value: "20" },
            });
            expect(widgets.snapshot().widgets).toHaveLength(2);

            const remaining = yield* widgets.removeAgent("bot-alpha");
            expect(remaining.widgets).toHaveLength(1);
            expect(remaining.widgets[0]?.agentId).toBe("bot-beta");

            // canRefresh enforces sandboxed workspaceForAgent, fullAccessAllowed, and safeModeActive rules
            let safeMode = false;
            let refreshCommandCount = 0;
            const sandboxedWidgets = yield* makeBotWidgets({
              stateDir,
              fullAccessAllowed: () => true,
              safeModeActive: () => safeMode,
              workspaceForAgent: (agentId) =>
                agentId === "bot-full" ? "/tmp/workspace" : undefined,
              runCommand: async () => {
                refreshCommandCount += 1;
                return "42";
              },
            });
            try {
              expect(sandboxedWidgets.canRefresh("bot-full")).toBe(true);
              expect(sandboxedWidgets.canRefresh("bot-sandboxed")).toBe(false);

              const createdRefreshable = yield* sandboxedWidgets.action({
                _tag: "create",
                agentId: "bot-full",
                name: "Safe Mode Metric",
                accent: "blue",
                body: { layout: "number", value: "0" },
                refresh: { source: "command", command: "echo 42", everyMinutes: 60, on: true },
              });
              expect(createdRefreshable._tag).toBe("widget");
              if (createdRefreshable._tag === "widget") {
                safeMode = true;
                sandboxedWidgets.permissionsChanged();
                expect(sandboxedWidgets.canRefresh("bot-full")).toBe(false);
                const blockedRefresh = yield* sandboxedWidgets.action({
                  _tag: "refresh",
                  widgetId: createdRefreshable.widget.id,
                });
                expect(blockedRefresh._tag).toBe("refreshed");
                if (blockedRefresh._tag === "refreshed") {
                  expect(blockedRefresh.result._tag).toBe("failed");
                }
                expect(refreshCommandCount).toBe(0);
              }
            } finally {
              yield* sandboxedWidgets.close();
            }

            // defaultReadPicture rejects empty files and accepts valid PNGs; onSaved fires via runTool
            const savedWidgetIds: string[] = [];
            const emptyPng = `${stateDir}/empty.png`;
            const validPng = `${stateDir}/valid.png`;
            yield* fs.writeFile(emptyPng, new Uint8Array());
            yield* fs.writeFile(validPng, Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"));
            const pictureDesign = () => ({
              ...sampleDesign(),
              background: { picture: "bg", tone: "dark" as const, dim: 0.5 },
            });
            const checkedWidgets = yield* makeBotWidgets({ stateDir });
            try {
              checkedWidgets.bindCapture(() =>
                Effect.succeed(`data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`),
              );
              const emptyRes = yield* checkedWidgets.runTool(
                {
                  action: "preview",
                  design: pictureDesign(),
                  pictures: { bg: emptyPng },
                },
                { agentId: "bot-alpha", threadId: "thread-empty" },
              );
              expect(emptyRes.success).toBe(false);
              const validPreview = yield* checkedWidgets.runTool(
                {
                  action: "preview",
                  design: pictureDesign(),
                  pictures: { bg: validPng },
                },
                { agentId: "bot-alpha", threadId: "thread-valid" },
              );
              expect(validPreview.success).toBe(true);
              const savedRes = yield* checkedWidgets.runTool(
                {
                  action: "create",
                  name: "Callback Metric",
                  layout: "number",
                  value: "99",
                },
                {
                  agentId: "bot-alpha",
                  threadId: "thread-valid",
                  onSaved: (savedAction) => {
                    savedWidgetIds.push(savedAction);
                  },
                },
              );
              expect(savedRes.success).toBe(true);
              expect(savedWidgetIds).toHaveLength(1);
            } finally {
              yield* checkedWidgets.close();
            }

            // defaultReadPicture confines reads to agent workspace / stateDir and rejects arbitrary host paths
            const outsideDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-widget-outside-" });
            const outsidePng = `${outsideDir}/secret.png`;
            yield* fs.writeFile(outsidePng, Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"));
            const wsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-widget-ws-" });
            const confinedWidgets = yield* makeBotWidgets({
              stateDir,
              workspaceForAgent: (agentId) => (agentId === "bot-alpha" ? wsDir : undefined),
            });
            try {
              confinedWidgets.bindCapture(() =>
                Effect.succeed(`data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`),
              );
              const escapedRes = yield* confinedWidgets.runTool(
                {
                  action: "preview",
                  design: pictureDesign(),
                  pictures: { bg: outsidePng },
                },
                { agentId: "bot-alpha", threadId: "thread-escape" },
              );
              expect(escapedRes.success).toBe(false);

              const noWorkspaceRes = yield* confinedWidgets.runTool(
                {
                  action: "preview",
                  design: pictureDesign(),
                  pictures: { bg: validPng },
                },
                { agentId: "bot-no-ws", threadId: "thread-no-ws" },
              );
              expect(noWorkspaceRes.success).toBe(false);

              // Default mayUse rejects empty ownerIds (no authz inversion bypass)
              const createdForOwner = yield* confinedWidgets.runTool(
                {
                  action: "create",
                  name: "Owner Only",
                  layout: "number",
                  value: "1",
                },
                { agentId: "bot-alpha", threadId: "thread-owner", ownerIds: ["member-1"] },
              );
              expect(createdForOwner.success).toBe(true);
              const unownedList = yield* confinedWidgets.runTool(
                { action: "list" },
                { agentId: "bot-alpha", threadId: "thread-unowned", ownerIds: [] },
              );
              expect(unownedList.success).toBe(true);
              const listedText = unownedList.contentItems[0];
              expect(listedText?.type === "inputText" ? listedText.text : "").not.toContain(
                "Owner Only",
              );
            } finally {
              yield* confinedWidgets.close();
            }
          } finally {
            yield* widgets.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
