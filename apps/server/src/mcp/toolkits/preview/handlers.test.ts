import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId } from "@t3tools/contracts/preview";
import {
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  type PreviewAutomationRequest,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { createPendingAttachmentId } from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import { claimPreviewRecording, layerStandard, runSandboxedBrowserScript } from "./handlers.ts";
import { PreviewStandardToolkit } from "./tools.ts";

const withPreviewScope = Function.flow(
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
  }),
  Effect.provide(
    Layer.mergeAll(PreviewAutomationBroker.layer, liveThreadsLayer).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

it.effect("preview_open navigates the opened tab to a dev server in one tool call", () =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const tabId = PreviewTabId.make("opened-tab");
    const target = {
      kind: "environment-port" as const,
      port: 3000,
      path: "/settings?tab=account",
    };
    const requests: PreviewAutomationRequest[] = [];
    const status = {
      available: true,
      visible: false,
      tabId,
      url: "http://localhost:3000/settings?tab=account",
      title: "Settings",
      loading: false,
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
      supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: event.request.operation === "open" ? { ...status, url: "about:blank" } : status,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const results = yield* toolkit
      .handle("preview_open", {
        url: "http://localhost:3000",
        target,
        open: false,
        reuseExistingTab: false,
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(results.at(-1)?.result).toEqual(status);
    expect(requests.map(({ operation, input }) => ({ operation, input }))).toEqual([
      { operation: "open", input: { open: false, show: false, reuseExistingTab: false } },
      { operation: "navigate", input: { target } },
    ]);
    expect(requests[1]?.tabId).toBe(tabId);
    expect(requests[1]?.tabIdExplicit).toBe(true);
  }).pipe(withPreviewScope),
);

it.effect(
  "preview_act supports set_checked and preview_set_environment configures viewport, colorScheme, and reducedMotion",
  () =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const connected = yield* Deferred.make<void>();
      const tabId = PreviewTabId.make("env-tab");
      const requests: PreviewAutomationRequest[] = [];
      const events = yield* broker.connect({
        clientId: "client-1",
        environmentId: scope.environmentId,
        supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
      });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Deferred.succeed(connected, undefined);
        requests.push(event.request);
        if (event.request.operation === "resize") {
          return broker.respond({
            clientId: "client-1",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: {
              tabId,
              setting: { _tag: "freeform", width: 390, height: 844 },
              viewport: { width: 390, height: 844 },
            },
          });
        }
        if (event.request.operation === "setColorScheme") {
          return broker.respond({
            clientId: "client-1",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: { tabId, colorScheme: "dark", reducedMotion: true },
          });
        }
        return broker.respond({
          clientId: "client-1",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result:
            event.request.operation === "status"
              ? {
                  available: true,
                  visible: false,
                  tabId,
                  url: "https://example.test",
                  title: "Ex",
                  loading: false,
                }
              : {},
        });
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(connected);
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
      );

      const checkedOut = yield* toolkit
        .handle("preview_act", {
          tabId,
          action: "set_checked",
          selector: "#agree",
          checked: true,
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(checkedOut.at(-1)?.isFailure).toBe(false);
      expect(requests.some((r) => r.operation === "setChecked")).toBe(true);

      const envOut = yield* toolkit
        .handle("preview_set_environment", {
          tabId,
          preset: "mobile",
          colorScheme: "dark",
          reducedMotion: true,
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(envOut.at(-1)?.isFailure).toBe(false);
      expect(envOut.at(-1)?.result).toMatchObject({
        tabId,
        preset: "mobile",
        colorScheme: "dark",
        reducedMotion: true,
      });
      expect(
        requests.some(
          (r) =>
            r.operation === "resize" &&
            (r.input as { width?: number; height?: number }).width === 390 &&
            (r.input as { width?: number; height?: number }).height === 844,
        ),
      ).toBe(true);
      expect(
        requests.some(
          (r) =>
            r.operation === "setColorScheme" &&
            (r.input as { reducedMotion?: boolean }).reducedMotion === true,
        ),
      ).toBe(true);

      // Calling preview_set_environment with only reducedMotion must NOT send colorScheme: "system".
      requests.length = 0;
      const motionOnlyOut = yield* toolkit
        .handle("preview_set_environment", {
          tabId,
          reducedMotion: true,
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(motionOnlyOut.at(-1)?.isFailure).toBe(false);
      const motionReq = requests.find((r) => r.operation === "setColorScheme");
      expect(motionReq).toBeDefined();
      const motionInput = motionReq?.input as
        | { colorScheme?: string; reducedMotion?: boolean }
        | undefined;
      expect(motionInput?.colorScheme).toBeUndefined();
      expect(motionInput?.reducedMotion).toBe(true);
      const motionResult = motionOnlyOut.at(-1)?.result as { colorScheme?: string } | undefined;
      expect(motionResult?.colorScheme).toBeUndefined();
    }).pipe(withPreviewScope),
);

describe("claimPreviewRecording", () => {
  it.effect("overlapping and repeated claims return the same retained recording", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 6,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const claim = claimPreviewRecording(ThreadId.make("thread-1"), response);
      const [first, second] = yield* Effect.all([claim, claim], { concurrency: "unbounded" });
      expect(first).toEqual(second);
      expect(yield* claim).toEqual(first);
      expect(yield* fileSystem.readFileString(first.path)).toBe("video!");
      expect(yield* fileSystem.exists(pendingPath)).toBe(false);
      const wrongThread = yield* claimPreviewRecording(ThreadId.make("thread-2"), response).pipe(
        Effect.result,
      );
      expect(wrongThread._tag).toBe("Failure");
      const wrongPath = yield* claimPreviewRecording(ThreadId.make("thread-1"), {
        ...response,
        uploadedAttachmentId: `../${uploadedAttachmentId}`,
      }).pipe(Effect.result);
      expect(wrongPath._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("rejects an incomplete uploaded recording and keeps the pending file", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 5,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const failure = yield* claimPreviewRecording(ThreadId.make("thread-1"), response).pipe(
        Effect.flip,
      );
      expect(failure._tag).toBe("PreviewAutomationRecordingTransferError");
      expect(yield* fileSystem.exists(pendingPath)).toBe(true);
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect(
    "runs sandboxed JS browser scripts, blocks VM escapes, and enforces step & timeout limits",
    () =>
      Effect.promise(async () => {
        const seenSteps: Array<Record<string, unknown>> = [];
        const okResult = await runSandboxedBrowserScript({
          script: `
            await navigate("https://example.test/search");
            await type("#q", "effect-ts");
            await click(role("button", "Search"));
            log("searched", { query: "effect-ts" });
            const count = await evaluate(() => 3);
            return { count };
          `,
          executeStep: async (step) => {
            seenSteps.push(step);
            if (step.action === "evaluate") return 3;
            return { ok: true };
          },
        });
        expect(okResult.ok).toBe(true);
        expect(okResult.status).toBe("completed");
        expect(okResult.completedSteps).toBe(4);
        expect(okResult.value).toEqual({ count: 3 });
        expect(okResult.log).toEqual(['searched {"query":"effect-ts"}']);
        expect(seenSteps.map((s) => s.action)).toEqual(["navigate", "type", "click", "evaluate"]);

        // Blocks process/require access and codeGeneration escapes
        const escapeResult = await runSandboxedBrowserScript({
          script: `
            const hasProcess = typeof process !== "undefined";
            const hasRequire = typeof require !== "undefined";
            let evalBlocked = false;
            try {
              ({}).constructor.constructor("return 1")();
            } catch {
              evalBlocked = true;
            }
            return { hasProcess, hasRequire, evalBlocked };
          `,
          executeStep: async () => undefined,
        });
        expect(escapeResult.ok).toBe(true);
        expect(escapeResult.value).toEqual({
          hasProcess: false,
          hasRequire: false,
          evalBlocked: true,
        });

        // Enforces maxSteps limit
        const limitResult = await runSandboxedBrowserScript({
          script: `
            for (let i = 0; i < 5; i += 1) {
              await click("#next");
            }
          `,
          maxSteps: 2,
          executeStep: async () => undefined,
        });
        expect(limitResult.ok).toBe(false);
        expect(limitResult.status).toBe("step_limit");
        expect(limitResult.completedSteps).toBe(2);

        // Enforces timeout on sync infinite loops
        const timeoutResult = await runSandboxedBrowserScript({
          script: `while (true) {}`,
          timeoutMs: 1_000,
          executeStep: async () => undefined,
        });
        expect(timeoutResult.ok).toBe(false);
        expect(timeoutResult.status).toBe("timeout");
      }),
  );

  it.effect(
    "preview_run_script enforces secret lockout in JS script mode while preserving declarative steps",
    () =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const connected = yield* Deferred.make<void>();
        const tabId = PreviewTabId.make("tab-secret");
        const events = yield* broker.connect({
          clientId: "client-1",
          environmentId: scope.environmentId,
          supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
        });
        yield* Stream.runForEach(events, (event) => {
          if (event.type === "connected") return Deferred.succeed(connected, undefined);
          return broker.respond({
            clientId: "client-1",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result:
              event.request.operation === "status"
                ? {
                    available: true,
                    visible: false,
                    tabId,
                    url: "https://login.example.test",
                    title: "Login",
                    loading: false,
                  }
                : {},
          });
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(connected);

        const toolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
        );

        const lockedOutcome = yield* toolkit
          .handle("preview_run_script", {
            tabId,
            script: `return await evaluate(() => document.title);`,
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.result);
        expect(lockedOutcome._tag).toBe("Failure");

        // Declarative steps continue working cleanly
        const stepsResults = yield* toolkit
          .handle("preview_run_script", {
            tabId,
            steps: [{ action: "click", selector: "#submit" }],
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const finalStepResult = stepsResults.at(-1)?.result as {
          readonly ok: boolean;
          readonly completedSteps: number;
          readonly totalSteps: number;
        };
        expect(finalStepResult.ok).toBe(true);
        expect(finalStepResult.completedSteps).toBe(1);
        expect(finalStepResult.totalSteps).toBe(1);
      }).pipe(
        Effect.provideService(ServerBrowser.ServerBrowser, {
          isTabSecretLocked: () => Effect.succeed(true),
        } as unknown as ServerBrowser.ServerBrowser["Service"]),
        withPreviewScope,
      ),
  );
});
