import { T } from "gt-react";
import { LogOutIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogDescription,
} from "../../components/ui/dialog";
import { cn } from "../../lib/utils";
import {
  type AccountProfilePage,
  closeAccountProfile,
  useAccountProfileRequest,
} from "./accountProfile";
import { getOidcSession } from "./oidcSession";

/** Hosts a page the way Clerk's profile modal does: the page renders into the node it gets. */
function MountedSlot({
  mount,
  unmount,
  className,
}: {
  readonly mount: ((element: HTMLDivElement) => void) | undefined;
  readonly unmount: ((element?: HTMLDivElement) => void) | undefined;
  readonly className?: string;
}) {
  return (
    <div
      className={className}
      ref={(element) => {
        if (element === null) return;
        mount?.(element);
        return () => unmount?.(element);
      }}
    />
  );
}

/** Account pages for self-hosted relay builds, in place of Clerk's user profile modal. */
export function OidcAccountDialog() {
  const request = useAccountProfileRequest();
  const session = getOidcSession();
  const account = useSyncExternalStore(session.subscribe, session.getAccount);
  const pages = request?.customPages ?? [];
  const startUrl = request?.__experimental_startPath?.replace(/^\//u, "");
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const selected: AccountProfilePage | undefined =
    pages.find((page) => page.url === (selectedUrl ?? startUrl)) ?? pages[0];

  const close = () => {
    setSelectedUrl(null);
    closeAccountProfile();
  };

  return (
    <Dialog open={request !== null && account !== null} onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-h-[85dvh] sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{account?.name ?? account?.email ?? <T>Account</T>}</DialogTitle>
          {account?.email && account.name ? (
            <DialogDescription>{account.email}</DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-h-80 gap-4 max-sm:flex-col">
            <nav className="flex shrink-0 flex-col gap-0.5 sm:w-44">
              {pages.map((page) => (
                <button
                  key={page.url ?? page.label}
                  type="button"
                  onClick={() => setSelectedUrl(page.url ?? null)}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                    page === selected && "bg-accent font-medium",
                  )}
                >
                  <MountedSlot
                    mount={page.mountIcon}
                    unmount={page.unmountIcon}
                    className="flex size-4 items-center"
                  />
                  <span className="truncate">{page.label}</span>
                </button>
              ))}
            </nav>
            <div className="min-w-0 flex-1">
              {selected ? (
                <MountedSlot
                  key={selected.url ?? selected.label}
                  mount={selected.mount}
                  unmount={selected.unmount}
                />
              ) : null}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              close();
              session.signOut();
            }}
          >
            <LogOutIcon />
            <T>Sign out</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
