export {
  OnePasswordConnectorService,
  type OnePasswordClient,
  type OnePasswordCliRunner,
  type OnePasswordConnectorServiceOptions,
} from "./src/main/onepassword-connector-service";
export {
  OnePasswordConnectorStore,
  type OnePasswordConnectorRecord,
} from "./src/main/onepassword-connector-store";
export {
  downloadArchive,
  installOnePasswordCli,
  installedManagedCli,
} from "./src/main/onepassword-cli-installer";
export {
  OnePasswordOperationError,
  onePasswordCall,
  onePasswordDecode,
  toOnePasswordOperationError,
} from "./src/main/onepassword-effects";
export {
  PasswordManagersService,
  allowedSignInPage,
} from "./src/main/password-managers/password-managers-service";
export {
  PasswordManagerError,
  passwordManagerFailure,
  type PasswordManagerDriver,
} from "./src/main/password-managers/driver";
export {
  EncryptedRecordStore,
  type EncryptedRecordStoreOptions,
} from "./src/main/password-managers/encrypted-record-store";
export {
  ProtonPassDriver,
  protonPassRecordSchema,
  type ProtonPassCliResult,
  type ProtonPassCliRunner,
  type ProtonPassDriverOptions,
  type ProtonPassRecord,
} from "./src/main/password-managers/proton-pass-driver";
export { managedProtonPassCli } from "./src/main/password-managers/proton-pass-cli-installer";
export {
  openExtraPasswordPipe,
  type ExtraPasswordAnswer,
  type ExtraPasswordPipe,
} from "./src/main/password-managers/extra-password-pipe";
export type { RuntimeTarget } from "./src/main/provider-runtime-descriptors";
export type { SecretCipher } from "./src/main/provider-credential-store";
export * from "./packages/contracts/src/ipc-onepassword-connector";
export * from "./packages/contracts/src/ipc-password-managers";
