import {
  antigravityStatePaths,
  canConfineProcesses,
  confineSpawnTarget,
  cursorConfinedEnv,
  cursorStatePaths,
  customAgentStatePaths,
  museStatePaths,
  OPENCODE_CONFINED_ENV,
  openCodeStatePaths,
  piStatePaths,
} from "@t3tools/openbot-vendor";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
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
  ["acpRegistry", customAgentStatePaths],
]);

const confinedDriverEnv = (driver: string): Readonly<Record<string, string>> => {
  if (driver === "opencode") return OPENCODE_CONFINED_ENV;
  if (driver === "cursor") return cursorConfinedEnv();
  return {};
};

export function supportsBotProcessScope(driver: string | undefined) {
  return driver !== undefined && statePaths.has(driver) && canConfineProcesses();
}

export function botProcessScope(
  scope: AgentScopeShape,
  driver: string,
  { cwd, workspace }: ProviderAdapterRuntimePolicy,
): AgentScopeShape | undefined {
  const paths = statePaths.get(driver);
  const excludedFolders = workspace?.writeExclusions;
  if (!paths || !workspace || excludedFolders === undefined || cwd === null) return undefined;
  const confinement = { writableRoots: [cwd, ...workspace.extraRoots], excludedFolders };
  return {
    ...scope,
    wrap: (launch) =>
      Effect.suspend(() => {
        const extraEnv = confinedDriverEnv(driver);
        const hasExtraEnv = Object.keys(extraEnv).length > 0;
        const env: NodeJS.ProcessEnv | undefined = hasExtraEnv
          ? { ...launch.env, ...extraEnv }
          : launch.env;
        const { command, args } = confineSpawnTarget(
          { command: launch.command, args: [...launch.args], windowsVerbatimArguments: false },
          confinement,
          paths(env),
        );
        return scope
          .wrap({ ...launch, command, args, env })
          .pipe(Effect.map((wrapped) => (env !== undefined ? { ...wrapped, env } : wrapped)));
      }),
  };
}
