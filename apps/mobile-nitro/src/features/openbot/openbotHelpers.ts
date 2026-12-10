import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import { alert } from "../../ui/uikit.ts";

export function reportOpenBotFailure(
  title: string,
  result: AtomCommandResult<unknown, unknown>,
  m: MessageResolver,
): boolean {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return false;
  const error = squashAtomCommandFailure(result);
  alert(
    title,
    error instanceof Error
      ? (thrownErrorMessage(error, m) ?? error.message)
      : m(msg("The request failed.")),
  );
  return true;
}

export function formatEssentialBudget(bytes: number, budget: number): string {
  const kb = (value: number) => `${(value / 1024).toFixed(1)} KB`;
  return `${kb(bytes)} / ${kb(budget)}`;
}
