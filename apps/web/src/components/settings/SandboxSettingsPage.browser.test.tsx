import type { AuthClientSession } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  SandboxId,
  type SandboxDockerHealth,
  type SandboxSummary,
} from "@t3tools/contracts/sandbox";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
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
  containerName: "t3-sbx-1",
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
      { slug: "gemini-2.5-pro", name: "Gemini 2.5 Pro", isCustom: false, capabilities: null },
      { slug: "gemini-2.5-flash", name: "Gemini 2.5 Flash", isCustom: false, capabilities: null },
    ],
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
  canCreate: true,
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
    create: vi.fn(async () => ({ _tag: "Success" as const, value: sampleSandbox })),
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
    const renameInput = page.getByRole("textbox", { name: /Sandbox name/i });
    await renameInput.fill("Design Sandbox");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(rename).toHaveBeenCalledWith(sandboxId, "Design Sandbox");
    // Keeps rename editor open on failure.
    await expect.element(page.getByRole("textbox", { name: /Sandbox name/i })).toBeVisible();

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
    await userEvent.click(page.getByRole("button", { name: "None" }));
    await expect
      .element(page.getByText(/Select at least one model to avoid denying all models/i))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: /Create pairing link/i })).toBeDisabled();

    // Selecting all re-enables and creates a pairing link.
    await userEvent.click(page.getByRole("button", { name: "All" }));
    await page.getByRole("textbox", { name: /Label/i }).fill("Reviewer");
    await userEvent.click(page.getByRole("button", { name: /Create pairing link/i }));
    expect(createGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxId,
        label: "Reviewer",
        expiresInHours: 24,
        includeTerminal: false,
      }),
    );
    await expect
      .element(page.getByText("https://sbx-1.trycloudflare.com/pair#tok-secret-123"))
      .toBeVisible();
  });
});
