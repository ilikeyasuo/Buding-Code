import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AuthAccessWriteScope, AuthSourceControlWriteScope } from "./auth.ts";
import { CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { ProjectGitConfigInput, ProjectGitConfigStatus, ProjectGitCredentialInput } from "./git.ts";
import { ProjectCloneStartInput } from "./projectClone.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import {
  SandboxCollaboratorGrantInput,
  SandboxCollaboratorGrantResult,
  SandboxCreateInput,
  SandboxRecord,
  SandboxRenameInput,
  SandboxSessionPolicyUpdateInput,
  SandboxStatus,
  SandboxSummary,
} from "./sandbox.ts";
import { UsageSharedLinkEntry, UsageSummary } from "./usage.ts";

const decodeCreateInputExit = Schema.decodeUnknownExit(SandboxCreateInput);
const decodeCreateInput = Schema.decodeSync(SandboxCreateInput);
const decodeStatusExit = Schema.decodeUnknownExit(SandboxStatus);
const decodeRecord = Schema.decodeSync(SandboxRecord);
const decodeSummary = Schema.decodeSync(SandboxSummary);
const decodeRenameInputExit = Schema.decodeExit(SandboxRenameInput);
const decodeGrantInputExit = Schema.decodeExit(SandboxCollaboratorGrantInput);
const decodeGrantResultExit = Schema.decodeExit(Schema.toCodecJson(SandboxCollaboratorGrantResult));
const decodePolicyUpdateExit = Schema.decodeExit(SandboxSessionPolicyUpdateInput);
const decodeUsageSummary = Schema.decodeUnknownSync(UsageSummary);
const decodeSharedLinkEntry = Schema.decodeSync(UsageSharedLinkEntry);
const decodeGitCredentialExit = Schema.decodeExit(ProjectGitCredentialInput);
const decodeGitConfigStatus = Schema.decodeSync(ProjectGitConfigStatus);
const decodeGitConfigInput = Schema.decodeSync(ProjectGitConfigInput);
const decodeProjectCloneStartExit = Schema.decodeExit(ProjectCloneStartInput);

describe("sandbox and sharing contracts", () => {
  it("validates SandboxCreateInput name and optional customHttpsUrl", () => {
    expect(Exit.isSuccess(decodeCreateInputExit({ name: "  Alice Sandbox  " }))).toBe(true);
    expect(
      Exit.isSuccess(
        decodeCreateInputExit({ name: "Alice", customHttpsUrl: "https://sandbox.example.com/app" }),
      ),
    ).toBe(true);

    const trimmed = decodeCreateInput({ name: "  Alice  " });
    expect(trimmed.name).toBe("Alice");

    expect(Exit.isFailure(decodeCreateInputExit({ name: "" }))).toBe(true);
    expect(Exit.isFailure(decodeCreateInputExit({ name: "   " }))).toBe(true);
    expect(
      Exit.isFailure(
        decodeCreateInputExit({ name: "Alice", customHttpsUrl: "http://insecure.example.com" }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(decodeCreateInputExit({ name: "Alice", customHttpsUrl: "https://" })),
    ).toBe(true);
    expect(
      Exit.isFailure(decodeCreateInputExit({ name: "Alice", customHttpsUrl: "not-a-url" })),
    ).toBe(true);
  });

  it("decodes SandboxStatus, SandboxRecord, SandboxSummary, and collaborator inputs", () => {
    for (const status of ["running", "stopped", "starting", "error", "missing"]) {
      expect(Exit.isSuccess(decodeStatusExit(status))).toBe(true);
    }
    expect(Exit.isFailure(decodeStatusExit("paused"))).toBe(true);

    const record = decodeRecord({
      id: "sbx-1",
      name: "Shared Dev",
      containerName: "t3-sandbox-sbx-1",
      loopbackPort: 14773,
      tunnelUrl: "https://demo.trycloudflare.com",
      customHttpsUrl: null,
      status: "running",
      authSyncStatus: "synced",
      authSyncedAt: "2026-12-25T10:00:00.000Z",
      cliVersion: "1.2.3",
      cliSyncedAt: "2026-12-25T10:00:00.000Z",
      lastError: null,
      createdAt: "2026-12-25T09:00:00.000Z",
      updatedAt: "2026-12-25T10:00:00.000Z",
    });
    expect(record.id).toBe("sbx-1");

    const summary = decodeSummary({
      ...record,
      publicUrl: "https://demo.trycloudflare.com",
      diskUsageBytes: 1024,
      activeCollaboratorSessions: 1,
    });
    expect(summary.activeCollaboratorSessions).toBe(1);

    expect(
      Exit.isSuccess(decodeRenameInputExit({ sandboxId: "sbx-1", name: "Team Sandbox" })),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decodeGrantInputExit({
          sandboxId: "sbx-1",
          label: "Alice",
          modelPolicy: {
            allowedModels: [{ providerKind: "antigravity", models: ["gemini-4-neon-medium"] }],
          },
          expiresInHours: 24,
          includeTerminal: false,
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decodeGrantResultExit({
          sandboxId: "sbx-1",
          pairingLinkId: "link-1",
          credential: "code-123",
          pairingUrl: "https://demo.trycloudflare.com/pair#code-123",
          label: "Alice",
          expiresAt: "2026-12-26T10:00:00.000Z",
          maxSessionExpiresAt: "2026-12-26T10:00:00.000Z",
          scopes: ["orchestration:read", "orchestration:operate"],
          modelPolicy: {
            allowedModels: [{ providerKind: "antigravity", models: ["gemini-4-neon-medium"] }],
          },
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decodePolicyUpdateExit({
          sandboxId: "sbx-1",
          sessionId: "sess-1",
          modelPolicy: null,
        }),
      ),
    ).toBe(true);
  });

  it("decodes UsageSummary with and without bySharedLink for backward compatibility", () => {
    const baseSummary = {
      contractVersion: 6,
      readAt: "2026-12-25T10:00:00.000Z",
      timeZone: "Asia/Shanghai",
      sinceDay: "2026-12-25",
      untilDay: "2026-12-25",
      buckets: [],
      sources: [],
      pricing: {
        status: "fresh",
        source: "builtin",
        fetchedAt: "2026-12-25T09:00:00.000Z",
        knownModels: 10,
      },
      scanDurationMs: 12,
    };

    const withoutSharedLinks = decodeUsageSummary(baseSummary);
    expect(withoutSharedLinks.bySharedLink).toBeUndefined();

    const sharedLinkEntry = decodeSharedLinkEntry({
      pairingLinkId: "link-1",
      label: "Alice",
      sandboxId: "sbx-1",
      sandboxName: "Shared Dev",
      status: "active",
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 50,
        cacheCreationTokens: 0,
        outputTokens: 200,
        reasoningTokens: 40,
      },
      costUsd: 0.12,
      turns: 3,
      models: [
        {
          provider: "antigravity",
          model: "gemini-4-neon-medium",
          totals: {
            uncachedInputTokens: 100,
            cachedInputTokens: 50,
            cacheCreationTokens: 0,
            outputTokens: 200,
            reasoningTokens: 40,
          },
          costUsd: 0.12,
          turns: 3,
        },
      ],
      lastActiveAt: "2026-12-25T09:59:00.000Z",
    });

    const withSharedLinks = decodeUsageSummary({
      ...baseSummary,
      bySharedLink: [sharedLinkEntry],
    });
    expect(withSharedLinks.bySharedLink).toHaveLength(1);
    expect(withSharedLinks.bySharedLink?.[0]?.status).toBe("active");
  });

  it("validates per-project git credentials, status, and optional clone gitConfig", () => {
    expect(
      Exit.isSuccess(
        decodeGitCredentialExit({
          kind: "https-token",
          username: "x-access-token",
          token: "ghp_example",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeGitCredentialExit({
          kind: "ssh-key",
          privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeGitCredentialExit({
          kind: "https-token",
          token: "   ",
        }),
      ),
    ).toBe(true);

    const status = decodeGitConfigStatus({
      userName: "Alice",
      userEmail: "alice@example.com",
      credentialKind: "https-token",
      hasStoredCredential: true,
    });
    expect(status.hasStoredCredential).toBe(true);

    const configInput = decodeGitConfigInput({
      userName: "Alice",
      userEmail: "alice@example.com",
      credential: null,
    });
    expect(configInput.credential).toBeNull();

    const clearConfigInput = decodeGitConfigInput({
      userName: null,
      userEmail: null,
      credential: null,
    });
    expect(clearConfigInput.userName).toBeNull();
    expect(clearConfigInput.userEmail).toBeNull();

    expect(
      Exit.isSuccess(
        decodeProjectCloneStartExit({
          projectId: "proj-1",
          title: "Repo",
          createdAt: "2026-12-25T10:00:00.000Z",
          remoteUrl: "https://github.com/org/repo.git",
          destinationPath: "/workspaces/repo",
          gitConfig: {
            userName: "Alice",
            userEmail: "alice@example.com",
            credential: { kind: "https-token", token: "ghp_example" },
          },
        }),
      ),
    ).toBe(true);
  });

  it("guards sandbox, model policy, and project git config RPC mutations with the right scopes", () => {
    const accessWriteMutations = [
      WS_METHODS.sandboxCreate,
      WS_METHODS.sandboxRename,
      WS_METHODS.sandboxStart,
      WS_METHODS.sandboxStop,
      WS_METHODS.sandboxRestart,
      WS_METHODS.sandboxRecreate,
      WS_METHODS.sandboxDelete,
      WS_METHODS.sandboxResetWorkspaces,
      WS_METHODS.sandboxSyncNow,
      WS_METHODS.sandboxCreateCollaboratorGrant,
      WS_METHODS.sandboxUpdateCollaboratorModelPolicy,
      WS_METHODS.sandboxRevokeCollaboratorSession,
      WS_METHODS.authSessionUpdateModelPolicy,
    ] as const;

    for (const method of accessWriteMutations) {
      expect(CLIENT_GUARDED_RPC_SCOPES[method]).toBe(AuthAccessWriteScope);
      expect(WsRpcGroup.requests.has(method)).toBe(true);
    }

    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.projectGitConfigSet]).toBe(
      AuthSourceControlWriteScope,
    );
    expect(WsRpcGroup.requests.has(WS_METHODS.projectGitConfigGet)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.projectGitConfigSet)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.sandboxHealth)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.sandboxList)).toBe(true);
    expect(WsRpcGroup.requests.has(WS_METHODS.sandboxListCollaboratorSessions)).toBe(true);
  });
});
