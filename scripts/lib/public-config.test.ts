// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DEFAULT_SELF_HOSTED_PUBLIC_CONFIG, loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("defaults to Buding Code's self-hosted Shanghai Relay and OIDC config when unset", () => {
    const repoRoot = makeTemporaryDirectory();

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      T3CODE_RELAY_URL: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.relayUrl,
      VITE_T3CODE_RELAY_URL: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.relayUrl,
      T3CODE_OIDC_ISSUER: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.oidcIssuer,
      VITE_T3CODE_OIDC_ISSUER: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.oidcIssuer,
      T3CODE_OIDC_CLIENT_ID: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.oidcClientId,
      VITE_T3CODE_OIDC_CLIENT_ID: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.oidcClientId,
      T3CODE_MOBILE_SCHEME: DEFAULT_SELF_HOSTED_PUBLIC_CONFIG.mobileScheme,
    });
  });

  it("allows opting out of self-hosted defaults with explicit empty overrides", () => {
    const repoRoot = makeTemporaryDirectory();

    expect(
      loadRepoEnv({
        baseEnv: {
          T3CODE_RELAY_URL: "",
          T3CODE_OIDC_ISSUER: "",
          T3CODE_OIDC_CLIENT_ID: "",
          T3CODE_MOBILE_SCHEME: "",
        },
        repoRoot,
      }),
    ).toMatchObject({
      T3CODE_RELAY_URL: "",
      VITE_T3CODE_RELAY_URL: "",
      T3CODE_OIDC_ISSUER: "",
      VITE_T3CODE_OIDC_ISSUER: "",
      T3CODE_OIDC_CLIENT_ID: "",
      VITE_T3CODE_OIDC_CLIENT_ID: "",
      T3CODE_MOBILE_SCHEME: "",
    });
  });

  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_root\nT3CODE_CLERK_JWT_TEMPLATE=template_root\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_root\nT3CODE_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_local\nT3CODE_CLERK_JWT_TEMPLATE=template_local\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_local\nT3CODE_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot }).T3CODE_RELAY_URL).toBe(
      "https://local.example.test",
    );
    expect(
      loadRepoEnv({
        baseEnv: {
          T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
          T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
          T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
          T3CODE_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
      VITE_CLERK_JWT_TEMPLATE: "template_ci",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template_ci",
      T3CODE_RELAY_URL: "https://ci.example.test",
      VITE_T3CODE_RELAY_URL: "https://ci.example.test",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
