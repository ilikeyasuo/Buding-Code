import { T } from "gt-react";
import { LogOutIcon, UserRoundIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useT3ConnectAccountPage } from "../../components/clerk/T3ConnectAccountPages";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../../components/ui/sidebar";
import { getOidcSession } from "./oidcSession";

/** The signed-in account in the settings sidebar, in place of Clerk's user button. */
export function OidcAccountButton() {
  const session = getOidcSession();
  const account = useSyncExternalStore(session.subscribe, session.getAccount);
  const { open, portals } = useT3ConnectAccountPage();
  if (account === null) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Menu>
          <MenuTrigger render={<SidebarMenuButton />}>
            <UserRoundIcon />
            <span className="truncate">{account.email ?? account.name ?? account.id}</span>
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuItem onClick={() => open?.()}>
              <UserRoundIcon />
              <T>Manage account</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => session.signOut()}>
              <LogOutIcon />
              <T>Sign out</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </SidebarMenuItem>
      {portals}
    </SidebarMenu>
  );
}
