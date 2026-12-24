import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import { descriptorOf } from "../../../peer/PeerLinks.testkit.ts";
import { makeBrowserTakeovers } from "../../../preview/BrowserTakeovers.ts";
import * as DesktopBrowserChannel from "../../../preview/DesktopBrowserChannel.ts";
import * as Preview from "../../../preview/Manager.ts";
import * as PreviewAgentActivity from "../../../preview/PreviewAgentActivity.ts";
import * as PreviewBrowser from "../../../preview/PreviewBrowser.ts";
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as PreviewControlsHandlers from "./handlers.ts";
import { PreviewControlsToolkit } from "./tools.ts";

it.effect("list and close require the preview capability before closing a tab", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("preview-controls-thread");
    const makeScope = (
      capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
    ): McpInvocationContext.McpInvocationScope => ({
      environmentId: EnvironmentId.make("preview-controls-environment"),
      requestNamespace: "preview-controls-provider-session",
      thread: {
        threadId,
        providerSessionId: "preview-controls-provider-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(capabilities),
      issuedAt: 0,
    });
    const layerInfra = Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-controls-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
      NodeServices.layer,
      NodeCrypto.layer,
      FetchHttpClient.layer,
    );
    const manager = yield* Preview.make.pipe(Effect.provide(layerInfra));
    const tab = yield* manager.open({ threadId, url: "http://localhost:3000" });
    const previewScope = makeScope(["preview"]);
    const takeovers = yield* makeBrowserTakeovers(({ owner, tabId }) =>
      tabId === tab.tabId &&
      previewScope.thread &&
      owner ===
        PreviewAutomationBroker.hostAssignmentKey({ ...previewScope, thread: previewScope.thread })
        ? { origin: "https://example.org", release: async () => {} }
        : null,
    ).pipe(Effect.provide(NodeCrypto.layer));
    const environmentId = EnvironmentId.make("preview-controls-environment");
    const environmentDescriptor = descriptorOf(environmentId, "Preview controls test");
    const layerPreviewDeps = Layer.mergeAll(
      PreviewAutomationBroker.layer,
      Layer.succeed(Preview.PreviewManager, manager),
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(environmentId),
        getDescriptor: Effect.succeed(environmentDescriptor),
      }),
      PreviewBrowser.layer,
      DesktopBrowserChannel.layer,
      PreviewAgentActivity.layer,
    ).pipe(Layer.provideMerge(layerInfra));
    const layerBase = Layer.mergeAll(
      Layer.effect(
        ServerBrowser.ServerBrowser,
        Effect.map(ServerBrowser.ServerBrowser, (real) =>
          ServerBrowser.ServerBrowser.of({
            ...real,
            requestTakeover: takeovers.request,
            takeoverPending: (id) => Effect.sync(() => takeovers.blocks(id)),
          }),
        ),
      ).pipe(Layer.provide(ServerBrowser.layer.pipe(Layer.provide(layerPreviewDeps)))),
      layerPreviewDeps,
      McpToolAccessTestkit.liveThreadsLayer,
    );
    const toolkit = yield* PreviewControlsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(PreviewControlsHandlers.layer).pipe(
          Layer.provide(layerBase),
        ),
      ),
    );
    const call = <Name extends keyof typeof PreviewControlsToolkit.tools>(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
      capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((parts) => parts.at(-1)?.result),
        Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope(capabilities)),
        Effect.provide(layerBase),
      );

    for (const result of [
      yield* call("t3_preview_list", {}, []),
      yield* call("t3_preview_close", { tabId: tab.tabId }, []),
      yield* call("request_takeover", { tabId: tab.tabId, reason: "sign-in-blocked" }, []),
    ]) {
      expect(result).toMatchObject({
        _tag: "PreviewAutomationUnavailableError",
        capability: "preview",
        threadId,
      });
    }
    expect((yield* manager.list({ threadId })).sessions).toEqual([tab]);

    expect(yield* call("t3_preview_list", {}, ["preview"])).toMatchObject({
      sessions: [tab],
      nextCursor: null,
    });

    const request = call("request_takeover", { tabId: tab.tabId, reason: "sign-in-blocked" }, [
      "preview",
    ]);
    const pendingCall = yield* request.pipe(Effect.forkScoped);
    const card = yield* takeovers.requests.pipe(
      Stream.filter((cards) => cards.length > 0),
      Stream.runHead,
      Effect.map((value) => Option.getOrThrow(value)[0]!),
    );
    expect(card).toMatchObject({
      threadId,
      tabId: tab.tabId,
      reason: "sign-in-blocked",
      origin: "https://example.org",
    });
    expect(takeovers.blocks(threadId)).toBe(true);
    expect(
      yield* Effect.flip(takeovers.respond({ ...card, requestId: "stale", decision: "complete" })),
    ).toMatchObject({ _tag: "PreviewSessionLookupError" });
    expect(yield* call("t3_preview_list", {}, ["preview"])).toMatchObject({
      _tag: "OrchestratorMcpFailure",
    });
    yield* takeovers.respond({ ...card, decision: "complete" });
    expect(yield* Fiber.join(pendingCall)).toEqual({ decision: "complete" });
    expect(takeovers.blocks(threadId)).toBe(false);

    const second = yield* request.pipe(Effect.forkScoped);
    yield* takeovers.requests.pipe(
      Stream.filter((cards) => cards.length > 0),
      Stream.runHead,
    );
    yield* takeovers.close({ threadId, tabId: tab.tabId });
    expect(yield* Fiber.join(second)).toEqual({ decision: "cancel" });
    expect(takeovers.blocks(threadId)).toBe(false);

    expect(yield* call("t3_preview_close", { tabId: tab.tabId }, ["preview"])).toEqual({});
    expect((yield* manager.list({ threadId })).sessions).toEqual([]);
  }),
);
