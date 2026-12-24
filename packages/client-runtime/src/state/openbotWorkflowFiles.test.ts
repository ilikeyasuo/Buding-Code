import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotWorkflowAction } from "@t3tools/contracts/openbotWorkflows";
import { encodeWorkflowFile } from "@t3tools/shared/openbotWorkflows";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import {
  exportWorkflowFile,
  importWorkflowFile,
  readWorkflowFile,
  workflowReferences,
} from "./openbotWorkflowFiles.ts";

describe("portable workflow files", () => {
  it("moves bytes and references to another host, retrying a paused import without duplicating assets", async () => {
    const bytes = Uint8Array.of(0, 255, 128, 1);
    const source = encodeWorkflowFile({
      title: "封面",
      appVersion: "1.0.0",
      timezone: "Asia/Shanghai",
      graph: {
        nodes: [
          {
            id: "picture",
            kind: "asset",
            at: { x: 0, y: 0 },
            fields: { fileId: "old-picture", file: "cover.png" },
          },
          {
            id: "review",
            kind: "agent",
            at: { x: 1, y: 0 },
            fields: { agentId: "old-agent", task: "Review" },
          },
          {
            id: "post",
            kind: "output",
            at: { x: 2, y: 0 },
            fields: { target: "chat-channel", channelId: "old-channel" },
          },
        ],
        edges: [],
        strokes: [],
      },
      agents: new Map([["old-agent", { name: "Reviewer" }]]),
      channels: new Map([["old-channel", { name: "Design" }]]),
      assets: new Map([
        ["old-picture", { name: "cover.png", type: "image/png", size: bytes.length }],
      ]),
      hasSecret: () => false,
    });
    if (!source.ok) throw new Error(source.problem.kind);
    const shared = await exportWorkflowFile(
      { _tag: "export", assets: source.assets, text: JSON.stringify(source.file), problem: null },
      async (id) => (id == "old-picture" ? bytes : null),
      mSource,
    );
    expect(shared.name).toBe("封面.openbot-workflow.json");
    const text = new TextDecoder().decode(shared.bytes);
    expect(text).not.toContain("old-");
    const file = readWorkflowFile(text, mSource);
    const candidates = {
      agent: [
        { id: "other", name: "Reviewer" },
        { id: "bot", name: "Reviewer" },
      ],
      channel: [{ id: "new-channel", name: "Design" }],
    };
    const automatic = workflowReferences(file, candidates, new Map());
    expect([...automatic.values()]).toEqual(["new-channel"]);
    const agent = Object.keys(file.references).find((key) => file.references[key]?.kind == "agent");
    if (!agent) throw new Error("Missing bot reference");
    const references = workflowReferences(file, candidates, new Map([[agent, "bot"]]));
    const actions: OpenBotWorkflowAction[] = [];
    const uploads: unknown[] = [];
    const options = {
      environmentId: EnvironmentId.make("destination"),
      registry: AtomRegistry.make(),
      createUploadUrl: {
        label: "mint",
        run: () =>
          Effect.succeed({ attachmentId: "pending", relativeUrl: "/upload", expiresAt: 1 }),
      },
      remove: { label: "remove", run: () => Effect.void },
      resolveUploadUrl: (path) => "https://destination.test" + path,
      request: async (_url, init) => {
        uploads.push(init?.body);
        return new Response();
      },
      act: async (input) => {
        actions.push(input);
        if (input._tag == "file")
          return {
            _tag: "file",
            result: { _tag: "asset", id: "kept", name: "cover.png", mimeType: "image/png" },
          };
        return actions.length == 2 ? null : { _tag: "created", workflowId: "copy" };
      },
      file,
      references,
      uploaded: new Map(),
      m: mSource,
    } satisfies Parameters<typeof importWorkflowFile>[0];
    expect(await importWorkflowFile(options)).toBeNull();
    expect(await importWorkflowFile(options)).toBe("copy");
    expect(uploads).toEqual([bytes]);
    expect(actions.at(-1)).toMatchObject({
      _tag: "create",
      paused: true,
      title: "封面",
      graph: {
        nodes: [
          { fields: { fileId: "kept" } },
          { fields: { agentId: "bot" } },
          { fields: { channelId: "new-channel" } },
        ],
      },
    });
  });

  it("surfaces a blocked export before downloading any assets", async () => {
    await expect(
      exportWorkflowFile(
        {
          _tag: "export",
          assets: [{ key: "image", fileId: "image", node: "1", step: "Image" }],
          text: null,
          problem: { kind: "secret", fields: [{ node: "2", step: "Review", field: "task" }] },
        },
        async () => {
          throw new Error("Unexpected download");
        },
        mSource,
      ),
    ).rejects.toThrow("Review · task");
  });
});
