import {
  antigravityStatePaths,
  canConfineProcesses,
  confineSpawnTarget,
  cursorStatePaths,
  customAgentStatePaths,
  museStatePaths,
  openCodeStatePaths,
  piStatePaths,
} from "@t3tools/openbot-vendor";
import type { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import type { AgentScopeShape } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";

const statePaths = new Map<string, typeof piStatePaths>([
  ["pi", piStatePaths],
  ["muse", museStatePaths],
  ["antigravity", antigravityStatePaths],
  ["opencode", openCodeStatePaths],
  ["cursor", cursorStatePaths],
  ["kiro", customAgentStatePaths],
  ["fx", customAgentStatePaths],
]);

export function supportsBotProcessScope(driver: string | undefined) {
  return driver !== undefined && statePaths.has(driver) && canConfineProcesses();
}

export function botProcessScope(
  scope: AgentScopeShape,
  driver: string,
  { cwd, workspace }: ProviderAdapterV2RuntimePolicy,
): AgentScopeShape | undefined {
  const paths = statePaths.get(driver);
  const excludedFolders = workspace?.writeExclusions;
  if (!paths || !workspace || excludedFolders === undefined || cwd === null) return undefined;
  const confinement = { writableRoots: [cwd, ...workspace.extraRoots], excludedFolders };
  return {
    ...scope,
    wrap: (launch) =>
      Effect.suspend(() => {
        const { command, args } = confineSpawnTarget(
          { command: launch.command, args: [...launch.args], windowsVerbatimArguments: false },
          confinement,
          paths(launch.env),
        );
        return scope.wrap({ ...launch, command, args });
      }),
  };
}
