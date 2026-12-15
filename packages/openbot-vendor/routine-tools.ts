import { z } from "zod";
import {
  CREATE_WEBHOOK_ROUTINE_TOOL,
  UPDATE_WEBHOOK_ROUTINE_TOOL,
} from "./src/backend/agent/webhook-routine-tool";
import { INPUT_LIMITS } from "./packages/contracts/src/input-limits";
import {
  webhookEventTypeZodSchema,
  webhookFiltersZodSchema,
  ROUTINE_INSTRUCTION_RULE,
  routineCheckScriptUpdateZodSchema,
  routineCheckScriptZodSchema,
  routineInstructionZodSchema,
  routineLimitPolicyZodSchema,
  routineMissedPolicyUpdateZodSchema,
  routineMissedPolicyZodSchema,
  routineRunPlaceZodSchema,
  routineScheduleZodSchema,
} from "./src/backend/routine-tool-schema";

// OpenBot's routine definitions from src/backend/openbot-tools.ts.
export const routineToolDefinitions = [
  {
    name: "list_routines",
    description:
      "List routines for this agent, or for another local agent when agentId is provided. Use this before updating or deleting a routine. routines has the schedule routines; webhookRoutines has the webhook routines with their event type, filters and URL.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
    },
  },
  {
    name: "create_routine",
    description:
      "Create a scheduled routine, one agent's instruction, for this agent or for another local agent when agentId is provided. For several steps in one graph, use edit_workflow. It is active by default. Without a timezone, it uses the timezone of the person whose message this turn answers, or the server timezone when that is unknown. Interval, advanced-every, and custom schedules must not run more often than every 3 minutes. For a one-time reminder or task, use a once schedule: it runs one time and then pauses the routine.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      name: z.string().min(1).max(INPUT_LIMITS.routineName),
      instruction: routineInstructionZodSchema,
      schedule: routineScheduleZodSchema.describe(
        "Routine schedule. Interval, advanced-every, and custom schedules must not run more often than every 3 minutes.",
      ),
      active: z.boolean().optional(),
      timezone: z
        .string()
        .min(1)
        .max(128)
        .describe("IANA timezone such as Europe/Warsaw.")
        .optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      missedPolicy: routineMissedPolicyZodSchema.optional(),
      runIn: routineRunPlaceZodSchema.optional(),
      checkScript: routineCheckScriptZodSchema.optional(),
    },
  },
  {
    name: "update_routine",
    description:
      "Update, pause, or resume an existing routine for this agent, or for another local agent when agentId is provided. Fields you leave out keep their saved values. Replacement schedules must not run more often than every 3 minutes. A one-time routine that already ran resumes only with a new once schedule in the future. The result is the saved routine. For a webhook routine, use update_webhook_routine.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier),
      name: z.string().min(1).max(INPUT_LIMITS.routineName).optional(),
      instruction: routineInstructionZodSchema.optional(),
      schedule: routineScheduleZodSchema.describe("Routine schedule.").optional(),
      active: z.boolean().optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      missedPolicy: routineMissedPolicyUpdateZodSchema.optional(),
      runIn: routineRunPlaceZodSchema.optional(),
      checkScript: routineCheckScriptUpdateZodSchema.optional(),
    },
  },
  {
    name: "delete_routine",
    description:
      "Delete an existing routine for this agent, or for another local agent when agentId is provided.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier),
    },
  },
  {
    name: "test_routine",
    description:
      "Queue one manual test run of an existing routine for this agent, or for another local agent when agentId is provided.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier),
    },
  },
  {
    name: CREATE_WEBHOOK_ROUTINE_TOOL,
    description:
      "Create a routine that a signed HTTP request starts, for this agent or for another local agent when agentId is provided. Use it when the user wants work to start when something happens in another system. It works only in a turn that a person's message started, not in a routine run or for an agent's message. It is active by default. The result has the webhook URL and the request format. The signing secret is not in the result; the result says where the user gets it. Never ask the user for the secret. A null url means the URL is not ready yet; the Routines settings show it when it is.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      name: z.string().min(1).max(INPUT_LIMITS.routineName),
      instruction: z
        .string()
        .min(1)
        .max(INPUT_LIMITS.routineInstruction)
        .describe(
          `What to do with each request. OpenBot adds the request body to the run as untrusted data. ${ROUTINE_INSTRUCTION_RULE}`,
        ),
      eventType: webhookEventTypeZodSchema.optional(),
      filters: webhookFiltersZodSchema.optional(),
      active: z.boolean().optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      runIn: routineRunPlaceZodSchema.optional(),
    },
  },
  {
    name: UPDATE_WEBHOOK_ROUTINE_TOOL,
    description:
      "Change a webhook routine of this agent, or of another local agent when agentId is provided: its event type, filters, name, instruction, or pause and resume it. Get its routineId from webhookRoutines of list_routines. Fields you leave out keep their saved values; filters replaces the whole list, and an empty list removes all filters. The URL and the signing secret stay the same. It works only in a turn that a person's message started.",
    shape: {
      agentId: z.string().min(1).max(INPUT_LIMITS.identifier).optional(),
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier),
      name: z.string().min(1).max(INPUT_LIMITS.routineName).optional(),
      instruction: z.string().min(1).max(INPUT_LIMITS.routineInstruction).optional(),
      eventType: webhookEventTypeZodSchema.optional(),
      filters: webhookFiltersZodSchema.optional(),
      active: z.boolean().optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      runIn: routineRunPlaceZodSchema.optional(),
    },
  },
] as const;
function request<Name extends string, Shape extends z.ZodRawShape>(definition: {
  name: Name;
  shape: Shape;
}) {
  return z.object({ name: z.literal(definition.name), input: z.strictObject(definition.shape) });
}
export const routineToolSchema = z.discriminatedUnion("name", [
  request(routineToolDefinitions[0]),
  request(routineToolDefinitions[1]),
  request(routineToolDefinitions[2]),
  request(routineToolDefinitions[3]),
  request(routineToolDefinitions[4]),
  request(routineToolDefinitions[5]),
  request(routineToolDefinitions[6]),
]);
