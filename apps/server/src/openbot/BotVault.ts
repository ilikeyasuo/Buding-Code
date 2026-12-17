import {
  OpenBotChannelError,
  type OpenBotOnePasswordStatus,
  type OpenBotProtonPassStatus,
  type OpenBotVaultAction,
  type OpenBotVaultCardBrand,
  type OpenBotVaultResult,
  type OpenBotVaultSecretRequest,
  type OpenBotVaultSecretRequestKind,
  type OpenBotVaultSnapshot,
} from "@t3tools/contracts";
import {
  BitwardenConnectorService,
  BitwardenConnectorStore,
  PasswordVaultError,
  VaultService,
  VaultStore,
  decodeVaultSaveInput,
  decodeVaultSecretRequest,
  passwordVaultRouter,
  websiteMatchesOrigin,
} from "@t3tools/openbot-vendor";
import {
  EncryptedRecordStore,
  OnePasswordConnectorService,
  OnePasswordConnectorStore,
  OnePasswordOperationError,
  PasswordManagerError,
  PasswordManagersService,
  ProtonPassDriver,
  installOnePasswordCli,
  installedManagedCli,
  managedProtonPassCli,
  passwordManagerFailure,
  protonPassRecordSchema,
  type ProtonPassRecord,
  type RuntimeTarget,
} from "@t3tools/openbot-vendor/password-managers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const DEFAULT_SECRET_APPROVAL_TIMEOUT_MS = 120_000;

export interface RequestSecretApprovalInput {
  readonly kind: OpenBotVaultSecretRequestKind;
  readonly agentId: string;
  readonly website?: string | null;
  readonly itemId?: string | null;
  readonly label: string;
  readonly reason: string;
  readonly fields?: readonly string[];
  readonly timeoutMs?: number;
}

export interface SecretApprovalDecision {
  readonly approved: true;
  readonly requestId: string;
  readonly itemId: string | null;
  readonly manualSecret: string | null;
  readonly manualUsername: string | null;
  readonly saveToVault: boolean;
}

export interface ResolveZeroExposureLoginInput {
  readonly website: string;
  readonly itemId?: string | null;
  readonly agentId: string;
  readonly reason?: string;
  readonly timeoutMs?: number;
}

export interface ZeroExposureLoginResolution {
  readonly itemId: string | null;
  readonly website: string;
  readonly username: string;
  readonly hasPassword: boolean;
  readonly twoStepCode: string | null;
  readonly injectValues: {
    readonly username: string;
    readonly password: string;
    readonly totp: string | null;
  };
}

export interface ResolveZeroExposureCardInput {
  readonly itemId?: string | null;
  readonly website: string;
  readonly agentId: string;
  readonly frames?: readonly string[];
  readonly reason?: string;
  readonly timeoutMs?: number;
}

export interface ZeroExposureCardResolution {
  readonly itemId: string;
  readonly website: string;
  readonly label: string;
  readonly brand: OpenBotVaultCardBrand | null;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly injectValues: {
    readonly number: string;
    readonly nameOnCard: string;
    readonly expMonth: number;
    readonly expYear: number;
    readonly securityCode: string;
  };
}

export interface ResolveApprovedApiKeyInput {
  readonly name: string;
  readonly reason: string;
  readonly agentId: string;
  readonly timeoutMs?: number;
}

export interface ApprovedApiKeyResolution {
  readonly itemId: string | null;
  readonly name: string;
  readonly masked: string;
  readonly value: string;
  readonly source: "vault" | "manual";
}

interface PendingSecretEntry {
  readonly request: OpenBotVaultSecretRequest;
  readonly deferred: Deferred.Deferred<SecretApprovalDecision, OpenBotChannelError>;
}

const runtimeTargetFor = (
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): RuntimeTarget | null => {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return null;
};

const onePasswordInstallHintForPlatform = (platform: NodeJS.Platform): string => {
  switch (platform) {
    case "darwin":
      return "brew install --cask 1password-cli";
    case "win32":
      return "winget install AgileBits.1Password.CLI";
    default:
      return "sudo apt install 1password-cli (or sudo dnf install 1password-cli)";
  }
};

const decodeProtonPassRecord = Schema.decodeUnknownSync(protonPassRecordSchema);

const executableOnPath = Effect.fn("OpenBot.executableOnPath")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  executable: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  const trimmed = executable.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return yield* fs.exists(trimmed).pipe(Effect.orElseSucceed(() => false));
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = new Set([
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    ...(platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
  ]);
  for (const dir of dirs) {
    const candidate = path.join(dir, trimmed);
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return true;
    }
  }
  return false;
});

const findManagedProtonPassCli = Effect.fn("OpenBot.findManagedProtonPassCli")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  platform: NodeJS.Platform,
) {
  const binary = platform === "win32" ? "pass-cli.exe" : "pass-cli";
  const entries = yield* fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const candidate = path.join(directory, entry, binary);
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return candidate;
    }
  }
  return null;
});

const normalizeOrigin = (website: string): string => {
  const trimmed = website.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).origin;
  } catch {
    try {
      return new URL(`https://${trimmed}`).origin;
    } catch {
      return trimmed;
    }
  }
};

const normalizeApiKeyName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "SECRET_KEY";
  return /^[A-Z]/.test(cleaned) ? cleaned : `KEY_${cleaned}`;
};

const maskSecret = (secret: string): string =>
  secret.length <= 8 || /[\r\n]/u.test(secret)
    ? "••••"
    : `${secret.slice(0, 4)}••••${secret.slice(-4)}`;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const isPasswordVaultError = Schema.is(PasswordVaultError);
const isOnePasswordOperationError = Schema.is(OnePasswordOperationError);
const isPasswordManagerError = Schema.is(PasswordManagerError);
const stated = (cause: unknown): string => {
  if (
    isPasswordVaultError(cause) ||
    isOnePasswordOperationError(cause) ||
    isPasswordManagerError(cause)
  ) {
    return cause.cause instanceof Error ? cause.cause.message : String(cause.cause);
  }
  return cause instanceof Error ? cause.message : String(cause);
};

export const makeBotVault = Effect.fn("OpenBot.vault")(function* (
  stateDir: string,
  changed: () => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const hostname = yield* HostProcess.Hostname;
  const env = yield* HostProcess.Environment;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-vault-key", 32);
  const cipher = routineCipher(key);
  const target = runtimeTargetFor(platform, arch);

  const store = new VaultStore(path.join(stateDir, "openbot-vault.json"), cipher);
  const service = new VaultService({ store, canPersist: () => true });
  yield* service.load();

  const bitwardenStore = new BitwardenConnectorStore(
    path.join(stateDir, "openbot-bitwarden.json"),
    cipher,
  );
  const bitwarden = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new BitwardenConnectorService({
          host: {
            store: bitwardenStore,
            dataDirectory: path.join(stateDir, "openbot-bitwarden-cli"),
            installCli: null,
          },
        }),
    ),
    (connector) => connector.dispose().pipe(Effect.ignore),
  );
  yield* bitwarden.load();

  const onePasswordCliDir = path.join(stateDir, "openbot-tools", "1password");
  const onePasswordStore = new OnePasswordConnectorStore(
    path.join(stateDir, "openbot-1password.json"),
    cipher,
  );
  const onePassword = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new OnePasswordConnectorService({
          store: onePasswordStore,
          hostName: hostname,
          appVersion: "1.0.0",
          cliInstall: target ? { directory: onePasswordCliDir, target } : null,
          installCli: target
            ? (signal) => installOnePasswordCli({ directory: onePasswordCliDir, target, signal })
            : undefined,
          openExternal: async () => undefined,
        }),
    ),
    (connector) => connector.dispose().pipe(Effect.ignore),
  );
  yield* onePassword.load();
  const opManagedPreinstalled =
    target !== null && (yield* installedManagedCli(onePasswordCliDir, target)) !== null;

  const protonPassCliDir = path.join(stateDir, "openbot-tools", "protonpass");
  let protonPassInstallingCli = false;
  let protonPassCustomCliPath: string | null = null;
  let protonPassVaultOverride: string | null = null;
  let protonPassLocalError: string | null = null;
  const defaultPassBinary = platform === "win32" ? "pass-cli.exe" : "pass-cli";
  let protonPassCliAvailable =
    (yield* findManagedProtonPassCli(fs, path, protonPassCliDir, platform)) !== null ||
    (yield* executableOnPath(fs, path, defaultPassBinary, env, platform));

  const installProtonPassManaged = (
    signal: AbortSignal,
  ): Effect.Effect<string, PasswordManagerError> => {
    if (!target) {
      return Effect.fail(
        passwordManagerFailure("Automatic Proton Pass CLI install is not supported on this host."),
      );
    }
    return Effect.gen(function* () {
      protonPassInstallingCli = true;
      protonPassLocalError = null;
      changed();
      return yield* managedProtonPassCli({
        directory: protonPassCliDir,
        target,
        signal,
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            protonPassCliAvailable = true;
          }),
        ),
        Effect.tapError((cause) =>
          Effect.sync(() => {
            if (!signal.aborted) {
              protonPassLocalError = stated(cause);
            }
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            protonPassInstallingCli = false;
            changed();
          }),
        ),
      );
    });
  };

  const protonPassStore = new EncryptedRecordStore<ProtonPassRecord>({
    path: path.join(stateDir, "openbot-protonpass.json"),
    cipher,
    decode: decodeProtonPassRecord,
    unreadable: "The Proton Pass connection file could not be read.",
  });
  const protonPass = new ProtonPassDriver({
    store: protonPassStore,
    dataDirectory: path.join(stateDir, "openbot-protonpass-host"),
    hostName: hostname,
    installCli: target ? (signal) => installProtonPassManaged(signal) : null,
  });
  const passwordManagers = yield* Effect.acquireRelease(
    Effect.sync(() => new PasswordManagersService([protonPass])),
    (managerService) => managerService.dispose().pipe(Effect.ignore),
  );
  yield* passwordManagers.load();

  const pendingRequests = new Map<string, PendingSecretEntry>();

  const stopVault = service.onChanged(() => changed());
  const stopBitwarden = bitwarden.onChanged(() => changed());
  const stopOnePassword = onePassword.onChanged(() => changed());
  const stopPasswordManagers = passwordManagers.onChanged(() => changed());
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      stopVault();
      stopBitwarden();
      stopOnePassword();
      stopPasswordManagers();
      for (const entry of pendingRequests.values()) {
        yield* Deferred.fail(entry.deferred, refused("Vault is shutting down.")).pipe(
          Effect.ignore,
        );
      }
      pendingRequests.clear();
    }),
  );

  const refreshProtonPassCliStatus = Effect.fn("OpenBot.refreshProtonPassCliStatus")(function* () {
    if (protonPassCustomCliPath) {
      protonPassCliAvailable = yield* executableOnPath(
        fs,
        path,
        protonPassCustomCliPath,
        env,
        platform,
      );
      protonPassLocalError = protonPassCliAvailable
        ? null
        : `Proton Pass CLI (${protonPassCustomCliPath}) is not installed or not in PATH.`;
      changed();
      return;
    }
    const managed = yield* findManagedProtonPassCli(fs, path, protonPassCliDir, platform);
    protonPassCliAvailable =
      managed !== null || (yield* executableOnPath(fs, path, defaultPassBinary, env, platform));
    protonPassLocalError = protonPassCliAvailable
      ? null
      : `Proton Pass CLI (${defaultPassBinary}) is not installed or not in PATH.`;
    changed();
  });

  const onePasswordStatus = (): OpenBotOnePasswordStatus => {
    const status = onePassword.status();
    const connected = status.state === "connected";
    const cliAvailable =
      status.setup.cli === "ready" || (status.setup.cli === "checking" && opManagedPreinstalled);
    const accountLabel = connected
      ? status.vaultNames.length > 0
        ? status.vaultNames.join(", ")
        : "1Password"
      : null;
    return {
      connected,
      connecting: status.state === "connecting",
      cliAvailable,
      installingCli: status.setup.cli === "installing",
      canInstallCli: status.setup.canInstall,
      cliVersion: status.setup.cliVersion,
      vaultNames: [...status.vaultNames],
      loginCount: status.loginCount,
      accountLabel,
      error: status.error,
    };
  };

  const protonPassStatus = (): OpenBotProtonPassStatus => {
    const pmStatus = protonPass.status();
    const connected = pmStatus.state === "connected";
    const vaultNames = [...pmStatus.vaultNames];
    return {
      connected,
      signingIn: pmStatus.state === "signing-in",
      cliAvailable: protonPassCliAvailable || connected,
      installingCli: protonPassInstallingCli,
      canInstallCli: target !== null,
      signInUrl: pmStatus.signInUrl,
      vaultNames,
      loginCount: pmStatus.loginCount,
      account: connected ? (vaultNames[0] ?? "Proton Pass") : null,
      vaultName: protonPassVaultOverride ?? vaultNames[0] ?? null,
      error: pmStatus.error ?? protonPassLocalError,
    };
  };

  const passwordManagerRoutes = passwordManagers.routes();
  const routerSources = [
    { prefix: "vault:", name: "OpenBot Vault", vault: service.logins },
    { prefix: "bitwarden:", name: "Bitwarden", vault: bitwarden },
    { prefix: "1password:", name: "1Password", vault: onePassword },
    ...passwordManagerRoutes,
  ] as const;
  const routerPrefixes = routerSources.map((source) => source.prefix);
  const logins = passwordVaultRouter(routerSources);

  const snapshot = (): OpenBotVaultSnapshot => {
    const state = service.state();
    const opStatus = onePasswordStatus();
    return {
      status: state.status,
      items: state.items,
      agentScope: state.agentScope ?? true,
      bitwarden: bitwarden.status(),
      onePassword: opStatus,
      onePasswordInstallHint: opStatus.cliAvailable
        ? null
        : onePasswordInstallHintForPlatform(platform),
      protonPass: protonPassStatus(),
      pendingSecretRequests: Array.from(pendingRequests.values(), (entry) => entry.request),
    };
  };

  const requestSecretApproval = Effect.fn("OpenBot.requestSecretApproval")(function* (
    input: RequestSecretApprovalInput,
  ): Effect.fn.Return<SecretApprovalDecision, OpenBotChannelError> {
    const id = yield* random.uuidV4();
    const now = yield* DateTime.now;
    const request: OpenBotVaultSecretRequest = {
      id,
      kind: input.kind,
      agentId: input.agentId,
      website: input.website ?? null,
      itemId: input.itemId ?? null,
      label: input.label,
      reason: input.reason,
      fields: [...(input.fields ?? [])],
      createdAt: DateTime.formatIso(now),
      status: "pending",
    };
    const deferred = yield* Deferred.make<SecretApprovalDecision, OpenBotChannelError>();
    pendingRequests.set(id, { request, deferred });
    changed();

    const timeoutMs = input.timeoutMs ?? DEFAULT_SECRET_APPROVAL_TIMEOUT_MS;
    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.flatMap((result) =>
        Effect.fromOption(result).pipe(
          Effect.mapError(() => refused("Secret approval request timed out.")),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingRequests.delete(id)) {
            changed();
          }
        }),
      ),
    );
  });

  const resolveLoginById = Effect.fn("OpenBot.resolveLoginById")(function* (
    loginId: string,
    website: string,
    agentId: string,
  ): Effect.fn.Return<ZeroExposureLoginResolution, OpenBotChannelError> {
    const isPrefixed = routerPrefixes.some((prefix) => loginId.startsWith(prefix));
    if (isPrefixed) {
      const origin = normalizeOrigin(website);
      const candidates = yield* logins
        .loginsFor(origin, agentId)
        .pipe(Effect.mapError((cause) => refused(stated(cause))));
      const matched = candidates?.find((entry) => entry.id === loginId);
      const password = yield* logins
        .secretFor(loginId, origin, "password", agentId)
        .pipe(Effect.mapError((cause) => refused(stated(cause))));
      if (!password) {
        return yield* refused("Login password could not be resolved for this site.");
      }
      const totp = matched?.hasOneTimePassword
        ? yield* logins
            .secretFor(loginId, origin, "totp", agentId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      const username = matched?.username ?? "";
      return {
        itemId: loginId,
        website: origin,
        username,
        hasPassword: password.length > 0,
        twoStepCode: totp,
        injectValues: {
          username,
          password,
          totp,
        },
      };
    }

    const allowedLogin = service.items
      .listForAgent(agentId)
      .logins.find((entry) => entry.id === loginId);
    if (!allowedLogin) {
      return yield* refused("Login not found or not accessible to this agent.");
    }
    const password = yield* Effect.try({
      try: () => service.reveal({ id: allowedLogin.id, field: "password" }),
      catch: (cause) => refused(stated(cause)),
    });
    const totp = allowedLogin.hasTwoStepKey
      ? yield* service.logins
          .secretFor(allowedLogin.id, allowedLogin.website, "totp", agentId)
          .pipe(Effect.orElseSucceed(() => null))
      : null;
    return {
      itemId: allowedLogin.id,
      website: allowedLogin.website,
      username: allowedLogin.username,
      hasPassword: password.length > 0,
      twoStepCode: totp,
      injectValues: {
        username: allowedLogin.username,
        password,
        totp,
      },
    };
  });

  const resolveZeroExposureLogin = Effect.fn("OpenBot.resolveZeroExposureLogin")(function* (
    input: ResolveZeroExposureLoginInput,
  ): Effect.fn.Return<ZeroExposureLoginResolution, OpenBotChannelError> {
    const origin = normalizeOrigin(input.website);
    if (input.itemId) {
      return yield* resolveLoginById(input.itemId, origin, input.agentId);
    }

    const localMatch = service.items
      .listForAgent(input.agentId)
      .logins.find((entry) =>
        websiteMatchesOrigin({ url: entry.website, autofill: "anywhere" }, origin),
      );
    if (localMatch) {
      return yield* resolveLoginById(localMatch.id, origin, input.agentId);
    }

    const externalMatches = yield* logins
      .loginsFor(origin, input.agentId)
      .pipe(Effect.orElseSucceed(() => null));
    if (externalMatches && externalMatches.length > 0) {
      return yield* resolveLoginById(externalMatches[0]!.id, origin, input.agentId);
    }

    const decision = yield* requestSecretApproval({
      kind: "login",
      agentId: input.agentId,
      website: origin,
      itemId: null,
      label: origin || input.website,
      reason: input.reason ?? `Sign in to ${origin || input.website}`,
      fields: ["username", "password"],
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (decision.itemId && !decision.manualSecret) {
      return yield* resolveLoginById(decision.itemId, origin, input.agentId);
    }
    if (!decision.manualSecret) {
      return yield* refused("No login password was supplied.");
    }
    const username = decision.manualUsername ?? "";
    return {
      itemId: decision.itemId,
      website: origin,
      username,
      hasPassword: true,
      twoStepCode: null,
      injectValues: {
        username,
        password: decision.manualSecret,
        totp: null,
      },
    };
  });

  const resolveZeroExposureCard = Effect.fn("OpenBot.resolveZeroExposureCard")(function* (
    input: ResolveZeroExposureCardInput,
  ): Effect.fn.Return<ZeroExposureCardResolution, OpenBotChannelError> {
    const page = normalizeOrigin(input.website);
    const frames = input.frames && input.frames.length > 0 ? input.frames : [page];
    const agentCards = service.items.listForAgent(input.agentId).cards;

    let candidate = input.itemId
      ? agentCards.find((entry) => entry.id === input.itemId)
      : agentCards.find((entry) => service.items.cardFillApproved(entry.id, page, frames));

    if (input.itemId && !candidate) {
      return yield* refused("Card not found or not accessible to this agent.");
    }

    let chosenCardId = candidate?.id ?? null;
    const preApproved =
      chosenCardId !== null && service.items.cardFillApproved(chosenCardId, page, frames);

    if (!preApproved) {
      const decision = yield* requestSecretApproval({
        kind: "card",
        agentId: input.agentId,
        website: page,
        itemId: chosenCardId,
        label: candidate
          ? candidate.label || candidate.nameOnCard || `•••• ${candidate.last4}`
          : `Payment card for ${page}`,
        reason: input.reason ?? `Fill payment card on ${page}`,
        fields: ["number", "nameOnCard", "expMonth", "expYear", "securityCode"],
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
      chosenCardId = decision.itemId ?? chosenCardId;
      if (!chosenCardId) {
        return yield* refused("No payment card was selected.");
      }
      candidate = service.items
        .listForAgent(input.agentId)
        .cards.find((entry) => entry.id === chosenCardId);
      if (!candidate) {
        return yield* refused("Selected payment card is not accessible to this agent.");
      }
      yield* service.items
        .approveCardFill(chosenCardId, page, frames)
        .pipe(Effect.mapError((cause) => refused(stated(cause))));
    }

    if (!chosenCardId || !candidate) {
      return yield* refused("Payment card not found.");
    }
    const secret = service.items.cardSecret(chosenCardId, input.agentId);
    if (!secret) {
      return yield* refused("Card secret is unavailable for this agent.");
    }

    return {
      itemId: chosenCardId,
      website: page,
      label: candidate.label,
      brand: candidate.brand,
      last4: candidate.last4,
      expMonth: secret.expMonth,
      expYear: secret.expYear,
      injectValues: {
        number: secret.number,
        nameOnCard: secret.nameOnCard,
        expMonth: secret.expMonth,
        expYear: secret.expYear,
        securityCode: secret.securityCode,
      },
    };
  });

  const resolveApprovedApiKey = Effect.fn("OpenBot.resolveApprovedApiKey")(function* (
    input: ResolveApprovedApiKeyInput,
  ): Effect.fn.Return<ApprovedApiKeyResolution, OpenBotChannelError> {
    const requestedName = normalizeApiKeyName(input.name);
    const availableKeys = service.items.apiKeys(input.agentId);
    const existing = availableKeys.find(
      (entry) => normalizeApiKeyName(entry.name) === requestedName,
    );
    if (existing) {
      const summaryItem = service
        .state()
        .items.find(
          (item) => item.kind === "apiKey" && normalizeApiKeyName(item.name) === requestedName,
        );
      return {
        itemId: summaryItem?.id ?? null,
        name: existing.name,
        masked: maskSecret(existing.value),
        value: existing.value,
        source: "vault",
      };
    }

    const decision = yield* requestSecretApproval({
      kind: "apiKey",
      agentId: input.agentId,
      website: null,
      itemId: null,
      label: requestedName,
      reason: input.reason,
      fields: ["key"],
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (decision.itemId && !decision.manualSecret) {
      const summaryItem = service
        .state()
        .items.find((item) => item.kind === "apiKey" && item.id === decision.itemId);
      if (!summaryItem || summaryItem.kind !== "apiKey") {
        return yield* refused("Selected Vault item is not an API key.");
      }
      const value = yield* Effect.try({
        try: () => service.reveal({ id: summaryItem.id, field: "key" }),
        catch: (cause) => refused(stated(cause)),
      });
      return {
        itemId: summaryItem.id,
        name: summaryItem.name,
        masked: maskSecret(value),
        value,
        source: "vault",
      };
    }

    if (!decision.manualSecret) {
      return yield* refused("No API key value was provided.");
    }
    return {
      itemId: decision.itemId,
      name: requestedName,
      masked: maskSecret(decision.manualSecret),
      value: decision.manualSecret,
      source: decision.saveToVault ? "vault" : "manual",
    };
  });

  const action = Effect.fn("OpenBot.vaultAction")(function* (
    input: OpenBotVaultAction,
  ): Effect.fn.Return<OpenBotVaultResult, OpenBotChannelError> {
    switch (input._tag) {
      case "save": {
        const parsed = yield* Effect.try({
          try: () => decodeVaultSaveInput(input.item),
          catch: (cause) => refused(stated(cause)),
        });
        yield* service.save(parsed).pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "delete": {
        yield* service.delete(input.id).pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "reveal": {
        const parsed = yield* Effect.try({
          try: () => decodeVaultSecretRequest({ id: input.id, field: input.field }),
          catch: (cause) => refused(stated(cause)),
        });
        const value = yield* Effect.try({
          try: () => service.reveal(parsed),
          catch: (cause) => refused(stated(cause)),
        });
        return { _tag: "secret", value };
      }
      case "codes": {
        const { codes } = yield* service
          .codes()
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "codes", codes };
      }
      case "importCsv": {
        const imported = yield* service
          .importCsv(input.csv)
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        return {
          _tag: "imported",
          imported: imported?.imported ?? 0,
          skipped: imported?.skipped ?? 0,
          snapshot: snapshot(),
        };
      }
      case "reset": {
        yield* service.reset().pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "reload": {
        yield* service.reload();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenConnect": {
        yield* bitwarden
          .connectWithApiKey({
            serverUrl: input.serverUrl,
            clientId: input.clientId,
            clientSecret: input.clientSecret,
            masterPassword: input.masterPassword,
          })
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenDisconnect": {
        yield* bitwarden.disconnect().pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenRefresh": {
        yield* bitwarden.load();
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordConnect": {
        const next = yield* onePassword.connectWithToken(input.serviceAccountToken);
        if (next.state !== "connected") {
          return yield* refused(next.error ?? "Unable to connect 1Password.");
        }
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordDisconnect": {
        yield* onePassword.disconnect().pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordInstallCheck": {
        yield* onePassword.checkSetup();
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordInstallCli": {
        const next = yield* onePassword.installCli();
        changed();
        if (next.error) {
          return yield* refused(next.error);
        }
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassStatus": {
        yield* refreshProtonPassCliStatus();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassConfigure": {
        if (input.vaultName !== undefined) {
          protonPassVaultOverride = input.vaultName.trim() || null;
        }
        if (input.cliPath !== undefined) {
          protonPassCustomCliPath = input.cliPath.trim() || null;
        }
        yield* refreshProtonPassCliStatus();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassConnect": {
        const method = input.extraPassword?.trim()
          ? ({ kind: "extra-password", password: input.extraPassword } as const)
          : input.key?.trim()
            ? ({ kind: "key", key: input.key } as const)
            : ({ kind: "browser" } as const);
        const next = yield* passwordManagers
          .connect({ manager: "protonpass", method })
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        if (next.state === "failed" && next.error) {
          return yield* refused(next.error);
        }
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassCancel": {
        yield* passwordManagers
          .cancel("protonpass")
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassInstallCli": {
        if (protonPassInstallingCli) {
          return { _tag: "state", snapshot: snapshot() };
        }
        yield* Effect.abortSignal.pipe(
          Effect.flatMap((signal) => installProtonPassManaged(signal)),
          Effect.scoped,
          Effect.mapError((cause) => refused(stated(cause))),
        );
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassSync": {
        yield* refreshProtonPassCliStatus();
        if (!protonPassCliAvailable) {
          return yield* refused(
            protonPassLocalError ?? "Proton Pass CLI is not installed or not in PATH.",
          );
        }
        if (!protonPass.connected()) {
          return yield* refused("Connect Proton Pass before syncing.");
        }
        yield* protonPass.load();
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassDisconnect": {
        yield* passwordManagers
          .disconnect("protonpass")
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        protonPassVaultOverride = null;
        protonPassCustomCliPath = null;
        protonPassLocalError = null;
        protonPassCliAvailable =
          (yield* findManagedProtonPassCli(fs, path, protonPassCliDir, platform)) !== null ||
          (yield* executableOnPath(fs, path, defaultPassBinary, env, platform));
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "respondSecretRequest": {
        const entry = pendingRequests.get(input.requestId);
        if (!entry) {
          return yield* refused("Secret request not found or already resolved.");
        }
        if (!input.approved) {
          pendingRequests.delete(input.requestId);
          yield* Deferred.fail(entry.deferred, refused("Secret request was denied by user.")).pipe(
            Effect.ignore,
          );
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }

        let resolvedItemId = input.itemId?.trim() || entry.request.itemId || null;
        const normalizedManualSecret =
          input.manualSecret === undefined ? null : input.manualSecret.replace(/\r\n?/gu, "\n");
        const manualSecret = normalizedManualSecret?.trim() ? normalizedManualSecret : null;
        const manualUsername = input.manualUsername?.trim() ?? null;
        const saveToVault = input.saveToVault === true;

        if (saveToVault && manualSecret) {
          const agent = { id: entry.request.agentId, name: undefined };
          if (
            entry.request.kind === "login" ||
            (entry.request.kind === "vaultItem" && entry.request.website)
          ) {
            const targetSite = entry.request.website || normalizeOrigin(entry.request.label);
            if (targetSite) {
              const saved = yield* service.items
                .saveLogin(
                  {
                    origin: targetSite,
                    username: manualUsername ?? "",
                    password: manualSecret,
                  },
                  agent,
                )
                .pipe(Effect.mapError((cause) => refused(stated(cause))));
              resolvedItemId = saved.id;
            }
          } else if (entry.request.kind === "apiKey" || entry.request.kind === "vaultItem") {
            const saved = yield* service.items
              .saveApiKey(
                {
                  name: normalizeApiKeyName(entry.request.label),
                  key: manualSecret,
                  notes: entry.request.reason,
                },
                agent,
                false,
              )
              .pipe(Effect.mapError((cause) => refused(stated(cause))));
            resolvedItemId = saved.id;
          }
        }

        pendingRequests.delete(input.requestId);

        const decision: SecretApprovalDecision = {
          approved: true,
          requestId: input.requestId,
          itemId: resolvedItemId,
          manualSecret,
          manualUsername,
          saveToVault,
        };
        yield* Deferred.succeed(entry.deferred, decision).pipe(Effect.ignore);
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "dismissSecretRequest": {
        const entry = pendingRequests.get(input.requestId);
        if (entry) {
          pendingRequests.delete(input.requestId);
          yield* Deferred.fail(
            entry.deferred,
            refused("Secret request was dismissed by user."),
          ).pipe(Effect.ignore);
          changed();
        }
        return { _tag: "state", snapshot: snapshot() };
      }
    }
  });

  return {
    service,
    items: service.items,
    logins,
    bitwarden,
    onePassword,
    passwordManagers,
    protonPass,
    snapshot,
    action,
    requestSecretApproval,
    resolveZeroExposureLogin,
    resolveZeroExposureCard,
    resolveApprovedApiKey,
  };
});
