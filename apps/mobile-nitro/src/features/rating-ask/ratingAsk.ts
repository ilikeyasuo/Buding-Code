import { Platform } from "nitro-ui-core";

import { openUrl, t3Platform } from "../../platform/native.ts";
import type { RatingAskRecord } from "../../state/preferences.logic.ts";

export const RATING_ASK_MIN_USE_DAYS = 5;
const DAY_MS = 24 * 60 * 60_000;
export const RATING_ASK_MIN_AGE_MS = 7 * DAY_MS;
export const RATING_ASK_COOLDOWN_MS = 60 * DAY_MS;

const APP_STORE_REVIEW_URL = "https://apps.apple.com/app/t3-code/id6743839106?action=write-review";
const X_POST_TEXT = "Feedback for Bud Code: ";
const X_APP_POST_URL = `twitter://post?message=${encodeURIComponent(X_POST_TEXT)}`;
const X_WEB_POST_URL = `https://x.com/intent/post?text=${encodeURIComponent(X_POST_TEXT)}`;

export function localDayString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function withRecordedRatingUse(
  record: RatingAskRecord,
  now = Date.now(),
): RatingAskRecord | null {
  const today = localDayString(new Date(now));
  if (record.days.includes(today)) return null;
  return {
    ...record,
    days: [...record.days, today].slice(-RATING_ASK_MIN_USE_DAYS),
    firstUse: record.firstUse ?? now,
  };
}

export function isRatingAskDue(record: RatingAskRecord, now = Date.now()): boolean {
  if (record.done || record.days.length < RATING_ASK_MIN_USE_DAYS || record.firstUse === null) {
    return false;
  }
  if (now - record.firstUse < RATING_ASK_MIN_AGE_MS) return false;
  return record.lastAsked === null || now - record.lastAsked >= RATING_ASK_COOLDOWN_MS;
}

export async function openStoreReviewPage(): Promise<void> {
  if (Platform.OS === "android") {
    const bundleId = t3Platform().getAppBuild().bundleId || "com.t3tools.nitrotrial";
    const ok = await t3Platform().openURL(
      `https://play.google.com/store/apps/details?id=${encodeURIComponent(bundleId)}`,
    );
    if (!ok) throw new Error("Could not open store page");
    return;
  }
  const ok = await t3Platform().openURL(APP_STORE_REVIEW_URL);
  if (!ok) throw new Error("Could not open store page");
}

export async function openFeedbackXPost(): Promise<void> {
  const openedApp = await t3Platform()
    .openURL(X_APP_POST_URL)
    .catch(() => false);
  if (!openedApp) {
    openUrl(X_WEB_POST_URL);
  }
}
