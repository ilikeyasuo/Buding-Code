import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import { isFrpConnectorToken } from "@t3tools/shared/frpConnectorToken";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ManagedLimits from "../../policy/managedLimits.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as CloudManagedEndpointRuntime from "../ManagedEndpointRuntime.ts";
import * as FrpEndpointRuntime from "./FrpEndpointRuntime.ts";

const isFrpConfig = (config: RelayManagedEndpointRuntimeConfig | null) =>
  config !== null && isFrpConnectorToken(config.connectorToken);

/**
 * The relay picks the connector through the token it hands out: the hosted relay sends
 * cloudflared tokens and a self-hosted relay sends frp ones. At most one connector runs.
 */
const make = Effect.gen(function* () {
  const cloudflared = yield* CloudManagedEndpointRuntime.make;
  const frp = yield* FrpEndpointRuntime.make;
  const connectAllowed = ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy);
  const tunnelWanted = yield* SubscriptionRef.make(false);

  const applyConfig = Effect.fn("ManagedTunnelRuntime.applyConfig")(function* (
    config: RelayManagedEndpointRuntimeConfig | null,
  ) {
    yield* SubscriptionRef.set(tunnelWanted, connectAllowed && config !== null);
    if (isFrpConfig(config)) {
      yield* cloudflared.applyConfig(null);
      return yield* frp.applyConfig(config);
    }
    yield* frp.applyConfig(null);
    return yield* cloudflared.applyConfig(config);
  });

  const inspectConnector = Effect.gen(function* () {
    return (yield* frp.inspectConnector) ?? (yield* cloudflared.inspectConnector);
  });

  const restartConnector = Effect.fn("ManagedTunnelRuntime.restartConnector")(function* (
    pid: number,
    stillDead: Effect.Effect<boolean>,
  ) {
    if (yield* frp.isActive) return yield* frp.restartConnector(pid, stillDead);
    return yield* cloudflared.restartConnector(pid, stillDead);
  });

  return CloudManagedEndpointRuntime.CloudManagedEndpointRuntime.of({
    applyConfig,
    inspectConnector,
    readinessChanged: Stream.merge(cloudflared.readinessChanged, frp.readinessChanged),
    recoveryRequests: Stream.merge(cloudflared.recoveryRequests, frp.recoveryRequests),
    requestRecovery: Effect.fn("ManagedTunnelRuntime.requestRecovery")(function (config) {
      return isFrpConfig(config)
        ? frp.requestRecovery(config)
        : cloudflared.requestRecovery(config);
    }),
    restartConnector,
    tunnelConnected: Stream.merge(cloudflared.tunnelConnected, frp.tunnelConnected),
    tunnelWanted: SubscriptionRef.changes(tunnelWanted),
    withLinkStateLock: cloudflared.withLinkStateLock,
  });
});

export const layer = Layer.effect(CloudManagedEndpointRuntime.CloudManagedEndpointRuntime, make);
