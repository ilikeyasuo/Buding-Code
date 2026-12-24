import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { serverEnvironment } from "./server.ts";
import { environmentPresentations } from "./environments.ts";

export const botProjects = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (!environmentId) return null;
    const env = get(environmentPresentations.presentationAtom(environmentId));
    if (
      env?.connection.phase != "connected" ||
      !env.serverConfig?.environment.capabilities.openbotBots
    )
      return null;
    const result = get(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
    return AsyncResult.isSuccess(result) ? result.value.bots : null;
  }),
);
