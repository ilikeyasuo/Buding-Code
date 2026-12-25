import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  SandboxAuthSyncStatus,
  SandboxHttpsUrl,
  SandboxId,
  type SandboxRecord,
  SandboxStatus,
} from "@t3tools/contracts/sandbox";
import { IsoDateTime, PortSchema, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { PersistenceDecodeError, PersistenceSqlError } from "./Errors.ts";

export type SandboxInstanceRepositoryError = PersistenceSqlError | PersistenceDecodeError;

const SandboxInstanceDbRow = Schema.Struct({
  id: SandboxId,
  name: TrimmedNonEmptyString,
  containerName: TrimmedNonEmptyString,
  loopbackPort: PortSchema,
  tunnelUrl: Schema.NullOr(TrimmedNonEmptyString),
  customHttpsUrl: Schema.NullOr(SandboxHttpsUrl),
  status: SandboxStatus,
  authSyncStatus: SandboxAuthSyncStatus,
  authSyncedAt: Schema.NullOr(IsoDateTime),
  cliVersion: Schema.NullOr(TrimmedNonEmptyString),
  cliSyncedAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const SandboxInstanceRawDbRow = Schema.Struct({
  id: Schema.String,
  name: Schema.Unknown,
  containerName: Schema.Unknown,
  loopbackPort: Schema.Unknown,
  tunnelUrl: Schema.Unknown,
  customHttpsUrl: Schema.Unknown,
  status: Schema.Unknown,
  authSyncStatus: Schema.Unknown,
  authSyncedAt: Schema.Unknown,
  cliVersion: Schema.Unknown,
  cliSyncedAt: Schema.Unknown,
  lastError: Schema.Unknown,
  createdAt: Schema.Unknown,
  updatedAt: Schema.Unknown,
});

const decodeSandboxInstanceRow = Schema.decodeUnknownEffect(SandboxInstanceDbRow);

function toRepositoryError(sqlOperation: string, decodeOperation: string) {
  return (cause: unknown): SandboxInstanceRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(decodeOperation, cause)
      : new PersistenceSqlError({ operation: sqlOperation, cause });
}

export class SandboxInstanceRepository extends Context.Service<
  SandboxInstanceRepository,
  {
    readonly insert: (record: SandboxRecord) => Effect.Effect<void, SandboxInstanceRepositoryError>;
    readonly getById: (
      id: SandboxId,
    ) => Effect.Effect<Option.Option<SandboxRecord>, SandboxInstanceRepositoryError>;
    readonly listAll: () => Effect.Effect<
      ReadonlyArray<SandboxRecord>,
      SandboxInstanceRepositoryError
    >;
    readonly update: (
      record: SandboxRecord,
    ) => Effect.Effect<boolean, SandboxInstanceRepositoryError>;
    readonly deleteById: (id: SandboxId) => Effect.Effect<boolean, SandboxInstanceRepositoryError>;
  }
>()("t3/persistence/SandboxInstances/SandboxInstanceRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertRow = SqlSchema.void({
    Request: SandboxInstanceDbRow,
    execute: (record) =>
      sql`
        INSERT INTO sandbox_instances (
          id,
          name,
          container_name,
          loopback_port,
          tunnel_url,
          custom_https_url,
          status,
          auth_sync_status,
          auth_synced_at,
          cli_version,
          cli_synced_at,
          last_error,
          created_at,
          updated_at
        )
        VALUES (
          ${record.id},
          ${record.name},
          ${record.containerName},
          ${record.loopbackPort},
          ${record.tunnelUrl},
          ${record.customHttpsUrl},
          ${record.status},
          ${record.authSyncStatus},
          ${record.authSyncedAt},
          ${record.cliVersion},
          ${record.cliSyncedAt},
          ${record.lastError},
          ${record.createdAt},
          ${record.updatedAt}
        )
      `,
  });

  const selectColumns = sql`
    SELECT
      id AS "id",
      name AS "name",
      container_name AS "containerName",
      loopback_port AS "loopbackPort",
      tunnel_url AS "tunnelUrl",
      custom_https_url AS "customHttpsUrl",
      status AS "status",
      auth_sync_status AS "authSyncStatus",
      auth_synced_at AS "authSyncedAt",
      cli_version AS "cliVersion",
      cli_synced_at AS "cliSyncedAt",
      last_error AS "lastError",
      created_at AS "createdAt",
      updated_at AS "updatedAt"
    FROM sandbox_instances
  `;

  const getRowById = SqlSchema.findOneOption({
    Request: Schema.Struct({ id: SandboxId }),
    Result: SandboxInstanceRawDbRow,
    execute: ({ id }) => sql`${selectColumns} WHERE id = ${id}`,
  });

  const listAllRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: SandboxInstanceRawDbRow,
    execute: () => sql`${selectColumns} ORDER BY created_at ASC, id ASC`,
  });

  const updateRow = SqlSchema.findAll({
    Request: SandboxInstanceDbRow,
    Result: Schema.Struct({ id: SandboxId }),
    execute: (record) =>
      sql`
        UPDATE sandbox_instances
        SET
          name = ${record.name},
          container_name = ${record.containerName},
          loopback_port = ${record.loopbackPort},
          tunnel_url = ${record.tunnelUrl},
          custom_https_url = ${record.customHttpsUrl},
          status = ${record.status},
          auth_sync_status = ${record.authSyncStatus},
          auth_synced_at = ${record.authSyncedAt},
          cli_version = ${record.cliVersion},
          cli_synced_at = ${record.cliSyncedAt},
          last_error = ${record.lastError},
          updated_at = ${record.updatedAt}
        WHERE id = ${record.id}
        RETURNING id AS "id"
      `,
  });

  const deleteRow = SqlSchema.findAll({
    Request: Schema.Struct({ id: SandboxId }),
    Result: Schema.Struct({ id: SandboxId }),
    execute: ({ id }) =>
      sql`
        DELETE FROM sandbox_instances
        WHERE id = ${id}
        RETURNING id AS "id"
      `,
  });

  const insert = Effect.fn("SandboxInstanceRepository.insert")(function* (record: SandboxRecord) {
    yield* insertRow(record).pipe(
      Effect.mapError(
        toRepositoryError(
          "SandboxInstanceRepository.insert:query",
          "SandboxInstanceRepository.insert:encodeRequest",
        ),
      ),
    );
  });

  const getById = Effect.fn("SandboxInstanceRepository.getById")(function* (id: SandboxId) {
    const rowOption = yield* getRowById({ id }).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        toRepositoryError(
          "SandboxInstanceRepository.getById:query",
          "SandboxInstanceRepository.getById:decodeRow",
        ),
      ),
    );
    return yield* Option.match(rowOption, {
      onNone: () => Effect.succeedNone,
      onSome: (row) =>
        decodeSandboxInstanceRow(row).pipe(
          Effect.mapError((cause) =>
            PersistenceDecodeError.fromSchemaError(
              "SandboxInstanceRepository.getById:decodeRow",
              cause,
            ),
          ),
          Effect.asSome,
        ),
    });
  });

  const listAll = Effect.fn("SandboxInstanceRepository.listAll")(function* () {
    const rows = yield* listAllRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        toRepositoryError(
          "SandboxInstanceRepository.listAll:query",
          "SandboxInstanceRepository.listAll:decodeRows",
        ),
      ),
    );
    return yield* Effect.forEach(rows, (row) =>
      decodeSandboxInstanceRow(row).pipe(
        Effect.mapError((cause) =>
          PersistenceDecodeError.fromSchemaError(
            "SandboxInstanceRepository.listAll:decodeRows",
            cause,
          ),
        ),
      ),
    );
  });

  const update = Effect.fn("SandboxInstanceRepository.update")(function* (record: SandboxRecord) {
    const rows = yield* updateRow(record).pipe(
      Effect.mapError(
        toRepositoryError(
          "SandboxInstanceRepository.update:query",
          "SandboxInstanceRepository.update:decodeRows",
        ),
      ),
    );
    return rows.length > 0;
  });

  const deleteById = Effect.fn("SandboxInstanceRepository.deleteById")(function* (id: SandboxId) {
    const rows = yield* deleteRow({ id }).pipe(
      Effect.mapError(
        toRepositoryError(
          "SandboxInstanceRepository.deleteById:query",
          "SandboxInstanceRepository.deleteById:decodeRows",
        ),
      ),
    );
    return rows.length > 0;
  });

  return SandboxInstanceRepository.of({
    insert,
    getById,
    listAll,
    update,
    deleteById,
  });
});

export const layer = Layer.effect(SandboxInstanceRepository, make);
