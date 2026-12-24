import type {
  OpenBotDashboardAction,
  OpenBotDashboardCard as Card,
} from "@t3tools/contracts/openbotChannels";
import { DASHBOARD_SIZES, dashboardSizeFits } from "@t3tools/openbot-vendor/dashboard";
import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";

export function dashboardRows(cards: readonly Card[]) {
  const rows: Card[][] = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!;
    const next = cards[i + 1];
    if (card.body.kind == "stat" && next?.body.kind == "stat") {
      rows.push([card, next]);
      i++;
    } else rows.push([card]);
  }
  return rows;
}

export function dashboardActions(cards: readonly Card[], card: Card, m: M) {
  const index = cards.indexOf(card);
  const cardId = card.id;
  const items: { label: string; input: OpenBotDashboardAction }[] = [];
  if (index > 0)
    items.push({
      label: m(msg("Move up")),
      input: { type: "move", cardId, beforeCardId: cards[index - 1]!.id },
    });
  if (index < cards.length - 1)
    items.push({
      label: m(msg("Move down")),
      input: { type: "move", cardId, beforeCardId: cards[index + 2]?.id ?? null },
    });
  const bodyForSize =
    card.body.kind == "numbers"
      ? { kind: "numbers" as const, items: [...card.body.items] }
      : card.body.kind == "stat"
        ? (() => {
            const { trend, ...rest } = card.body;
            return trend ? { ...rest, trend: [...trend] } : rest;
          })()
        : card.body;
  for (const { cols, rows } of DASHBOARD_SIZES) {
    if ((card.cols != cols || card.rows != rows) && dashboardSizeFits(bodyForSize, cols, rows)) {
      items.push({
        label: m(msg("Resize")) + " · " + cols + " × " + rows,
        input: { type: "resize", cardId, cols, rows },
      });
    }
  }
  items.push({ label: m(msg("Remove card")), input: { type: "remove", cardId } });
  return items;
}

export function dashboardStatus(card: Card, m: M, locale: string) {
  const at = DateTime.toDateUtc(DateTime.makeUnsafe(card.updatedAt)).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (!card.refresh) return at;
  if (card.refresh.failure) return m(msg("Refresh failed")) + " · " + at;
  return (
    at +
    " · ↻ " +
    new Intl.NumberFormat(locale, { style: "unit", unit: "second", unitDisplay: "short" }).format(
      card.refresh.everySeconds,
    )
  );
}

export function dashboardPrompt(card: Card, m: M) {
  return m(msg("Update the dashboard card")) + " “" + card.title + "” (" + card.id + ").";
}
