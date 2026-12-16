import { type CloudAccountSource, createCloudAccountService } from "@t3tools/client-runtime/relay";
import type { ReactNode } from "react";

import {
  activateManagedRelayAuthentication,
  cleanUpManagedRelayAccount,
  deactivateManagedRelayAuthentication,
} from "../managedAuth";
import { I18nProvider } from "../../i18n/I18nProvider";
import { OidcAccountDialog } from "./OidcAccountDialog";
import { getOidcSession } from "./oidcSession";

const accountService = createCloudAccountService<CloudAccountSource>({
  deactivate: deactivateManagedRelayAuthentication,
  detach: deactivateManagedRelayAuthentication,
  cleanUp: cleanUpManagedRelayAccount,
  activate: ({ accountId }) =>
    activateManagedRelayAuthentication(accountId, () => getOidcSession().getAccessToken()),
});
// The session lives for the page, so the service observes it from the first import on.
accountService.attach(getOidcSession().accountSource);

/** Self-hosted relay builds: the relay session follows the OIDC account instead of Clerk. */
export default function OidcManagedAuthShell({
  children,
}: {
  readonly publishableKey?: string;
  readonly children: ReactNode;
}) {
  return (
    <>
      {children}
      {/* Mounted beside the app root, outside its GTProvider. */}
      <I18nProvider>
        <OidcAccountDialog />
      </I18nProvider>
    </>
  );
}
