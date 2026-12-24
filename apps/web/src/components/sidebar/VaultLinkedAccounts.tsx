import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";

import { VaultLinkAccount } from "./VaultLinkAccount";
import { VaultNearWallet } from "./VaultNearWallet";

export function VaultLinkedAccounts({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <div className="space-y-3">
      <div className="text-xs font-medium text-muted-foreground">
        <T>Linked Payment &amp; Wallet Accounts</T>
      </div>
      <VaultLinkAccount environmentId={environmentId} />
      <VaultNearWallet environmentId={environmentId} />
    </div>
  );
}
