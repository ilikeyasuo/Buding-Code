import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { msg, type M } from "gt-i18n";

export const feedMessages = {
  title: msg("Calendar feed"),
  off: msg(
    "Subscribe on the host computer to see each scheduled run in the next 30 days. Paused routines are hidden.",
  ),
  create: msg("Make feed URL"),
  url: msg("Feed URL"),
  filter: msg("Agent filter"),
  all: msg("All agents and channels"),
  copy: msg("Copy URL"),
  privacy: msg(
    "Anyone with this URL on the host computer can read routine names and times. Google Calendar and iCloud cannot read it.",
  ),
  rotate: msg("New URL"),
  stop: msg("Turn off"),
  confirmRotate: msg(
    "The current URL stops working. Calendars that use it stop updating until you subscribe again with the new URL.",
  ),
  confirmStop: msg(
    "The current URL stops working. If you turn the feed on again, it gets a new URL.",
  ),
  failed: msg("Could not load the calendar feed."),
};

export function calendarLinks(base: string, bots: readonly OpenBotBot[], selection: string, m: M) {
  const all = { id: "all", title: m(feedMessages.all) };
  const options = [all, ...bots.map((bot) => ({ id: "agent:" + bot.id, title: bot.name }))];
  const selected = options.find((o) => o.id == selection) ?? all;
  const url =
    selected == all
      ? base
      : base + "?agent=" + encodeURIComponent(selected.id.slice("agent:".length));
  return { options, selected, url };
}
