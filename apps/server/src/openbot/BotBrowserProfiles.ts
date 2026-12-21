// oxlint-disable effecttsgo/global-timers -- Raw TCP/TLS proxy handshake timeouts run inside Promise RelayExit callbacks outside the Effect runtime.
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";
import {
  OpenBotChannelError,
  type OpenBotAgentBrowserProfile,
  type OpenBotBrowserProfile,
  type OpenBotBrowserProfilesAction,
  type OpenBotBrowserProfilesResult,
  type OpenBotBrowserProfilesSnapshot,
  type OpenBotBrowserProxy,
} from "@t3tools/contracts";
import {
  BROWSER_PROFILE_HUES,
  BrowserProfileStore,
  BrowserProxyStore,
  browserProxyAddressText,
  nextBrowserProfileHue,
  openBrowserProxyRelay,
  parseBrowserProxyAddress,
  socksExit,
  type BrowserProxyConnection,
  type BrowserProxyRecord,
  type BrowserProxyRelay,
  type OpenBotDatabase,
  type RelayExit,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import {
  registerBrowserProfileProxyResolver,
  type ResolvedBrowserProfileProxy,
} from "../preview/ServerBrowserContexts.ts";
import { runOpenBotMigrations } from "./OpenBotMigrations.ts";
import { routineCipher } from "./routineCipher.ts";

const PROXY_CONNECT_TIMEOUT_MS = 20_000;
const PROXY_HEAD_MAX_BYTES = 64 * 1024;

const formatProxyHost = (host: string): string => {
  const unbracketed = host.replace(/^\[(.*)\]$/u, "$1");
  return unbracketed.includes(":") ? `[${unbracketed}]` : unbracketed;
};

const httpProxyExit = (upstream: {
  readonly scheme: "http" | "https";
  readonly host: string;
  readonly port: number;
  readonly username: string | null;
  readonly password: string | null;
}): RelayExit => {
  return async (target, signal) => {
    const rawHost = upstream.host.replace(/^\[(.*)\]$/u, "$1");
    const socket =
      upstream.scheme === "https"
        ? NodeTls.connect({ host: rawHost, port: upstream.port, servername: rawHost })
        : NodeNet.connect({ host: rawHost, port: upstream.port });
    socket.setNoDelay(true);
    const abort = () => socket.destroy(new Error("The proxy connection was stopped."));
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) abort();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("The HTTP proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        const onConnect = () => {
          clearTimeout(timer);
          socket.off("error", onError);
          resolve();
        };
        const onError = (error: Error) => {
          clearTimeout(timer);
          socket.off(upstream.scheme === "https" ? "secureConnect" : "connect", onConnect);
          reject(error);
        };
        socket.once(upstream.scheme === "https" ? "secureConnect" : "connect", onConnect);
        socket.once("error", onError);
      });
      const authority = `${formatProxyHost(target.host)}:${target.port}`;
      const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
      if (upstream.username !== null) {
        const basic = Buffer.from(`${upstream.username}:${upstream.password ?? ""}`).toString(
          "base64",
        );
        lines.push(`Proxy-Authorization: Basic ${basic}`);
      }
      lines.push("Proxy-Connection: Keep-Alive", "", "");
      const early = await new Promise<Buffer>((resolve, reject) => {
        let data = Buffer.alloc(0);
        const done = (error: Error | null, remainder?: Buffer) => {
          socket.off("data", onData);
          socket.off("error", onError);
          socket.off("close", onClose);
          clearTimeout(timer);
          if (error) return reject(error);
          socket.pause();
          resolve(remainder ?? Buffer.alloc(0));
        };
        const onData = (chunk: Buffer) => {
          data = Buffer.concat([data, chunk]);
          const end = data.indexOf("\r\n\r\n");
          if (end < 0) {
            if (data.length > PROXY_HEAD_MAX_BYTES) {
              done(new Error("The HTTP proxy response header was too large."));
            }
            return;
          }
          const statusLine = data.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
          if (!/^HTTP\/1\.[01]\s+200\b/u.test(statusLine)) {
            done(new Error(`The HTTP proxy refused CONNECT (${statusLine.trim()}).`));
            return;
          }
          done(null, data.subarray(end + 4));
        };
        const onError = (error: Error) => done(error);
        const onClose = () => done(new Error("The HTTP proxy closed the connection."));
        const timer = setTimeout(
          () => done(new Error("The HTTP proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        socket.on("data", onData);
        socket.on("error", onError);
        socket.on("close", onClose);
        socket.write(lines.join("\r\n"), "latin1");
      });
      return { stream: socket, early };
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
};

const unauthSocks5Exit = (upstream: {
  readonly host: string;
  readonly port: number;
}): RelayExit => {
  return async (target, signal) => {
    const rawHost = upstream.host.replace(/^\[(.*)\]$/u, "$1");
    const socket = NodeNet.connect({ host: rawHost, port: upstream.port });
    socket.setNoDelay(true);
    const abort = () => socket.destroy(new Error("The SOCKS5 connection was stopped."));
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) abort();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("The SOCKS5 proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      const hostBytes = Buffer.from(target.host);
      if (hostBytes.length === 0 || hostBytes.length > 255) {
        throw new Error("Invalid SOCKS5 target host.");
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(target.port);
      const early = await new Promise<Buffer>((resolve, reject) => {
        let data = Buffer.alloc(0);
        let stage = 0;
        const done = (error: Error | null) => {
          socket.off("data", onData);
          socket.off("error", onError);
          socket.off("close", onClose);
          clearTimeout(timer);
          if (error) return reject(error);
          socket.pause();
          resolve(data);
        };
        const onData = (chunk: Buffer) => {
          data = Buffer.concat([data, chunk]);
          for (;;) {
            if (stage === 0) {
              if (data.length < 2) return;
              if (data[0] !== 0x05 || data[1] !== 0x00) {
                done(new Error("The SOCKS5 proxy refused unauthenticated connection."));
                return;
              }
              data = data.subarray(2);
              stage = 1;
              socket.write(
                Buffer.concat([
                  Buffer.from([0x05, 0x01, 0x00, 0x03, hostBytes.length]),
                  hostBytes,
                  portBuf,
                ]),
              );
              continue;
            }
            if (data.length < 5) return;
            if (data[0] !== 0x05 || data[1] !== 0x00) {
              done(new Error("The SOCKS5 proxy refused the request."));
              return;
            }
            const addrLen =
              data[3] === 0x01
                ? 4
                : data[3] === 0x04
                  ? 16
                  : data[3] === 0x03
                    ? 1 + (data[4] ?? 0)
                    : -1;
            if (addrLen < 0) {
              done(new Error("The SOCKS5 proxy returned an unknown address type."));
              return;
            }
            const total = 4 + addrLen + 2;
            if (data.length < total) return;
            data = data.subarray(total);
            done(null);
            return;
          }
        };
        const onError = (error: Error) => done(error);
        const onClose = () => done(new Error("The SOCKS5 proxy closed the connection."));
        const timer = setTimeout(
          () => done(new Error("The SOCKS5 proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        socket.on("data", onData);
        socket.on("error", onError);
        socket.on("close", onClose);
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
      });
      return { stream: socket, early };
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
};

const BROWSER_PROFILE_LIMIT = 100;
const BROWSER_PROXY_LIMIT = 50;
const PROFILE_PARTITION_PREFIX = "persist:openbot-browser-profile-";

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const normalizeProfileNameKey = (name: string): string =>
  name
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase();

const isBrowserProfileHue = (hue: number): hue is (typeof BROWSER_PROFILE_HUES)[number] =>
  (BROWSER_PROFILE_HUES as readonly number[]).includes(hue);

export const makeBotBrowserProfiles = Effect.fn("OpenBot.browserProfiles")(function* (
  database: OpenBotDatabase,
  changed: () => void,
) {
  const secrets = yield* ServerSecretStore;
  const services = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(services);
  const key = yield* secrets.getOrCreateRandom("openbot-browser-proxy-key", 32);
  const cipher = routineCipher(key);
  const profileStore = new BrowserProfileStore(database);
  const proxyStore = new BrowserProxyStore(database);
  const lock = Semaphore.makeUnsafe(1);
  const db = database.connection;
  runOpenBotMigrations(db);

  const stmtAgentList = db.prepare(
    `SELECT agent_id, kind, profile_id FROM t3_openbot_agent_browser_profiles`,
  );
  const stmtAgentUpsert = db.prepare(
    `INSERT INTO t3_openbot_agent_browser_profiles (agent_id, kind, profile_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       kind = excluded.kind,
       profile_id = excluded.profile_id,
       updated_at = excluded.updated_at`,
  );
  const stmtAgentResetProfile = db.prepare(
    `UPDATE t3_openbot_agent_browser_profiles
        SET kind = 'shared', profile_id = NULL, updated_at = ?
      WHERE kind = 'profile' AND profile_id = ?`,
  );

  const activeRelays = new Map<string, BrowserProxyRelay>();
  let proxyRevision = 0;

  const releaseRelay = Effect.fn("OpenBot.browserProxyReleaseRelay")(function* (profileId: string) {
    const existing = activeRelays.get(profileId);
    if (!existing) return;
    activeRelays.delete(profileId);
    yield* existing.close.pipe(Effect.ignore);
  });

  const releaseAllRelays = Effect.fn("OpenBot.browserProxyReleaseAllRelays")(function* () {
    const relays = [...activeRelays.values()];
    activeRelays.clear();
    for (const relay of relays) {
      yield* relay.close.pipe(Effect.ignore);
    }
  });

  const toProxyView = (record: BrowserProxyRecord): OpenBotBrowserProxy =>
    record.kind === "address"
      ? {
          kind: "address",
          id: record.id,
          scheme: record.scheme,
          host: record.host,
          port: record.port,
          username: record.username,
          hasPassword: record.hasPassword,
          address: browserProxyAddressText(record),
        }
      : {
          kind: "computer",
          id: record.id,
          memberId: record.memberId,
        };

  const toProfileView = (
    record: { readonly id: string; readonly name: string; readonly hue: number },
    assignments: ReadonlyMap<string, string>,
  ): OpenBotBrowserProfile => ({
    id: record.id,
    name: record.name,
    hue: record.hue,
    partition: `${PROFILE_PARTITION_PREFIX}${record.id}`,
    proxyId: assignments.get(record.id) ?? null,
  });

  const readAgentProfiles = (): Record<string, OpenBotAgentBrowserProfile> => {
    const rows = stmtAgentList.all() as Array<Record<string, unknown>>;
    const out: Record<string, OpenBotAgentBrowserProfile> = {};
    for (const row of rows) {
      const agentId = typeof row.agent_id === "string" ? row.agent_id : "";
      if (!agentId) continue;
      const kind = typeof row.kind === "string" ? row.kind : "";
      if (kind === "profile" && typeof row.profile_id === "string" && row.profile_id.length > 0) {
        out[agentId] = { kind: "profile", profileId: row.profile_id };
      } else if (kind === "agent") {
        out[agentId] = { kind: "agent" };
      } else if (kind === "shared") {
        out[agentId] = { kind: "shared" };
      }
    }
    return out;
  };

  const snapshot = (): OpenBotBrowserProfilesSnapshot => {
    const assignmentsMap = proxyStore.assignments();
    const assignments: Record<string, string> = {};
    for (const [profileId, proxyId] of assignmentsMap.entries()) {
      assignments[profileId] = proxyId;
    }
    return {
      profiles: profileStore.list().map((entry) => toProfileView(entry, assignmentsMap)),
      proxies: proxyStore.list().map(toProxyView),
      assignments,
      agentProfiles: readAgentProfiles(),
    };
  };

  const connectionForProfile = (profileId: string): BrowserProxyConnection | null => {
    const proxyId = proxyStore.proxyOfProfile(profileId);
    if (!proxyId) return null;
    const record = proxyStore.get(proxyId);
    if (!record) return null;
    if (record.kind === "computer") {
      return { kind: "computer", proxyId: record.id, memberId: record.memberId };
    }
    const encrypted = proxyStore.password(record.id);
    let password: string | null = null;
    if (encrypted && encrypted.byteLength > 0) {
      try {
        password = cipher.decrypt(Buffer.from(encrypted));
      } catch {
        password = null;
      }
    }
    return {
      kind: "address",
      proxyId: record.id,
      scheme: record.scheme,
      host: record.host,
      port: record.port,
      username: record.username,
      password,
    };
  };

  const openRelayForProfile = Effect.fn("OpenBot.browserProxyOpenRelay")(function* (
    profileId: string,
  ): Effect.fn.Return<BrowserProxyRelay | null, OpenBotChannelError> {
    const existing = activeRelays.get(profileId);
    if (existing) return existing;
    const conn = connectionForProfile(profileId);
    if (!conn || conn.kind !== "address") return null;
    const exit: RelayExit =
      conn.scheme === "socks5"
        ? conn.username !== null
          ? socksExit({
              host: conn.host,
              port: conn.port,
              username: conn.username,
              password: conn.password ?? "",
            })
          : unauthSocks5Exit({ host: conn.host, port: conn.port })
        : httpProxyExit({
            scheme: conn.scheme,
            host: conn.host,
            port: conn.port,
            username: conn.username,
            password: conn.password,
          });
    const relay = yield* openBrowserProxyRelay(exit).pipe(
      Effect.mapError(() => refused("Could not start local browser proxy relay.")),
    );
    activeRelays.set(profileId, relay);
    return relay;
  });

  const resolvePlaywrightProxy = Effect.fn("OpenBot.browserProxyResolvePlaywright")(function* (
    profileId: string,
  ): Effect.fn.Return<ResolvedBrowserProfileProxy | null, OpenBotChannelError> {
    const conn = connectionForProfile(profileId);
    if (!conn || conn.kind !== "address") return null;
    // Chromium cannot authenticate directly to SOCKS5 proxies, so route through a local HTTP relay.
    if (conn.scheme === "socks5" && conn.username !== null) {
      const relay = yield* openRelayForProfile(profileId);
      if (!relay) return null;
      return {
        key: `${conn.proxyId}:relay:${relay.port}:v${proxyRevision}`,
        proxy: {
          server: `http://${relay.host}:${relay.port}`,
          username: relay.username,
          password: relay.password,
        },
        release: () => runPromise(releaseRelay(profileId).pipe(Effect.ignore)),
      };
    }
    const server = `${conn.scheme}://${formatProxyHost(conn.host)}:${conn.port}`;
    return {
      key: `${conn.proxyId}:direct:${server}:${conn.username ?? ""}:v${proxyRevision}`,
      proxy: {
        server,
        ...(conn.username !== null
          ? { username: conn.username, password: conn.password ?? "" }
          : {}),
      },
    };
  });

  const unregisterProxyResolver = registerBrowserProfileProxyResolver(async (rawProfileId) => {
    const trimmed = rawProfileId.trim();
    if (!trimmed) return null;
    const normalized = trimmed.startsWith(PROFILE_PARTITION_PREFIX)
      ? trimmed.slice(PROFILE_PARTITION_PREFIX.length)
      : trimmed;
    const matched = findProfileByNameOrId(normalized);
    const targetProfileId =
      matched?.id ??
      (normalized.startsWith("agent-")
        ? resolveForAgent(normalized.slice("agent-".length)).profileId
        : null);
    if (!targetProfileId) return null;
    return await runPromise(
      resolvePlaywrightProxy(targetProfileId).pipe(Effect.orElseSucceed(() => null)),
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(unregisterProxyResolver).pipe(
      Effect.andThen(releaseAllRelays().pipe(Effect.ignore)),
    ),
  );

  const action = Effect.fn("OpenBot.browserProfilesAction")(function* (
    input: OpenBotBrowserProfilesAction,
  ): Effect.fn.Return<OpenBotBrowserProfilesResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "createProfile": {
            const name = input.name.trim();
            if (!name) return yield* refused("Browser profile name is required.");
            const existing = profileStore.list();
            if (existing.length >= BROWSER_PROFILE_LIMIT) {
              return yield* refused(
                `At most ${BROWSER_PROFILE_LIMIT} browser profiles are allowed.`,
              );
            }
            const keyName = normalizeProfileNameKey(name);
            if (existing.some((entry) => normalizeProfileNameKey(entry.name) === keyName)) {
              return yield* refused(`Browser profile "${name}" already exists.`);
            }
            const hue =
              input.hue !== undefined && isBrowserProfileHue(input.hue)
                ? input.hue
                : nextBrowserProfileHue(existing.map((entry) => entry.hue));
            const created = profileStore.create(name, hue);
            changed();
            const snap = snapshot();
            return {
              _tag: "profile" as const,
              profile: toProfileView(created, proxyStore.assignments()),
              snapshot: snap,
            };
          }
          case "updateProfile": {
            const existing = profileStore.get(input.profileId);
            if (!existing)
              return yield* notFound(`Browser profile "${input.profileId}" not found.`);
            if (input.name !== undefined) {
              const name = input.name.trim();
              if (!name) return yield* refused("Browser profile name cannot be empty.");
              const keyName = normalizeProfileNameKey(name);
              const clash = profileStore
                .list()
                .some(
                  (entry) =>
                    entry.id !== existing.id && normalizeProfileNameKey(entry.name) === keyName,
                );
              if (clash) {
                return yield* refused(`Browser profile "${name}" already exists.`);
              }
              profileStore.rename(existing.id, name);
            }
            if (input.hue !== undefined) {
              if (!isBrowserProfileHue(input.hue)) {
                return yield* refused("Invalid browser profile color hue.");
              }
              profileStore.setHue(existing.id, input.hue);
            }
            const updated = profileStore.get(existing.id) ?? existing;
            changed();
            const snap = snapshot();
            return {
              _tag: "profile" as const,
              profile: toProfileView(updated, proxyStore.assignments()),
              snapshot: snap,
            };
          }
          case "deleteProfile": {
            const existing = profileStore.get(input.profileId);
            if (!existing)
              return yield* notFound(`Browser profile "${input.profileId}" not found.`);
            yield* releaseRelay(existing.id);
            proxyRevision += 1;
            profileStore.delete(existing.id);
            stmtAgentResetProfile.run(DateTime.formatIso(yield* DateTime.now), existing.id);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "setAgentProfile": {
            if (input.profile.kind === "profile") {
              if (!profileStore.get(input.profile.profileId)) {
                return yield* notFound(`Browser profile "${input.profile.profileId}" not found.`);
              }
            }
            stmtAgentUpsert.run(
              input.agentId,
              input.profile.kind,
              input.profile.kind === "profile" ? input.profile.profileId : null,
              DateTime.formatIso(yield* DateTime.now),
            );
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "saveProxy": {
            const parsed = parseBrowserProxyAddress(input.address);
            if (!parsed) {
              return yield* refused(
                "Invalid proxy address. Use scheme://user:pass@host:port or host:port:user:pass.",
              );
            }
            const allProxies = proxyStore.list();
            if (!input.proxyId && allProxies.length >= BROWSER_PROXY_LIMIT) {
              return yield* refused(`At most ${BROWSER_PROXY_LIMIT} browser proxies are allowed.`);
            }
            const duplicate = allProxies.some(
              (entry) =>
                entry.kind === "address" &&
                entry.id !== input.proxyId &&
                entry.scheme === parsed.scheme &&
                entry.host.toLowerCase() === parsed.host.toLowerCase() &&
                entry.port === parsed.port &&
                (entry.username ?? "") === (parsed.username ?? ""),
            );
            if (duplicate) {
              return yield* refused(
                "A proxy with this scheme, host, port, and username already exists.",
              );
            }
            let passwordBlob: Uint8Array | null = null;
            if (parsed.password !== null && parsed.password.length > 0) {
              passwordBlob = new Uint8Array(cipher.encrypt(parsed.password));
            } else if (input.proxyId && input.keepPassword) {
              passwordBlob = proxyStore.password(input.proxyId);
            }
            let saved: BrowserProxyRecord;
            if (input.proxyId) {
              const existing = proxyStore.get(input.proxyId);
              if (!existing || existing.kind !== "address") {
                return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
              }
              if (
                input.previousAddress !== undefined &&
                browserProxyAddressText(existing) !== input.previousAddress
              ) {
                return yield* refused(
                  "Browser proxy was modified concurrently. Refresh and try again.",
                );
              }
              proxyStore.update(existing.id, {
                scheme: parsed.scheme,
                host: parsed.host,
                port: parsed.port,
                username: parsed.username,
                password: passwordBlob,
              });
              const reloaded = proxyStore.get(existing.id);
              if (!reloaded) {
                return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
              }
              saved = reloaded;
              proxyRevision += 1;
              for (const [profileId, assignedProxyId] of proxyStore.assignments().entries()) {
                if (assignedProxyId === existing.id) {
                  yield* releaseRelay(profileId);
                }
              }
            } else {
              const createdId = proxyStore.create({
                scheme: parsed.scheme,
                host: parsed.host,
                port: parsed.port,
                username: parsed.username,
                password: passwordBlob,
              });
              const created = proxyStore.get(createdId);
              if (!created) {
                return yield* refused("Browser proxy could not be loaded after saving.");
              }
              saved = created;
            }
            changed();
            return {
              _tag: "proxy" as const,
              proxy: toProxyView(saved),
              snapshot: snapshot(),
            };
          }
          case "deleteProxy": {
            const existing = proxyStore.get(input.proxyId);
            if (!existing) return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
            proxyRevision += 1;
            for (const [profileId, assignedProxyId] of proxyStore.assignments().entries()) {
              if (assignedProxyId === existing.id) {
                yield* releaseRelay(profileId);
              }
            }
            proxyStore.delete(existing.id);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "assignProfileProxy": {
            const profile = profileStore.get(input.profileId);
            if (!profile) return yield* notFound(`Browser profile "${input.profileId}" not found.`);
            if (input.proxyId !== null && !proxyStore.get(input.proxyId)) {
              return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
            }
            yield* releaseRelay(profile.id);
            proxyRevision += 1;
            proxyStore.assign(profile.id, input.proxyId);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "ensureComputerProxy": {
            const computerProxy = proxyStore.ensureComputer(input.memberId);
            changed();
            return {
              _tag: "proxy" as const,
              proxy: toProxyView(computerProxy),
              snapshot: snapshot(),
            };
          }
        }
      }),
    );
  });

  const findProfileByNameOrId = (nameOrId: string): OpenBotBrowserProfile | null => {
    const trimmed = nameOrId.trim();
    if (!trimmed) return null;
    const assignmentsMap = proxyStore.assignments();
    const byId = profileStore.get(trimmed);
    if (byId) return toProfileView(byId, assignmentsMap);
    const keyName = normalizeProfileNameKey(trimmed);
    const byName = profileStore
      .list()
      .find((entry) => normalizeProfileNameKey(entry.name) === keyName);
    return byName ? toProfileView(byName, assignmentsMap) : null;
  };

  const resolveForAgent = (
    agentId: string,
  ): {
    readonly kind: "shared" | "agent" | "profile";
    readonly profileId: string | null;
    readonly profileName: string | null;
    readonly partition: string | null;
    readonly proxy: BrowserProxyConnection | null;
  } => {
    const binding = readAgentProfiles()[agentId];
    if (!binding || binding.kind === "shared") {
      return {
        kind: "shared",
        profileId: null,
        profileName: null,
        partition: null,
        proxy: null,
      };
    }
    if (binding.kind === "agent") {
      const profileId = `agent-${agentId}`;
      return {
        kind: "agent",
        profileId,
        profileName: profileId,
        partition: `persist:openbot-agent-${agentId}`,
        proxy: null,
      };
    }
    const record = profileStore.get(binding.profileId);
    if (!record) {
      return {
        kind: "shared",
        profileId: null,
        profileName: null,
        partition: null,
        proxy: null,
      };
    }
    return {
      kind: "profile",
      profileId: record.id,
      profileName: record.name,
      partition: `${PROFILE_PARTITION_PREFIX}${record.id}`,
      proxy: connectionForProfile(record.id),
    };
  };

  return {
    snapshot,
    action,
    findProfileByNameOrId,
    resolveForAgent,
    connectionForProfile,
    openRelayForProfile,
    resolvePlaywrightProxy,
    releaseRelay,
    releaseAllRelays,
  };
});

export type BotBrowserProfiles = Effect.Success<ReturnType<typeof makeBotBrowserProfiles>>;
