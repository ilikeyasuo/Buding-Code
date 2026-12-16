import { useSyncExternalStore } from "react";

/** The custom-page contract of Clerk's user profile, which the account pages already speak. */
export interface AccountProfilePage {
  readonly label: string;
  readonly url?: string;
  readonly mount?: (element: HTMLDivElement) => void;
  readonly unmount?: (element?: HTMLDivElement) => void;
  readonly mountIcon?: (element: HTMLDivElement) => void;
  readonly unmountIcon?: (element?: HTMLDivElement) => void;
}

export interface AccountProfileOptions {
  readonly __experimental_startPath?: string;
  readonly customPages?: ReadonlyArray<AccountProfilePage>;
}

let current: AccountProfileOptions | null = null;
const listeners = new Set<() => void>();

const publish = (next: AccountProfileOptions | null) => {
  current = next;
  for (const listener of listeners) listener();
};

export function openAccountProfile(options: AccountProfileOptions = {}) {
  publish(options);
}

export function closeAccountProfile() {
  publish(null);
}

export function useAccountProfileRequest(): AccountProfileOptions | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
