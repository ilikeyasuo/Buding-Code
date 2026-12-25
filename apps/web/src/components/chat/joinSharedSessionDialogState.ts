import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";

export const joinSharedSessionDialogOpenAtom = Atom.make(false).pipe(
  Atom.withLabel("join-shared-session:dialog-open"),
);

export function openJoinSharedSessionDialog() {
  appAtomRegistry.set(joinSharedSessionDialogOpenAtom, true);
}

export function closeJoinSharedSessionDialog() {
  appAtomRegistry.set(joinSharedSessionDialogOpenAtom, false);
}
