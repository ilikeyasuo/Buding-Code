// oxlint-disable effecttsgo/effect-fn-opportunity -- constant stand-ins for hosted-only services.
import * as Aead from "effect/crypto/Aead";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as AccountDeletion from "t3code-relay/src/accounts/AccountDeletion.ts";
import * as AccountEmails from "t3code-relay/src/accounts/AccountEmails.ts";
import * as AgentActivityPublisher from "t3code-relay/src/agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "t3code-relay/src/agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "t3code-relay/src/agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "t3code-relay/src/agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "t3code-relay/src/agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "t3code-relay/src/agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "t3code-relay/src/agentActivity/DeliveryAttempts.ts";
import * as Devices from "t3code-relay/src/agentActivity/Devices.ts";
import * as FcmAssertionSigner from "t3code-relay/src/agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "t3code-relay/src/agentActivity/FcmClient.ts";
import * as FcmDeliveries from "t3code-relay/src/agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "t3code-relay/src/agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "t3code-relay/src/agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "t3code-relay/src/agentActivity/MobileRegistrations.ts";
import * as CloudMintSigner from "t3code-relay/src/auth/CloudMintSigner.ts";
import * as DpopProofs from "t3code-relay/src/auth/DpopProofs.ts";
import * as IdentityProvider from "t3code-relay/src/auth/IdentityProvider.ts";
import * as RelayTokens from "t3code-relay/src/auth/RelayTokens.ts";
import * as RelayConfiguration from "t3code-relay/src/Config.ts";
import * as CloudflareApiPause from "t3code-relay/src/environments/CloudflareApiPause.ts";
import * as EnvironmentConnector from "t3code-relay/src/environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "t3code-relay/src/environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "t3code-relay/src/environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "t3code-relay/src/environments/EnvironmentLinks.ts";
import * as EnvironmentPublishSignatures from "t3code-relay/src/environments/EnvironmentPublishSignatures.ts";
import * as HostRequests from "t3code-relay/src/environments/HostRequests.ts";
import * as ManagedEndpointAllocations from "t3code-relay/src/environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "t3code-relay/src/environments/ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointReaper from "t3code-relay/src/environments/ManagedEndpointReaper.ts";
import * as ManagedEndpointReleaseQueue from "t3code-relay/src/environments/ManagedEndpointReleaseQueue.ts";
import * as ManagedTunnelLimits from "t3code-relay/src/environments/ManagedTunnelLimits.ts";
import * as HeldHooks from "t3code-relay/src/hooks/HeldHooks.ts";
import * as HookForwarder from "t3code-relay/src/hooks/HookForwarder.ts";
import * as HookInbox from "t3code-relay/src/hooks/HookInbox.ts";
import * as RelayHttpApi from "t3code-relay/src/http/Api.ts";
import * as MobileTelemetry from "t3code-relay/src/mobileTelemetry/MobileTelemetry.ts";
import * as T3ChatAccounts from "t3code-relay/src/t3chat/T3ChatAccounts.ts";
import * as WebCrypto from "t3code-relay/src/WebCrypto.ts";

import type { RelayNodeSettings } from "./config.ts";
import * as FrpTunnels from "./frp/FrpTunnels.ts";
import type { CloudMintKeyPair } from "./keys.ts";
import * as OidcIdentityVerifier from "./OidcIdentityVerifier.ts";

const layerWebcrypto = Layer.mergeAll(
  Aead.layerWebCrypto,
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

/** Placeholder for settings only the hosted relay's Clerk and APNs integrations read. */
const UNUSED = "self-hosted-relay-unused";

export const relayConfiguration = (settings: RelayNodeSettings, keys: CloudMintKeyPair) =>
  RelayConfiguration.RelayConfiguration.of({
    relayIssuer: settings.publicUrl,
    apns: null,
    apnsDeliveryJobSigningSecret: Redacted.make(UNUSED),
    clerkSecretKey: Redacted.make(UNUSED),
    clerkPublishableKey: UNUSED,
    clerkJwtAudience: UNUSED,
    cloudMintPrivateKey: Redacted.make(keys.privateKeyPem),
    cloudMintPublicKey: keys.publicKeyPem,
    managedEndpointBaseDomain: settings.tunnelDomain,
    managedEndpointNamespace: settings.namespace,
    managedEndpointConnectorTokenKey: Redacted.make(
      `managed-endpoint-connector-token:${keys.privateKeyPem}`,
    ),
  });

/** Every environment and device of an account is allowed; the hosted cap is a plan limit. */
const layerUnlimitedTunnels = Layer.succeed(
  ManagedTunnelLimits.ManagedTunnelLimits,
  ManagedTunnelLimits.ManagedTunnelLimits.of({
    withCapacity: (_input, reserve) => reserve,
    getOverride: () => Effect.succeed(null),
  }),
);

/** Without an inbox, webhooks for an offline environment fail instead of being held. */
const layerNoHookInbox = Layer.succeed(HookInbox.HookInbox, {
  hold: () => Effect.succeed(false),
  wake: () => Effect.succeed(false),
  clear: () => Effect.void,
});

const layerNoPushQueues = Layer.mergeAll(
  Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
    send: () => Effect.void,
  }),
  Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
    send: () => Effect.void,
  }),
  Layer.succeed(ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender, {
    sendBatch: () => Effect.void,
  }),
);

/** Host requests match approvals by verified email; without that directory none match. */
const layerNoAccountAddresses = Layer.succeed(HostRequests.AccountAddresses, {
  listDigests: () => Effect.succeed([]),
  verifiedDigests: () => Effect.succeed([]),
});

/** Self-hosted relays verify tokens through OidcIdentityVerifier, not Clerk's IdentityProvider. */
const layerNoIdentityProvider = Layer.succeed(IdentityProvider.IdentityProvider, {
  verifySessionToken: () =>
    Effect.fail(
      new IdentityProvider.IdentityProviderError({
        operation: "verify_session_token",
        cause: "Self-hosted relay verifies tokens via OIDC.",
      }),
    ),
  verifyOAuthToken: () =>
    Effect.fail(
      new IdentityProvider.IdentityProviderError({
        operation: "verify_oauth_token",
        cause: "Self-hosted relay verifies tokens via OIDC.",
      }),
    ),
  getUserEmails: () => Effect.succeed({ primaryEmail: null, verifiedEmails: [] }),
});

const allowAll = { allow: () => Effect.succeed(true) };

export const layerRateLimiters = Layer.mergeAll(
  Layer.succeed(HookForwarder.HookRateLimiter, {
    allowHook: () => Effect.succeed(true),
    allowEndpoint: () => Effect.succeed(true),
  }),
  Layer.succeed(HostRequests.HostRequestRateLimiter, { allowCreate: () => Effect.succeed(true) }),
  Layer.succeed(AgentActivityPublisher.AgentActivityPublishRateLimiter, allowAll),
);

/** Mobile telemetry goes to the hosted relay's Axiom; the self-hosted relay drops it. */
export const layerMobileTelemetry = MobileTelemetry.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(MobileTelemetry.MobileTelemetrySettings, {
        axiomToken: Redacted.make(UNUSED),
        destinations: {
          traces: { url: "https://invalid.localhost", dataset: UNUSED },
          logs: { url: "https://invalid.localhost", dataset: UNUSED },
          metrics: { url: "https://invalid.localhost", dataset: UNUSED },
        },
      }),
      Layer.succeed(MobileTelemetry.MobileTelemetryRateLimiter, {
        allow: () => Effect.succeed(false),
      }),
      MobileTelemetry.layerSourceMaps.pipe(
        Layer.provide(
          Layer.succeed(MobileTelemetry.SourceMapObjects, { get: () => Effect.undefined }),
        ),
      ),
    ),
  ),
);

/** The hosted relay's runtime services, with Cloudflare bindings swapped for local ones. */
export const layerRuntime = (settings: RelayNodeSettings, keys: CloudMintKeyPair) =>
  Layer.empty
    .pipe(
      Layer.provideMerge(MobileRegistrations.layer),
      Layer.provideMerge(AgentActivityPublisher.layer),
      Layer.provideMerge(EnvironmentConnector.layer),
      Layer.provideMerge(
        HostRequests.layer.pipe(
          Layer.provideMerge(EnvironmentLinker.layer),
          Layer.provideMerge(Layer.mergeAll(HostRequests.layerStore, layerNoAccountAddresses)),
        ),
      ),
      Layer.provideMerge(
        Layer.mergeAll(
          EnvironmentPublishSignatures.layer,
          ManagedEndpointReaper.layer,
          HeldHooks.layer,
          AccountDeletion.layer.pipe(
            Layer.provide(
              AccountEmails.layer({
                from: `noreply@${settings.tunnelDomain}`,
                send: () => Effect.void,
              }),
            ),
          ),
        ),
      ),
      Layer.provideMerge(FrpTunnels.layerManagedEndpointProvider),
      Layer.provideMerge(
        FrpTunnels.layer({
          tunnelDomain: settings.tunnelDomain,
          frpsAddr: settings.frpsAddr,
          frpsPort: settings.frpsPort,
        }),
      ),
    )
    .pipe(
      Layer.provideMerge(DpopProofs.layer),
      Layer.provideMerge(ApnsDeliveries.layer),
      Layer.provideMerge(
        FcmDeliveries.layer.pipe(
          Layer.provideMerge(
            FcmClient.layer.pipe(
              Layer.provide(FcmAssertionSigner.layer),
              Layer.provide(
                Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
              ),
            ),
          ),
        ),
      ),
      Layer.provideMerge(ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer))),
      Layer.provideMerge(ApnsDeliveryQueue.layer),
      Layer.provideMerge(layerNoPushQueues),
      Layer.provideMerge(Layer.mergeAll(AgentActivityRows.layer, Devices.layer, layerNoHookInbox)),
      Layer.provideMerge(EnvironmentCredentials.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          CloudflareApiPause.layer,
          EnvironmentLinks.layer,
          ManagedEndpointAllocations.layer,
          ManagedEndpointConnectorTokens.layer,
          layerUnlimitedTunnels,
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(LiveActivities.layer, T3ChatAccounts.layer)),
      Layer.provideMerge(DeliveryAttempts.layer),
      Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
      Layer.provideMerge(
        OidcIdentityVerifier.layer({
          issuer: settings.oidc.issuer,
          audience: settings.oidc.audience,
          keys: new URL(settings.oidc.jwksUrl),
        }),
      ),
      Layer.provideMerge(layerNoIdentityProvider),
      Layer.provideMerge(
        Layer.succeed(RelayConfiguration.RelayConfiguration, relayConfiguration(settings, keys)),
      ),
      Layer.provideMerge(layerWebcrypto),
    );

export const layerRelayApiGroups = Layer.mergeAll(
  RelayHttpApi.layerHealthApi,
  RelayHttpApi.layerMetadataApi,
  RelayHttpApi.layerMobileApi,
  RelayHttpApi.layerClientApi,
  RelayHttpApi.layerTokenApi,
  RelayHttpApi.layerDpopClientApi,
  RelayHttpApi.layerServerApi,
  RelayHttpApi.layerHostEnrollmentApi,
  HookForwarder.layerApi.pipe(Layer.provide(HookForwarder.layer)),
  MobileTelemetry.layerApi.pipe(Layer.provide(layerMobileTelemetry)),
  AccountDeletion.layerApi,
).pipe(
  Layer.provideMerge(RelayHttpApi.layerClientAuth),
  Layer.provideMerge(RelayHttpApi.layerDpopClientAuth),
  Layer.provideMerge(RelayHttpApi.layerEnvironmentAuth),
  Layer.provide(layerRateLimiters),
);
