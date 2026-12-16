import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";

export function reportOpenBotFailure(
  title: string,
  result: AtomCommandResult<unknown, unknown>,
): boolean {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return false;
  const error = squashAtomCommandFailure(result);
  void getMessages().then((m) =>
    Dialog.alert(
      title,
      error instanceof Error
        ? (thrownErrorMessage(error, m) ?? error.message)
        : m(msg("The request failed.")),
    ),
  );
  return true;
}

export function formatEssentialBudget(bytes: number, budget: number): string {
  const kb = (value: number) => `${(value / 1024).toFixed(1)} KB`;
  return `${kb(bytes)} / ${kb(budget)}`;
}
