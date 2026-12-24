import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

const cleanupPromptSentBy = (options?: { readonly enforcesOutputSchema?: boolean }) => {
  let prompt = "";
  const textGeneration = fromRunner(
    "test",
    (request) => {
      prompt = request.prompt;
      return decodeJsonReply(request, "test", '{"transcription":"Hello world."}');
    },
    options,
  );
  return textGeneration
    .generateTranscriptionPostProcessing({
      cwd: "/",
      prompt: "Clean up the transcript.",
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    })
    .pipe(
      Effect.map(() => prompt),
      Effect.runPromise,
    );
};

describe("generateTranscriptionPostProcessing", () => {
  it("asks prompt-only runners for the JSON reply they decode", async () => {
    expect(await cleanupPromptSentBy()).toContain(
      'Return only a JSON object with a single "transcription"',
    );
  });

  it("does not ask for JSON when the runner enforces the output schema", async () => {
    expect(await cleanupPromptSentBy({ enforcesOutputSchema: true })).toBe(
      "Clean up the transcript.",
    );
  });

  it("tolerates direct JSON objects and plain text replies from non-schema runners", async () => {
    const decode = async (reply: string) => {
      const textGeneration = fromRunner("acp-test", (request) =>
        decodeJsonReply(request, "ACP agent", reply),
      );
      return await textGeneration
        .generateTranscriptionPostProcessing({
          cwd: "/",
          prompt: "Build a workflow graph.",
          modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
        })
        .pipe(Effect.runPromise);
    };

    const directJson = await decode(
      '{"reply":"Added triage branch","graph":{"nodes":[],"edges":[]}}',
    );
    expect(JSON.parse(directJson.transcription)).toEqual({
      reply: "Added triage branch",
      graph: { nodes: [], edges: [] },
    });

    const nestedObj = await decode('{"transcription":{"reply":"Nested","graph":{"nodes":[]}}}');
    expect(JSON.parse(nestedObj.transcription)).toEqual({
      reply: "Nested",
      graph: { nodes: [] },
    });

    const plainText = await decode("Updated the workflow directly.");
    expect(plainText.transcription).toBe("Updated the workflow directly.");
  });
});
