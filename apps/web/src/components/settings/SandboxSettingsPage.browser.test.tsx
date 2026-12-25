import type { AuthClientSession } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  SandboxId,
  type SandboxDockerHealth,
  type SandboxSummary,
} from "@t3tools/contracts/sandbox";
import type { ServerProvider } from "@t3tools/contracts/server";
import { buildPairingAppLink } from "@t3tools/shared/remote";
import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { JoinSharedSessionDialogView } from "../chat/JoinSharedSessionDialog";
import { ShareSessionDialogView } from "../chat/ShareSessionDialog";
import {
  SandboxSettingsView,
  type SandboxSettingsActions,
  type SandboxSettingsPermissions,
} from "./SandboxSettingsPage";

const envId = EnvironmentId.make("local");
const sandboxId = SandboxId.make("sbx-1");

const sampleSandbox: SandboxSummary = {
  id: sandboxId,
  name: "Frontend Sandbox",
  containerName: "bud-sandbox-sbx-1",
  loopbackPort: 4210,
  tunnelUrl: "https://sbx-1.trycloudflare.com",
  customHttpsUrl: null,
  publicUrl: "https://sbx-1.trycloudflare.com",
  status: "running",
  authSyncStatus: "synced",
  authSyncedAt: "2026-12-25T09:55:00.000Z",
  cliVersion: "1.4.2",
  cliSyncedAt: "2026-12-25T09:55:00.000Z",
  lastError: null,
  diskUsageBytes: 1_073_741_824,
  activeCollaboratorSessions: 1,
  activeShareLinks: [
    {
      pairingLinkId: "link-active-1",
      pairingUrl: "https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=SAVEDLINK99",
      label: "Alex",
      createdAt: "2026-12-25T09:50:00.000Z",
      expiresAt: DateTime.makeUnsafe("2026-12-26T09:50:00.000Z"),
      maxSessionExpiresAt: null,
      modelPolicy: {
        allowedModels: [
          {
            providerKind: ProviderDriverKind.make("antigravity"),
            models: ["gemini-2.5-pro"],
          },
        ],
      },
    },
  ],
  createdAt: "2026-12-25T09:00:00.000Z",
  updatedAt: "2026-12-25T10:00:00.000Z",
};

const sampleProviders: readonly ServerProvider[] = [
  {
    instanceId: ProviderInstanceId.make("antigravity-main"),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-25T10:00:00.000Z",
    installed: true,
    version: null,
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thought_level",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
      { slug: "gemini-2.5-flash", name: "Gemini 2.5 Flash", isCustom: false, capabilities: null },
      { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", isCustom: false, capabilities: null },
    ],
  },
  {
    instanceId: ProviderInstanceId.make("codex-main"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-25T10:00:00.000Z",
    installed: true,
    version: null,
    slashCommands: [],
    skills: [],
    models: [{ slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", isCustom: false, capabilities: null }],
  },
];

const sampleSessions: readonly AuthClientSession[] = [
  {
    sessionId: AuthSessionId.make("sess-1"),
    subject: "collaborator",
    scopes: ["orchestration:read", "orchestration:operate"],
    permissions: ["orchestration:read", "orchestration:operate"],
    method: "bearer-access-token",
    client: { label: "Alex Laptop", deviceType: "desktop", os: "macOS" },
    issuedAt: DateTime.makeUnsafe("2026-12-25T09:30:00.000Z"),
    expiresAt: DateTime.makeUnsafe("2026-12-26T09:30:00.000Z"),
    lastConnectedAt: DateTime.makeUnsafe("2026-12-25T09:58:00.000Z"),
    connected: true,
    current: false,
    pairingLinkId: "link-1",
    modelPolicy: {
      allowedModels: [
        {
          providerKind: ProviderDriverKind.make("antigravity"),
          models: ["gemini-2.5-pro"],
        },
      ],
    },
  },
];

const fullPermissions: SandboxSettingsPermissions = {
  canRename: true,
  canStart: true,
  canStop: true,
  canRestart: true,
  canRecreate: true,
  canDelete: true,
  canReset: true,
  canSync: true,
};

function makeActions(): SandboxSettingsActions {
  return {
    checkHealth: vi.fn(async () => undefined),
    rename: vi.fn(async () => true),
    start: vi.fn(async () => true),
    stop: vi.fn(async () => true),
    restart: vi.fn(async () => true),
    recreate: vi.fn(async () => true),
    delete: vi.fn(async () => true),
    resetWorkspaces: vi.fn(async () => true),
    syncNow: vi.fn(async () => true),
  };
}

describe("SandboxSettingsView", () => {
  it("shows a Docker unavailable banner, refreshes state on Recheck, and clears the banner when healthy", async () => {
    const checkHealth = vi.fn(async () => undefined);
    function StatefulHarness() {
      const [health, setHealth] = useState<SandboxDockerHealth>({
        available: false,
        detail: "Cannot connect to Docker daemon",
        checkedAt: "2026-12-25T10:00:00.000Z",
      });
      const actions = {
        ...makeActions(),
        checkHealth: async () => {
          await checkHealth();
          setHealth({
            available: true,
            detail: null,
            checkedAt: "2026-12-25T10:01:00.000Z",
          });
        },
      };
      return (
        <SandboxSettingsView
          environmentId={envId}
          environmentLabel="This machine"
          candidates={[{ environmentId: envId, label: "This machine" }]}
          onSelectEnvironment={() => undefined}
          health={health}
          sandboxes={[sampleSandbox]}
          providers={sampleProviders}
          permissions={fullPermissions}
          actions={actions}
        />
      );
    }
    await using _screen = await render(<StatefulHarness />);

    await expect.element(page.getByText(/Docker or OrbStack unavailable/i)).toBeVisible();
    await expect.element(page.getByText("Cannot connect to Docker daemon")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Recheck" }));
    expect(checkHealth).toHaveBeenCalledOnce();
    await expect.element(page.getByText(/Docker or OrbStack unavailable/i)).not.toBeInTheDocument();
  });

  it("renders sandbox details, keeps rename open on failure, refreshes on success, and enforces non-empty model allowlist", async () => {
    let shouldFailRename = true;
    let triggerLoadProviders: (() => void) | null = null;
    const rename = vi.fn(async (_id: SandboxId, _name: string) => !shouldFailRename);
    function RenameHarness() {
      const [sandboxes, setSandboxes] = useState<readonly SandboxSummary[]>([sampleSandbox]);
      const [providers, setProviders] = useState<readonly ServerProvider[]>([]);
      triggerLoadProviders = () => setProviders(sampleProviders);
      const actions: SandboxSettingsActions = {
        ...makeActions(),
        rename: async (id, name) => {
          const ok = await rename(id, name);
          if (ok) setSandboxes((current) => current.map((s) => (s.id === id ? { ...s, name } : s)));
          return ok;
        },
      };
      return (
        <SandboxSettingsView
          environmentId={envId}
          environmentLabel="This machine"
          candidates={[{ environmentId: envId, label: "This machine" }]}
          onSelectEnvironment={() => undefined}
          health={{
            available: true,
            detail: null,
            checkedAt: "2026-12-25T10:00:00.000Z",
          }}
          sandboxes={sandboxes}
          providers={providers}
          permissions={fullPermissions}
          actions={actions}
          collaboratorPreview={{
            sessions: sampleSessions,
            sharedUsageByLink: new Map([["link-1", 42_500]]),
            permissions: { canCreateGrant: true, canUpdatePolicy: true, canRevoke: true },
            actions: {
              createGrant,
              updateModelPolicy: vi.fn(async () => true),
              revokeSession: vi.fn(async () => true),
            },
          }}
        />
      );
    }
    const createGrant = vi.fn(async () => ({
      _tag: "Success" as const,
      value: {
        sandboxId,
        pairingLinkId: "link-2",
        credential: "tok-secret-123",
        pairingUrl: "https://sbx-1.trycloudflare.com/pair#tok-secret-123",
        label: "Reviewer",
        expiresAt: DateTime.makeUnsafe("2026-12-26T10:00:00.000Z"),
        maxSessionExpiresAt: DateTime.makeUnsafe("2026-12-26T10:00:00.000Z"),
        scopes: ["orchestration:read" as const, "orchestration:operate" as const],
        modelPolicy: {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("antigravity"),
              models: ["gemini-2.5-pro"],
            },
          ],
        },
      },
    }));
    await using _screen = await render(<RenameHarness />);

    await expect.element(page.getByText("Frontend Sandbox")).toBeVisible();
    await expect.element(page.getByText("Running")).toBeVisible();
    await expect.element(page.getByText("Synced")).toBeVisible();
    await expect.element(page.getByText(/Auth synced:/i)).toBeVisible();
    await expect.element(page.getByText(/CLI synced:/i)).toBeVisible();
    await expect.element(page.getByText(/1\.4\.2/)).toBeVisible();
    await expect.element(page.getByText(/1(?:\.0)?\s*GB/i)).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: /Rename/i }));
    const renameInput = page.getByRole("textbox", { name: /Shared space name/i });
    await renameInput.fill("Design Sandbox");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(rename).toHaveBeenCalledWith(sandboxId, "Design Sandbox");
    // Keeps rename editor open on failure.
    await expect.element(page.getByRole("textbox", { name: /Shared space name/i })).toBeVisible();

    shouldFailRename = false;
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.element(page.getByText("Design Sandbox")).toBeVisible();

    // Open collaborator dialog before providers finish loading, then load providers.
    await userEvent.click(page.getByRole("button", { name: /Collaborators/i }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await act(() => triggerLoadProviders?.());
    await expect.element(page.getByText("Gemini 2.5 Pro")).toBeVisible();
    await expect.element(page.getByText("Gemini 2.5 Flash")).toBeVisible();
    await expect.element(page.getByText("24 hours")).toBeVisible();
    await expect.element(page.getByText(/42\.5k\s*tokens/i)).toBeVisible();

    // Unchecking all models warns and disables submission.
    await userEvent.click(page.getByRole("button", { name: "Clear all" }));
    await expect
      .element(page.getByText(/Select at least one model to avoid denying all models/i))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: /Create pairing link/i })).toBeDisabled();

    // Active share link is visible for re-copying even after closing the creation dialog.
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText("https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=SAVEDLINK99"),
      )
      .toBeVisible();

    // Selecting all re-enables and creates a pairing link.
    await userEvent.click(page.getByRole("button", { name: "Select all" }));
    await page.getByRole("textbox", { name: /Label/i }).fill("Reviewer");
    await userEvent.click(page.getByRole("button", { name: /Create pairing link/i }));
    expect(createGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxId,
        label: "Reviewer",
        expiresInHours: 24,
      }),
    );
    await expect
      .element(page.getByText("https://sbx-1.trycloudflare.com/pair#tok-secret-123"))
      .toBeVisible();
  });

  it("lets owners create a shared container and link directly from the Settings page without a source thread", async () => {
    const actions = makeActions();
    const createSpace = vi.fn(async () => ({ _tag: "Success" as const, value: sampleSandbox }));
    const createGrant = vi.fn(async () => ({
      _tag: "Success" as const,
      value: {
        sandboxId,
        pairingLinkId: "link-direct",
        credential: "tok-direct",
        pairingUrl: "https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=tok-direct",
        label: "Team",
        expiresAt: DateTime.makeUnsafe("2026-12-26T10:00:00.000Z"),
        maxSessionExpiresAt: null,
        scopes: ["orchestration:read" as const, "orchestration:operate" as const],
        modelPolicy: {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("antigravity"),
              models: ["gemini-2.5-pro", "gemini-2.5-flash", "claude-sonnet-4-6"],
            },
          ],
        },
      },
    }));

    await using _screen = await render(
      <SandboxSettingsView
        environmentId={envId}
        environmentLabel="This machine"
        candidates={[{ environmentId: envId, label: "This machine" }]}
        onSelectEnvironment={() => undefined}
        health={{
          available: true,
          detail: null,
          checkedAt: "2026-12-25T10:00:00.000Z",
        }}
        sandboxes={[]}
        providers={sampleProviders}
        permissions={fullPermissions}
        actions={actions}
        createSharePreview={{
          isSignedIn: true,
          getRelayAccessToken: async () => "oidc-token-direct",
          actions: {
            checkHealth: vi.fn(async () => undefined),
            createSpace,
            startSpace: vi.fn(async () => true),
            recreateSpace: vi.fn(async () => true),
            createGrant,
          },
        }}
      />,
    );

    await userEvent.click(page.getByRole("button", { name: /Create share link/i }).first());
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/Create shared session link/i)).toBeVisible();
    await expect.element(dialog.getByText(/reasoning effort/i)).toBeVisible();
    await expect.element(dialog.getByRole("tab", { name: "Antigravity" })).toBeVisible();
    await expect.element(dialog.getByRole("tab", { name: "Codex" })).toBeVisible();
    await expect.element(dialog.getByText("Reasoning")).toBeVisible();

    // Switch provider rail to Codex and verify Codex models appear cleanly.
    await userEvent.click(dialog.getByRole("tab", { name: "Codex" }));
    await expect.element(dialog.getByText("GPT-6.3 Astra")).toBeVisible();

    await dialog.getByRole("textbox", { name: /Shared space name/i }).fill("For Teammates");
    await dialog.getByRole("textbox", { name: /Label/i }).fill("Team");
    await userEvent.click(dialog.getByRole("button", { name: /Create share link/i }));

    expect(createSpace).toHaveBeenCalledWith({
      name: "For Teammates",
      relayAccessToken: "oidc-token-direct",
    });
    expect(createGrant).toHaveBeenCalledWith(
      expect.not.objectContaining({ sourceThreadId: expect.anything() }),
    );
    await expect
      .element(
        dialog.getByText("https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=tok-direct"),
      )
      .toBeVisible();
  });

  it("ShareSessionDialogView auto-creates a shared space on demand, copies the thread, and supports Never expiry", async () => {
    const createSpace = vi.fn(async () => ({ _tag: "Success" as const, value: sampleSandbox }));
    const createGrant = vi.fn(async () => ({
      _tag: "Success" as const,
      value: {
        sandboxId,
        pairingLinkId: "link-never",
        credential: "tok-never",
        pairingUrl: "https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=tok-never",
        label: "Teammate",
        expiresAt: DateTime.makeUnsafe("2026-12-26T10:00:00.000Z"),
        maxSessionExpiresAt: null,
        scopes: ["orchestration:read" as const, "orchestration:operate" as const],
        modelPolicy: {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("antigravity"),
              models: ["gemini-2.5-pro", "gemini-2.5-flash"],
            },
          ],
        },
        importedThreadId: ThreadId.make("imported-thread-1"),
      },
    }));
    const threadId = ThreadId.make("thread-source-1");
    await using _screen = await render(
      <ShareSessionDialogView
        open
        onOpenChange={() => undefined}
        threadId={threadId}
        threadTitle="Architecture Review"
        isSignedIn
        getRelayAccessToken={async () => "oidc-token-123"}
        health={{
          available: true,
          detail: null,
          checkedAt: "2026-12-25T10:00:00.000Z",
        }}
        spaces={[]}
        providers={sampleProviders}
        canCreateSpace
        canCreateGrant
        actions={{
          checkHealth: vi.fn(async () => undefined),
          createSpace,
          startSpace: vi.fn(async () => true),
          recreateSpace: vi.fn(async () => true),
          createGrant,
        }}
      />,
    );

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/Architecture Review/)).toBeVisible();
    // Terminal toggle & custom HTTPS URL must not exist.
    await expect.element(dialog.getByText(/Allow terminal access/i)).not.toBeInTheDocument();
    await expect.element(dialog.getByText(/Custom HTTPS URL/i)).not.toBeInTheDocument();

    await dialog.getByRole("textbox", { name: /Label/i }).fill("Teammate");
    await userEvent.click(dialog.getByRole("combobox", { name: /Expires after/i }));
    await userEvent.click(page.getByRole("option", { name: /^Never$/ }));
    await userEvent.click(dialog.getByRole("button", { name: /Create share link/i }));

    expect(createSpace).toHaveBeenCalledWith({
      name: "Shared Sessions",
      relayAccessToken: "oidc-token-123",
    });
    expect(createGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxId,
        label: "Teammate",
        expiresInHours: null,
        sourceThreadId: threadId,
      }),
    );
    await expect
      .element(
        dialog.getByText("https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=tok-never"),
      )
      .toBeVisible();
    await expect.element(dialog.getByText(/Conversation copied/i)).toBeVisible();
    await expect.element(dialog.getByText(/Access never expires/i)).toBeVisible();
  });

  it("JoinSharedSessionDialogView auto-prefills a pairing link from clipboard and joins in one click", async () => {
    const onConnect = vi.fn(async () => ({ _tag: "Success" as const }));
    const onOpenChange = vi.fn();
    const sharedUrl = "https://sbx-1.buding-code.dingdingzi.top:18443/pair#token=ONECLICK99";
    await using _screen = await render(
      <JoinSharedSessionDialogView
        open
        onOpenChange={onOpenChange}
        readClipboardText={async () => buildPairingAppLink(sharedUrl)}
        onConnect={onConnect}
      />,
    );

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("textbox")).toHaveValue(sharedUrl);
    await userEvent.click(dialog.getByRole("button", { name: /^Join$/ }));
    expect(onConnect).toHaveBeenCalledWith(sharedUrl);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
