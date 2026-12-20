import { openBotMarketPath } from "@t3tools/shared/openbotLinks";
import { createBrowserHistory } from "@tanstack/react-router";

import { enqueueOpenBotDeepLink, parseOpenBotWebDeepLink } from "../openBotDeepLinkStore";

export function createWebHistory() {
  // TanStack initializes an unkeyed entry by replacing its state on first load.
  const history = createBrowserHistory();
  const { pathname, search, hash, state } = history.location;
  const preview = openBotMarketPath(pathname + search);
  if (preview) {
    const params = new URLSearchParams(search);
    for (const key of ["agent", "marketplaceAgent", "marketplaceSkill"]) params.delete(key);
    const query = params.size ? "?" + params.toString() : "";
    history.replace("/settings/bots" + query + hash, { ...state, openBotMarketLink: preview.link });
    history.flush();
    return history;
  }
  const emailLink =
    typeof window !== "undefined" ? parseOpenBotWebDeepLink(window.location.href) : null;
  if (emailLink?.kind === "email") {
    enqueueOpenBotDeepLink(emailLink);
    const params = new URLSearchParams(search);
    for (const key of ["email", "emailAccount", "emailMessage"]) params.delete(key);
    params.set("tool", "email");
    const nextPath = pathname === "/app" ? "/" : pathname;
    const query = params.size ? "?" + params.toString() : "";
    history.replace(nextPath + query + hash, state);
    history.flush();
  }
  return history;
}
