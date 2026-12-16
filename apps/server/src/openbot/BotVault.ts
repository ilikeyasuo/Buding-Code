// oxlint-disable effecttsgo/node-builtin-import -- 1Password and Proton Pass CLI integrations require node:child_process.
import * as NodeChildProcess from "node:child_process";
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
  type PasswordVault,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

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

interface ProtonPassConfig {
  readonly connected: boolean;
  readonly vaultName: string | null;
  readonly cliPath: string | null;
  readonly account: string | null;
}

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

const checkCliAvailable = (
  binary: string,
  args: readonly string[] = ["--version"],
): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const child = NodeChildProcess.execFile(
      binary,
      [...args],
      {
        timeout: 5_000,
        maxBuffer: 512 * 1024,
        env: {
          ...process.env,
          PROTON_PASS_NO_UPDATE_CHECK: "1",
          PROTON_PASS_DISABLE_TELEMETRY: "1",
        },
      },
      (error) => {
        resume(Effect.succeed(!error));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const runOpCli = (
  token: string,
  args: readonly string[],
): Effect.Effect<string, PasswordVaultError> =>
  Effect.callback<string, PasswordVaultError>((resume) => {
    const child = NodeChildProcess.execFile(
      "op",
      [...args],
      {
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, OP_SERVICE_ACCOUNT_TOKEN: token },
      },
      (error, stdout, stderr) => {
        if (error) {
          resume(
            Effect.fail(
              new PasswordVaultError({
                cause: new Error(stderr?.trim() || error.message || "1Password CLI failed."),
              }),
            ),
          );
          return;
        }
        resume(Effect.succeed(stdout ?? ""));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const runPassCli = (
  executable: string,
  args: readonly string[],
): Effect.Effect<string, PasswordVaultError> =>
  Effect.callback<string, PasswordVaultError>((resume) => {
    const child = NodeChildProcess.execFile(
      executable,
      [...args],
      {
        timeout: 20_000,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          PROTON_PASS_NO_UPDATE_CHECK: "1",
          PROTON_PASS_DISABLE_TELEMETRY: "1",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const message =
            (error as NodeJS.ErrnoException).code === "ENOENT"
              ? `Proton Pass CLI (${executable}) was not found.`
              : stderr?.trim() || error.message || "Proton Pass CLI failed.";
          resume(Effect.fail(new PasswordVaultError({ cause: new Error(message) })));
          return;
        }
        resume(Effect.succeed(stdout ?? ""));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
  secret.length <= 8 ? "••••" : `${secret.slice(0, 4)}••••${secret.slice(-4)}`;

const extractProtonPassVaults = (raw: string): string[] => {
  try {
    const parsed = parseJsonUnknown(raw);
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed)
        ? ((Object.values(parsed).find(Array.isArray) as unknown[] | undefined) ?? [])
        : [];
    return list.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const name = entry.name ?? entry.title;
      return typeof name === "string" && name.trim() ? [name.trim()] : [];
    });
  } catch {
    return raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("-") && !/^name\b/iu.test(line));
  }
};

interface ParsedProtonLogin {
  readonly kind: "login";
  readonly website: string;
  readonly username: string;
  readonly password: string;
  readonly twoStepKey: string | null;
  readonly notes: string;
}

interface ParsedProtonApiKey {
  readonly kind: "apiKey";
  readonly name: string;
  readonly key: string;
  readonly notes: string;
}

type ParsedProtonItem = ParsedProtonLogin | ParsedProtonApiKey;

const extractNestedProtonFields = (node: unknown) => {
  let username = "";
  let email = "";
  let password = "";
  let totp: string | null = null;
  let note = "";
  let apiKey = "";
  const urls: string[] = [];

  const visit = (current: unknown, depth: number): void => {
    if (depth > 8) return;
    if (Array.isArray(current)) {
      for (const child of current) visit(child, depth + 1);
      return;
    }
    if (!isRecord(current)) return;
    for (const [key, value] of Object.entries(current)) {
      if (key === "urls" && Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string" && item.trim()) urls.push(item.trim());
        }
      } else if (
        (key === "url" || key === "website") &&
        typeof value === "string" &&
        value.trim()
      ) {
        urls.push(value.trim());
      } else if (key === "username" && typeof value === "string" && value && !username) {
        username = value;
      } else if (key === "email" && typeof value === "string" && value && !email) {
        email = value;
      } else if (key === "password" && typeof value === "string" && value && !password) {
        password = value;
      } else if (
        (key === "totp_uri" || key === "totp" || key === "twoStepKey") &&
        typeof value === "string" &&
        value &&
        !totp
      ) {
        totp = value;
      } else if ((key === "note" || key === "notes") && typeof value === "string" && !note) {
        note = value;
      } else if (
        (key === "api_key" || key === "apiKey" || key === "key") &&
        typeof value === "string" &&
        value &&
        !apiKey
      ) {
        apiKey = value;
      } else {
        visit(value, depth + 1);
      }
    }
  };
  visit(node, 0);
  return {
    username: username || email,
    password,
    totp,
    note,
    apiKey,
    urls,
  };
};

const extractProtonPassItems = (raw: string): ParsedProtonItem[] => {
  let parsed: unknown;
  try {
    parsed = parseJsonUnknown(raw);
  } catch {
    return [];
  }
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed)
      ? ((Object.values(parsed).find(Array.isArray) as unknown[] | undefined) ?? [])
      : [];
  const results: ParsedProtonItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const state = entry.state;
    if (
      state !== undefined &&
      state !== null &&
      state !== 1 &&
      !(typeof state === "string" && /^active$/iu.test(state))
    ) {
      continue;
    }
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const fields = extractNestedProtonFields(entry);
    if (fields.urls.length > 0 && fields.password) {
      const website = fields.urls[0]!;
      results.push({
        kind: "login",
        website: /^https?:\/\//iu.test(website) ? website : `https://${website}`,
        username: fields.username,
        password: fields.password,
        twoStepKey: fields.totp,
        notes: fields.note || title,
      });
      continue;
    }
    if (fields.apiKey && title) {
      results.push({
        kind: "apiKey",
        name: normalizeApiKeyName(title),
        key: fields.apiKey,
        notes: fields.note,
      });
    }
  }
  return results;
};

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const isPasswordVaultError = Schema.is(PasswordVaultError);
const stated = (cause: unknown) =>
  isPasswordVaultError(cause)
    ? cause.cause instanceof Error
      ? cause.cause.message
      : String(cause.cause)
    : cause instanceof Error
      ? cause.message
      : String(cause);

export const makeBotVault = Effect.fn("OpenBot.vault")(function* (
  stateDir: string,
  changed: () => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-vault-key", 32);
  const cipher = routineCipher(key);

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

  const pendingRequests = new Map<string, PendingSecretEntry>();

  const stopVault = service.onChanged(() => changed());
  const stopBitwarden = bitwarden.onChanged(() => changed());
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      stopVault();
      stopBitwarden();
      for (const entry of pendingRequests.values()) {
        yield* Deferred.fail(entry.deferred, refused("Vault is shutting down.")).pipe(
          Effect.ignore,
        );
      }
      pendingRequests.clear();
    }),
  );

  // 1Password CLI status & persisted token
  let opCliAvailable = yield* checkCliAvailable("op", ["--version"]);
  const opFilePath = path.join(stateDir, "openbot-onepassword.json");
  let opRecord: { readonly token: string; readonly accountLabel: string } | null = null;
  let opError: string | null = null;
  if (yield* fs.exists(opFilePath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(opFilePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      opRecord = yield* Effect.try({
        try: () => {
          const env = parseJsonUnknown(raw) as { version?: number; record?: string };
          if (env.version !== 1 || typeof env.record !== "string") return null;
          const plain = cipher.decrypt(Buffer.from(env.record, "base64"));
          const parsed = parseJsonUnknown(plain) as { token?: unknown; accountLabel?: unknown };
          if (typeof parsed.token !== "string" || !parsed.token) return null;
          return {
            token: parsed.token,
            accountLabel:
              typeof parsed.accountLabel === "string" ? parsed.accountLabel : "1Password",
          };
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
    }
  }

  // Proton Pass CLI status & persisted config
  const ppFilePath = path.join(stateDir, "openbot-protonpass.json");
  let ppConfig: ProtonPassConfig = {
    connected: false,
    vaultName: null,
    cliPath: null,
    account: null,
  };
  let ppError: string | null = null;
  if (yield* fs.exists(ppFilePath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(ppFilePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const loaded = yield* Effect.try({
        try: () => {
          const env = parseJsonUnknown(raw) as { version?: number; record?: string };
          if (env.version !== 1 || typeof env.record !== "string") return null;
          const plain = cipher.decrypt(Buffer.from(env.record, "base64"));
          const parsed = parseJsonUnknown(plain) as Record<string, unknown>;
          return {
            connected: parsed.connected === true,
            vaultName: typeof parsed.vaultName === "string" ? parsed.vaultName : null,
            cliPath: typeof parsed.cliPath === "string" ? parsed.cliPath : null,
            account: typeof parsed.account === "string" ? parsed.account : null,
          } satisfies ProtonPassConfig;
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (loaded) ppConfig = loaded;
    }
  }
  let ppCliAvailable = yield* checkCliAvailable(ppConfig.cliPath || "pass-cli", ["--version"]);
  if (!ppCliAvailable) {
    ppConfig = { ...ppConfig, connected: false };
  }

  const persistProtonPassConfig = Effect.fn("OpenBot.persistProtonPass")(
    function* () {
      const encrypted = cipher.encrypt(encodeJsonUnknown(ppConfig)).toString("base64");
      yield* fs.makeDirectory(path.dirname(ppFilePath), { recursive: true });
      yield* fs.writeFileString(ppFilePath, encodeJsonUnknown({ version: 1, record: encrypted }));
    },
    Effect.mapError(() => refused("Could not save Proton Pass configuration.")),
  );

  const refreshProtonPassStatus = Effect.fn("OpenBot.refreshProtonPassStatus")(function* () {
    const executable = ppConfig.cliPath?.trim() || "pass-cli";
    ppCliAvailable = yield* checkCliAvailable(executable, ["--version"]);
    if (!ppCliAvailable) {
      ppConfig = { ...ppConfig, connected: false };
      ppError = `Proton Pass CLI (${executable}) is not installed or not in PATH.`;
      changed();
      return;
    }
    const vaultRaw = yield* runPassCli(executable, ["vault", "list", "--output", "json"]).pipe(
      Effect.catch(() => runPassCli(executable, ["vault", "list"])),
      Effect.result,
    );
    if (Result.isFailure(vaultRaw)) {
      ppConfig = { ...ppConfig, connected: false };
      ppError = stated(vaultRaw.failure);
      changed();
      return;
    }
    const vaults = extractProtonPassVaults(vaultRaw.success);
    const infoRaw = yield* runPassCli(executable, ["info"]).pipe(Effect.orElseSucceed(() => ""));
    const emailMatch = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu.exec(infoRaw);
    ppConfig = {
      ...ppConfig,
      connected: true,
      account: emailMatch?.[0] ?? ppConfig.account ?? "Proton Pass",
      vaultName: ppConfig.vaultName || vaults[0] || null,
    };
    ppError = null;
    yield* persistProtonPassConfig().pipe(Effect.ignore);
    changed();
  });

  const onePasswordVault: PasswordVault = {
    connected: () => opRecord !== null,
    loginsFor: Effect.fn("OpenBot.onePasswordLoginsFor")(function* (origin: string) {
      if (!opRecord) return null;
      const raw = yield* runOpCli(opRecord.token, [
        "item",
        "list",
        "--categories",
        "Login",
        "--format",
        "json",
      ]);
      const items = yield* Effect.try({
        try: () =>
          parseJsonUnknown(raw) as Array<{
            id?: string;
            title?: string;
            additional_information?: string;
            urls?: Array<{ href?: string }>;
          }>,
        catch: () => [],
      }).pipe(Effect.orElseSucceed(() => []));
      return items
        .filter(
          (item) =>
            typeof item.id === "string" &&
            (item.urls ?? []).some(
              (u) =>
                typeof u.href === "string" &&
                websiteMatchesOrigin({ url: u.href, autofill: "anywhere" }, origin),
            ),
        )
        .map((item) => ({
          id: String(item.id),
          title: item.title ?? String(item.id),
          username: item.additional_information ?? null,
          hasOneTimePassword: false,
        }));
    }),
    secretFor: Effect.fn("OpenBot.onePasswordSecretFor")(function* (
      loginId: string,
      _origin: string,
      kind: "password" | "totp",
    ) {
      if (!opRecord) return null;
      if (kind === "totp") {
        const code = yield* runOpCli(opRecord.token, ["item", "get", loginId, "--otp"]).pipe(
          Effect.orElseSucceed(() => ""),
        );
        return code.trim() || null;
      }
      const raw = yield* runOpCli(opRecord.token, ["item", "get", loginId, "--format", "json"]);
      const parsed = yield* Effect.try({
        try: () =>
          parseJsonUnknown(raw) as {
            fields?: Array<{ id?: string; purpose?: string; value?: string }>;
          },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      const password =
        parsed?.fields?.find((f) => f.purpose === "PASSWORD" || f.id === "password")?.value ?? "";
      return password || null;
    }),
  };

  const onePasswordStatus = (): OpenBotOnePasswordStatus => ({
    connected: opRecord !== null,
    accountLabel: opRecord?.accountLabel ?? null,
    error: opError,
  });

  const protonPassStatus = (): OpenBotProtonPassStatus => ({
    connected: ppConfig.connected,
    cliAvailable: ppCliAvailable,
    account: ppConfig.account,
    vaultName: ppConfig.vaultName,
    error: ppError,
  });

  const logins = passwordVaultRouter([
    { prefix: "vault:", name: "OpenBot Vault", vault: service.logins },
    { prefix: "bitwarden:", name: "Bitwarden", vault: bitwarden },
    { prefix: "1password:", name: "1Password", vault: onePasswordVault },
  ]);

  const snapshot = (): OpenBotVaultSnapshot => {
    const state = service.state();
    return {
      status: state.status,
      items: state.items,
      agentScope: state.agentScope ?? true,
      bitwarden: bitwarden.status(),
      onePassword: onePasswordStatus(),
      onePasswordInstallHint: opCliAvailable ? null : onePasswordInstallHintForPlatform(platform),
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
    const isPrefixed =
      loginId.startsWith("vault:") ||
      loginId.startsWith("bitwarden:") ||
      loginId.startsWith("1password:");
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
        const token = input.serviceAccountToken.trim();
        const raw = yield* runOpCli(token, ["whoami", "--format", "json"]).pipe(
          Effect.mapError((cause) => {
            opError = stated(cause);
            changed();
            return refused(opError);
          }),
        );
        const parsed = (yield* Effect.try({
          try: () => parseJsonUnknown(raw) as { email?: string; url?: string; user_uuid?: string },
          catch: () => ({}),
        }).pipe(Effect.orElseSucceed(() => ({})))) as {
          email?: string;
          url?: string;
          user_uuid?: string;
        };
        const accountLabel = parsed.email || parsed.url || "1Password Service Account";
        opCliAvailable = true;
        opError = null;
        opRecord = { token, accountLabel };
        const encrypted = cipher.encrypt(encodeJsonUnknown(opRecord)).toString("base64");
        yield* fs
          .makeDirectory(path.dirname(opFilePath), { recursive: true })
          .pipe(Effect.mapError(() => refused("Could not save 1Password credentials.")));
        yield* fs
          .writeFileString(opFilePath, encodeJsonUnknown({ version: 1, record: encrypted }))
          .pipe(Effect.mapError(() => refused("Could not save 1Password credentials.")));
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordDisconnect": {
        opRecord = null;
        opError = null;
        if (yield* fs.exists(opFilePath).pipe(Effect.orElseSucceed(() => false))) {
          yield* fs.remove(opFilePath).pipe(Effect.ignore);
        }
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordInstallCheck": {
        opCliAvailable = yield* checkCliAvailable("op", ["--version"]);
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassStatus": {
        yield* refreshProtonPassStatus();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassConfigure": {
        const nextVaultName =
          input.vaultName !== undefined ? input.vaultName.trim() || null : ppConfig.vaultName;
        const nextCliPath =
          input.cliPath !== undefined ? input.cliPath.trim() || null : ppConfig.cliPath;
        ppConfig = {
          ...ppConfig,
          vaultName: nextVaultName,
          cliPath: nextCliPath,
        };
        yield* persistProtonPassConfig();
        yield* refreshProtonPassStatus();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassSync": {
        const executable = ppConfig.cliPath?.trim() || "pass-cli";
        ppCliAvailable = yield* checkCliAvailable(executable, ["--version"]);
        if (!ppCliAvailable) {
          ppConfig = { ...ppConfig, connected: false };
          ppError = `Proton Pass CLI (${executable}) is not installed or not in PATH.`;
          changed();
          return yield* refused(ppError);
        }
        const args = ["item", "list", "--output", "json"];
        if (ppConfig.vaultName) {
          args.push("--vault-name", ppConfig.vaultName);
        }
        const raw = yield* runPassCli(executable, args).pipe(
          Effect.mapError((cause) => {
            ppError = stated(cause);
            changed();
            return refused(ppError);
          }),
        );
        const parsedItems = extractProtonPassItems(raw);
        const protonOrigin = { id: "protonpass", name: "protonpass" } as const;
        for (const item of parsedItems) {
          if (item.kind === "login") {
            yield* service.items
              .addEntered(
                {
                  kind: "login",
                  id: null,
                  website: item.website,
                  username: item.username,
                  password: item.password,
                  notes: item.notes,
                  ...(item.twoStepKey ? { twoStepKey: item.twoStepKey } : {}),
                },
                protonOrigin,
              )
              .pipe(Effect.ignore);
          } else {
            yield* service.items
              .saveApiKey(
                {
                  name: item.name,
                  key: item.key,
                  notes: item.notes,
                },
                protonOrigin,
                false,
              )
              .pipe(Effect.ignore);
          }
        }
        ppConfig = { ...ppConfig, connected: true };
        ppError = null;
        yield* persistProtonPassConfig().pipe(Effect.ignore);
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassDisconnect": {
        ppConfig = {
          connected: false,
          vaultName: null,
          cliPath: null,
          account: null,
        };
        ppError = null;
        if (yield* fs.exists(ppFilePath).pipe(Effect.orElseSucceed(() => false))) {
          yield* fs.remove(ppFilePath).pipe(Effect.ignore);
        }
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "respondSecretRequest": {
        const entry = pendingRequests.get(input.requestId);
        if (!entry) {
          return yield* refused("Secret request not found or already resolved.");
        }
        pendingRequests.delete(input.requestId);

        if (!input.approved) {
          yield* Deferred.fail(entry.deferred, refused("Secret request was denied by user.")).pipe(
            Effect.ignore,
          );
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }

        let resolvedItemId = input.itemId?.trim() || entry.request.itemId || null;
        const manualSecret = input.manualSecret?.trim() ? input.manualSecret : null;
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
    snapshot,
    action,
    requestSecretApproval,
    resolveZeroExposureLogin,
    resolveZeroExposureCard,
    resolveApprovedApiKey,
  };
});
