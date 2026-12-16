// oxlint-disable effecttsgo/node-builtin-import -- Effect has no API that exports Ed25519 keys as PEM.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export interface CloudMintKeyPair {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
}

/**
 * The relay signs bootstrap requests to environments with this Ed25519 key, and linked
 * environments pin its public key, so it must survive restarts and redeploys.
 */
export const loadOrCreateCloudMintKeyPair = Effect.fn("RelayNode.loadOrCreateCloudMintKeyPair")(
  function* (dataDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const privatePath = path.join(dataDir, "cloud-mint-ed25519.pem");
    if (!(yield* fs.exists(privatePath))) {
      yield* fs.makeDirectory(dataDir, { recursive: true, mode: 0o700 });
      const { privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
      const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      yield* fs.writeFileString(privatePath, pem, { mode: 0o600, flag: "wx" });
      yield* Effect.logInfo("Generated relay signing key", { path: privatePath });
    }
    const privateKeyPem = yield* fs.readFileString(privatePath);
    const publicKeyPem = NodeCrypto.createPublicKey(privateKeyPem)
      .export({ type: "spki", format: "pem" })
      .toString();
    return { privateKeyPem, publicKeyPem } satisfies CloudMintKeyPair;
  },
);
