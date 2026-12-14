import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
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
