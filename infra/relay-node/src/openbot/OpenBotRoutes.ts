import * as Layer from "effect/Layer";

import type { RelayNodeSettings } from "../config.ts";
import * as OpenBotAuth from "./OpenBotAuth.ts";
import * as OpenBotHostedSites from "./OpenBotHostedSites.ts";
import * as OpenBotMarketplace from "./OpenBotMarketplace.ts";
import * as OpenBotNearRelay from "./OpenBotNearRelay.ts";
import * as OpenBotOrganizations from "./OpenBotOrganizations.ts";
import * as OpenBotStore from "./OpenBotStore.ts";
import * as OpenBotWebhookRelay from "./OpenBotWebhookRelay.ts";

export type OpenBotRoutesSettings = Pick<RelayNodeSettings, "publicUrl" | "tunnelDomain">;

/** OpenBot route handlers + services; requires an `OpenBotStore` in context. */
export const layerRoutesWithServices = (settings: OpenBotRoutesSettings) => {
  const layerServices = Layer.mergeAll(
    OpenBotOrganizations.layer,
    OpenBotMarketplace.layer,
    OpenBotHostedSites.layer,
    OpenBotWebhookRelay.layer,
    OpenBotNearRelay.layer,
  ).pipe(Layer.provideMerge(OpenBotAuth.layer));

  return Layer.mergeAll(
    OpenBotAuth.layerRoutes,
    OpenBotOrganizations.layerRoutes,
    OpenBotMarketplace.layerRoutes,
    OpenBotHostedSites.layerRoutes(settings.publicUrl),
    OpenBotWebhookRelay.layerRoutes({
      publicUrl: settings.publicUrl,
      tunnelDomain: settings.tunnelDomain,
    }),
    OpenBotNearRelay.layerRoutes,
  ).pipe(Layer.provide(layerServices));
};

/** Production OpenBot routes backed by Postgres `SqlClient` and managed FRP endpoints. */
export const layer = (settings: OpenBotRoutesSettings) =>
  layerRoutesWithServices(settings).pipe(
    Layer.provide(OpenBotStore.layerPg),
    Layer.provide(
      OpenBotWebhookRelay.layerManagedEndpointResolver({
        publicUrl: settings.publicUrl,
        tunnelDomain: settings.tunnelDomain,
      }),
    ),
  );
