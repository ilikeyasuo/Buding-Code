// oxlint-disable effecttsgo/node-builtin-import -- 1Password CLI integration requires node:child_process.
import * as NodeChildProcess from "node:child_process";
import {
  OpenBotChannelError,
  type OpenBotOnePasswordStatus,
  type OpenBotVaultAction,
  type OpenBotVaultResult,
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
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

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

  const stopVault = service.onChanged(() => changed());
  const stopBitwarden = bitwarden.onChanged(() => changed());
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stopVault();
      stopBitwarden();
    }),
  );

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
    };
  };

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
    }
  });

  return {
    service,
    items: service.items,
    logins,
    bitwarden,
    snapshot,
    action,
  };
});
