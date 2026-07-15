/**
 * Load live Reddit identity for SnooCrest (server-only).
 */
import { reddit } from "@devvit/web/server";
import {
  fallbackCrest,
  renownFrom,
  renownLabel,
  type SnooCrest,
} from "../../shared/crest";

export async function loadSnooCrest(username: string): Promise<SnooCrest> {
  if (!username) return fallbackCrest("unknown");
  try {
    const user = await reddit.getUserByUsername(username);
    if (!user) return fallbackCrest(username);

    const linkKarma = user.linkKarma ?? 0;
    const commentKarma = user.commentKarma ?? 0;
    const totalKarma = linkKarma + commentKarma;
    const createdAt =
      user.createdAt instanceof Date ? user.createdAt : new Date(user.createdAt as unknown as string);
    const ageMs = Date.now() - createdAt.getTime();
    const accountAgeYears = Math.max(0, ageMs / (365.25 * 24 * 3600 * 1000));

    let snoovatarUrl: string | null = null;
    try {
      snoovatarUrl = (await reddit.getSnoovatarUrl(username)) ?? null;
    } catch (err) {
      console.error("[crest] getSnoovatarUrl failed:", err);
    }

    const renown = renownFrom(totalKarma, accountAgeYears);
    return {
      username,
      totalKarma,
      linkKarma,
      commentKarma,
      accountAgeYears: Math.round(accountAgeYears * 10) / 10,
      snoovatarUrl,
      renown,
      renownLabel: renownLabel(renown),
    };
  } catch (err) {
    console.error("[crest] loadSnooCrest failed:", err);
    return fallbackCrest(username);
  }
}
