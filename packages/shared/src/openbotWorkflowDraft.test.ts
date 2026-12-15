import { expect, it } from "vite-plus/test";
import {
  addWorkflowStep,
  deleteWorkflowStep,
  editWorkflow,
  redoWorkflow,
  undoWorkflow,
  workflowDraft,
  workflowRows,
} from "./openbotWorkflowDraft.ts";
import { newWorkflowNode, workflowGraphProblem } from "./openbotWorkflows.ts";

it("keeps a condition's selected branch and text input when a mobile edit removes a step or rolls back", () => {
  let id = 0;
  const uuid = () => String(++id);
  const initial = workflowDraft({
    revision: 7,
    graph: { nodes: [newWorkflowNode("trigger", "start", { x: 0, y: 0 })], edges: [], strokes: [] },
  });
  const input = addWorkflowStep(initial.graph, "prompt", null, uuid)!;
  const check = addWorkflowStep(input.graph, "condition", null, uuid)!;
  const review = addWorkflowStep(
    check.graph,
    "approval",
    { kind: "after", nodeId: check.id, branch: "yes" },
    uuid,
  )!;
  const publish = addWorkflowStep(
    review.graph,
    "output",
    { kind: "after", nodeId: review.id },
    uuid,
  )!;
  const rejected = addWorkflowStep(
    publish.graph,
    "output",
    { kind: "after", nodeId: check.id, branch: "no" },
    uuid,
  )!;
  const before = editWorkflow(initial, rejected.graph);
  const approval = before.graph.nodes.find((node) => node.id == review.id)!;
  const edited = editWorkflow(before, deleteWorkflowStep(before.graph, approval));
  expect(workflowGraphProblem(edited.graph)).toBeNull();
  expect(edited.graph.edges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ from: "start", to: check.id }),
      expect.objectContaining({ from: input.id, to: check.id }),
      expect.objectContaining({ from: check.id, to: publish.id, branch: "yes" }),
      expect.objectContaining({ from: check.id, to: rejected.id, branch: "no" }),
    ]),
  );
  expect(
    workflowRows(edited.graph, true)
      .filter((row) => row.type == "path")
      .map((row) => row.branch),
  ).toEqual(["yes", "no"]);
  expect(edited.baseRevision).toBe(7);
  const undone = undoWorkflow(edited);
  expect(undone.graph).toEqual(rejected.graph);
  expect(redoWorkflow(undone).graph).toEqual(edited.graph);
  const reloaded = workflowDraft({ revision: 8, graph: check.graph });
  expect(undoWorkflow(reloaded)).toBe(reloaded);
});
