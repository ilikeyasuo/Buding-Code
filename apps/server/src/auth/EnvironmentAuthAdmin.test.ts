import {
  AuthCollaboratorClientScopes,
  AuthCollaboratorTerminalScopes,
  type AuthModelPolicy,
} from "@t3tools/contracts/auth";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const layerServerConfig = (
  overrides?: Partial<
    Pick<
      ServerConfig.ServerConfig["Service"],
      "desktopBootstrapToken" | "sandboxAdminTokenFile" | "mode" | "devUrl"
    >
  >,
) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        ...overrides,
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-auth-control-plane-test-",
      }),
    ),
  );

const layerEnvironmentAuth = (
  overrides?: Partial<
    Pick<
      ServerConfig.ServerConfig["Service"],
      "desktopBootstrapToken" | "sandboxAdminTokenFile" | "mode" | "devUrl"
    >
  >,
  policy?: ManagedPolicyDocument,
) =>
  EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerServerConfig(overrides)),
  );

const desktopAndLocalOnly: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Example Corp",
  limits: { clients: ["desktop", "local-browser"] },
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "EnvironmentAuth administrative operations",
  (it) => {
    it.effect("refuses pairing links when the policy does not allow remote clients", () =>
      Effect.gen(function* () {
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;

        const error = yield* environmentAuth.issuePairingCredential().pipe(Effect.flip);
        const startup = yield* environmentAuth.issueStartupPairingCredential();

        assert.equal(
          error.message,
          "Example Corp's policy does not allow remote clients, so this server cannot create pairing links.",
        );
        assert.isAbove(startup.credential.length, 0);
      }).pipe(Effect.provide(layerEnvironmentAuth(undefined, desktopAndLocalOnly))),
    );

    it.effect("revokes link-paired clients on startup under a policy without remote clients", () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const pairingLinks = yield* PairingGrantStore.PairingGrantStore;
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const phone = yield* sessions.issue({ subject: "one-time-token" });
        const bot = yield* sessions.issue({ subject: "cli-issued-session" });
        const startup = (ipAddress: string) =>
          sessions.issue({
            subject: EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
            client: { deviceType: "unknown", ipAddress },
          });
        const startupPhone = yield* startup("192.168.1.20");
        const startupBrowser = yield* startup("127.0.0.1");
        yield* environmentAuth.createPairingLink({ subject: "one-time-token" });
        yield* environmentAuth.issuePairingCredential({ access: "auto" });

        yield* EnvironmentAuth.make.pipe(
          Effect.provide(
            Layer.merge(ManagedPolicy.layerTest(desktopAndLocalOnly), layerServerConfig()),
          ),
        );

        const remaining = (yield* sessions.listActive()).map((session) => session.sessionId);
        assert.notInclude(remaining, phone.sessionId);
        assert.notInclude(remaining, startupPhone.sessionId);
        assert.include(remaining, startupBrowser.sessionId);
        assert.include(remaining, bot.sessionId);
        assert.lengthOf(yield* pairingLinks.listActive(), 0);
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("revokes only T3 Connect clients when the policy keeps remote clients", () =>
      Effect.gen(function* () {
        const sessions = yield* SessionStore.SessionStore;
        const phone = yield* sessions.issue({ subject: "one-time-token" });
        const connect = yield* sessions.issue({ subject: "cloud-connect" });

        yield* EnvironmentAuth.make.pipe(
          Effect.provide(
            Layer.merge(
              ManagedPolicy.layerTest({
                schemaVersion: 1,
                organization: "Example Corp",
                limits: { connect: false },
              }),
              layerServerConfig(),
            ),
          ),
        );

        const remaining = (yield* sessions.listActive()).map((session) => session.sessionId);
        assert.include(remaining, phone.sessionId);
        assert.notInclude(remaining, connect.sessionId);
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("creates, lists, and revokes client pairing links", () =>
      Effect.gen(function* () {
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;

        const created = yield* environmentAuth.createPairingLink({
          scopes: ["orchestration:read"],
          subject: "one-time-token",
          label: "CI phone",
        });
        // An app approval code is never listed.
        yield* environmentAuth.issuePairingCredential({ access: "auto" });
        const listedBeforeRevoke = yield* environmentAuth.listPairingLinks();
        const revoked = yield* environmentAuth.revokePairingLink(created.id);
        const listedAfterRevoke = yield* environmentAuth.listPairingLinks();

        expect(created.scopes).toEqual(["orchestration:read"]);
        expect(created.credential.length).toBeGreaterThan(0);
        expect(listedBeforeRevoke).toHaveLength(1);
        expect(listedBeforeRevoke[0]?.id).toBe(created.id);
        expect(listedBeforeRevoke[0]?.label).toBe("CI phone");
        expect(listedBeforeRevoke[0]).not.toHaveProperty("credential");
        expect(revoked).toBe(true);
        expect(listedAfterRevoke).toHaveLength(0);
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "copies collaborator modelPolicy, maxSessionExpiresAt, and pairingLinkId onto redeemed sessions",
      () =>
        Effect.gen(function* () {
          const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const authSessionRepo = yield* AuthSessions.AuthSessionRepository;
          const now = yield* DateTime.now;
          const maxSessionExpiresAt = DateTime.toUtc(DateTime.add(now, { hours: 4 }));
          const modelPolicy: AuthModelPolicy = {
            allowedModels: [
              {
                providerKind: ProviderDriverKind.make("claudeAgent"),
                models: ["claude-sonnet-4-6"],
              },
            ],
          };

          const created = yield* environmentAuth.createCollaboratorPairingLink({
            label: "Guest reviewer",
            modelPolicy,
            maxSessionExpiresAt,
          });
          expect(created.scopes).toEqual(AuthCollaboratorClientScopes);
          expect(created.modelPolicy).toEqual(modelPolicy);
          expect(created.maxSessionExpiresAt?.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );

          const browser = yield* environmentAuth.createBrowserSession(created.credential, {
            deviceType: "desktop",
            browser: "Chrome",
          });
          const verified = yield* sessions.verify(browser.sessionToken);
          expect(verified.modelPolicy).toEqual(modelPolicy);
          expect(verified.maxSessionExpiresAt?.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );
          expect(verified.pairingLinkId).toBe(created.id);
          expect(verified.expiresAt?.epochMilliseconds).toBe(maxSessionExpiresAt.epochMilliseconds);

          const persisted = yield* authSessionRepo.getById({ sessionId: verified.sessionId });
          expect(Option.isSome(persisted)).toBe(true);
          if (Option.isSome(persisted)) {
            expect(persisted.value.modelPolicy).toEqual(modelPolicy);
            expect(persisted.value.maxSessionExpiresAt?.epochMilliseconds).toBe(
              maxSessionExpiresAt.epochMilliseconds,
            );
            expect(persisted.value.pairingLinkId).toBe(created.id);
          }

          const withTerminal = yield* environmentAuth.createCollaboratorPairingLink({
            label: "Guest terminal",
            modelPolicy,
            maxSessionExpiresAt,
            includeTerminal: true,
          });
          expect(withTerminal.scopes).toEqual([
            ...AuthCollaboratorClientScopes,
            ...AuthCollaboratorTerminalScopes,
          ]);
        }).pipe(Effect.provide(Layer.merge(layerEnvironmentAuth(), TestClock.layer()))),
    );

    it.effect(
      "clamps collaborator session extension and renewal to maxSessionExpiresAt and rejects once reached",
      () =>
        Effect.gen(function* () {
          const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const key = makeDpopKey();
          const start = yield* DateTime.now;
          const maxSessionExpiresAt = DateTime.toUtc(DateTime.add(start, { hours: 2 }));
          const modelPolicy: AuthModelPolicy = {
            allowedModels: [{ providerKind: ProviderDriverKind.make("codex"), models: ["gpt-5"] }],
          };

          const created = yield* environmentAuth.createCollaboratorPairingLink({
            label: "Capped DPoP guest",
            modelPolicy,
            maxSessionExpiresAt,
          });
          const paired = yield* environmentAuth.exchangeBootstrapCredentialForAccessToken(
            created.credential,
            undefined,
            { deviceType: "desktop", browser: "Chrome" },
            { proofKeyThumbprint: key.thumbprint },
          );
          const initial = yield* sessions.verify(paired.access_token);
          expect(initial.expiresAt?.epochMilliseconds).toBe(
            DateTime.add(start, { hours: 1 }).epochMilliseconds,
          );
          expect(initial.maxSessionExpiresAt?.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );
          expect(initial.pairingLinkId).toBe(created.id);

          // Extending a session with headroom below the cap clamps to maxSessionExpiresAt.
          const shortLived = yield* sessions.issue({
            subject: "collaborator",
            ttl: Duration.hours(1),
            maxSessionExpiresAt,
          });
          const clampedExtend = yield* sessions.extend(
            shortLived.sessionId,
            DateTime.toUtc(DateTime.add(start, { days: 30 })),
            Duration.days(1),
          );
          expect(Option.getOrUndefined(clampedExtend)?.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );
          const shortLivedActive = (yield* sessions.listActive()).find(
            (entry) => entry.sessionId === shortLived.sessionId,
          );
          expect(shortLivedActive?.expiresAt.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );

          // Extending past the hard cap clamps to maxSessionExpiresAt.
          const extended = yield* sessions.extend(
            initial.sessionId,
            DateTime.toUtc(DateTime.add(start, { days: 30 })),
            Duration.days(1),
          );
          expect(Option.isSome(extended)).toBe(true);
          expect(Option.getOrUndefined(extended)?.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );

          // Renewing within the cap clamps token expiry and session expiry to maxSessionExpiresAt.
          yield* TestClock.adjust(Duration.minutes(90));
          const renewed = yield* environmentAuth.renewAccessToken(
            paired.access_token,
            key.thumbprint,
            Effect.void,
          );
          const renewedVerified = yield* sessions.verify(renewed.access_token);
          expect(renewedVerified.expiresAt?.epochMilliseconds).toBe(
            maxSessionExpiresAt.epochMilliseconds,
          );
          const active = (yield* sessions.listActive()).find(
            (entry) => entry.sessionId === initial.sessionId,
          );
          expect(active?.expiresAt.epochMilliseconds).toBe(maxSessionExpiresAt.epochMilliseconds);

          // Once now >= maxSessionExpiresAt, renewal fails, extend returns none, and verify rejects.
          yield* TestClock.adjust(Duration.minutes(30));
          const extendAtCap = yield* sessions.extend(
            initial.sessionId,
            DateTime.toUtc(DateTime.add(maxSessionExpiresAt, { days: 30 })),
            Duration.days(1),
          );
          expect(Option.isNone(extendAtCap)).toBe(true);

          const renewAtCap = yield* environmentAuth
            .renewAccessToken(renewed.access_token, key.thumbprint, Effect.void)
            .pipe(Effect.flip);
          expect(renewAtCap).toMatchObject({
            _tag: "ServerAuthInvalidCredentialError",
            credentialFailureReason: "session_expired",
          });

          const verifyAtCap = yield* sessions.verify(renewed.access_token).pipe(Effect.flip);
          expect(verifyAtCap._tag).toBe("SessionTokenExpiredError");
          const verifyActiveAtCap = yield* sessions
            .verifyActive(initial.sessionId)
            .pipe(Effect.flip);
          expect(verifyActiveAtCap._tag).toBe("SessionTokenExpiredError");
        }).pipe(Effect.provide(Layer.merge(layerEnvironmentAuth(), TestClock.layer()))),
    );

    it.effect(
      "updates persisted session modelPolicy live, updates verify results, and emits sessionPolicyUpdated",
      () =>
        Effect.gen(function* () {
          const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const authSessionRepo = yield* AuthSessions.AuthSessionRepository;
          const changes = yield* Queue.unbounded<SessionStore.SessionCredentialChange>();
          yield* sessions.streamChanges.pipe(
            Stream.runForEach((change) => Queue.offer(changes, change)),
            Effect.forkScoped({ startImmediately: true }),
          );

          const initialPolicy: AuthModelPolicy = {
            allowedModels: [
              {
                providerKind: ProviderDriverKind.make("claudeAgent"),
                models: ["claude-sonnet-4-6"],
              },
            ],
          };
          const updatedPolicy: AuthModelPolicy = {
            allowedModels: [
              { providerKind: ProviderDriverKind.make("codex"), models: ["gpt-5-codex"] },
            ],
          };
          const now = yield* DateTime.now;
          const created = yield* environmentAuth.createCollaboratorPairingLink({
            label: "Policy update guest",
            modelPolicy: initialPolicy,
            maxSessionExpiresAt: DateTime.toUtc(DateTime.add(now, { hours: 4 })),
          });
          const exchanged = yield* environmentAuth.createBrowserSession(created.credential, {
            deviceType: "desktop",
            browser: "Chrome",
          });
          const before = yield* sessions.verify(exchanged.sessionToken);
          expect(before.modelPolicy).toEqual(initialPolicy);

          // Drain the clientUpserted emitted on issue before asserting sessionPolicyUpdated.
          const issueEvent = yield* Queue.take(changes);
          expect(issueEvent.type).toBe("clientUpserted");

          const result = yield* environmentAuth.updateSessionModelPolicy({
            sessionId: before.sessionId,
            modelPolicy: updatedPolicy,
          });
          expect(result).toEqual({
            updated: true,
            sessionId: before.sessionId,
            modelPolicy: updatedPolicy,
          });

          const policyEvent = yield* Queue.take(changes);
          expect(policyEvent).toEqual({
            type: "sessionPolicyUpdated",
            sessionId: before.sessionId,
            modelPolicy: updatedPolicy,
          });

          const after = yield* sessions.verify(exchanged.sessionToken);
          expect(after.modelPolicy).toEqual(updatedPolicy);
          const persisted = yield* authSessionRepo.getById({ sessionId: before.sessionId });
          expect(Option.isSome(persisted) ? persisted.value.modelPolicy : undefined).toEqual(
            updatedPolicy,
          );

          const cleared = yield* environmentAuth.updateSessionModelPolicy({
            sessionId: before.sessionId,
            modelPolicy: null,
          });
          expect(cleared).toEqual({
            updated: true,
            sessionId: before.sessionId,
            modelPolicy: null,
          });
          expect(yield* Queue.take(changes)).toEqual({
            type: "sessionPolicyUpdated",
            sessionId: before.sessionId,
            modelPolicy: null,
          });
          expect((yield* sessions.verify(exchanged.sessionToken)).modelPolicy).toBeUndefined();
          const persistedCleared = yield* authSessionRepo.getById({ sessionId: before.sessionId });
          expect(
            Option.isSome(persistedCleared) ? persistedCleared.value.modelPolicy : "missing",
          ).toBeNull();
        }).pipe(
          Effect.scoped,
          Effect.provide(Layer.merge(layerEnvironmentAuth(), TestClock.layer())),
        ),
    );

    it.effect(
      "accepts file-based sandbox admin token only via unproxied Bearer loopback/bridge requests without devUrl",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bud-sandbox-auth-http-" });
          const token = "sandbox-admin-http-bootstrap-token-0123456789abcdef";
          const tokenFile = `${dir}/.sandbox-admin-token`;
          yield* fs.writeFileString(tokenFile, token, { mode: 0o600 });

          yield* Effect.gen(function* () {
            const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
            const loopback = yield* serverAuth.authenticateHttpRequest({
              cookies: {},
              headers: { authorization: `Bearer ${token}`, host: "127.0.0.1:3773" },
              source: { remoteAddress: "127.0.0.1" },
            } as never);
            expect(loopback.subject).toBe("sandbox-admin");

            const bridge = yield* serverAuth.authenticateHttpRequest({
              cookies: {},
              headers: { authorization: `Bearer ${token}`, host: "127.0.0.1:45123" },
              source: { remoteAddress: "172.17.0.1" },
            } as never);
            expect(bridge.subject).toBe("sandbox-admin");

            for (const rejected of [
              {
                cookies: {},
                headers: {
                  authorization: `Bearer ${token}`,
                  host: "127.0.0.1:3773",
                  "x-forwarded-for": "203.0.113.10",
                },
                source: { remoteAddress: "127.0.0.1" },
              },
              {
                cookies: {},
                headers: {
                  authorization: `Bearer ${token}`,
                  host: "sandbox.trycloudflare.com",
                  "cf-ray": "abc-SJC",
                },
                source: { remoteAddress: "172.17.0.1" },
              },
              {
                cookies: {},
                headers: { authorization: `Bearer ${token}`, host: "sandbox.example.com" },
                source: { remoteAddress: "172.17.0.1" },
              },
              {
                cookies: {},
                headers: { authorization: `Bearer ${token}`, host: "127.0.0.1:3773" },
                source: { remoteAddress: "203.0.113.10" },
              },
            ]) {
              const err = yield* serverAuth
                .authenticateHttpRequest(rejected as never)
                .pipe(Effect.flip);
              expect(err._tag).toBe("ServerAuthInvalidCredentialError");
            }
          }).pipe(
            Effect.provide(
              layerEnvironmentAuth({
                mode: "web",
                devUrl: undefined,
                sandboxAdminTokenFile: tokenFile,
              }),
            ),
          );
        }),
    );

    it.effect("excludes pairing links whose maxSessionExpiresAt has elapsed from listActive", () =>
      Effect.gen(function* () {
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const now = yield* DateTime.now;
        const expiringLink = yield* environmentAuth.createCollaboratorPairingLink({
          ttl: Duration.hours(1),
          modelPolicy: { allowedModels: [] },
          maxSessionExpiresAt: DateTime.toUtc(DateTime.add(now, { seconds: 30 })),
        });
        const liveLink = yield* environmentAuth.createCollaboratorPairingLink({
          ttl: Duration.hours(1),
          modelPolicy: { allowedModels: [] },
          maxSessionExpiresAt: DateTime.toUtc(DateTime.add(now, { hours: 2 })),
        });

        yield* TestClock.adjust(Duration.seconds(31));
        const activeIds = (yield* environmentAuth.listPairingLinks()).map((link) => link.id);
        expect(activeIds).not.toContain(expiringLink.id);
        expect(activeIds).toContain(liveLink.id);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.merge(layerEnvironmentAuth(), TestClock.layer())),
      ),
    );
  },
);
