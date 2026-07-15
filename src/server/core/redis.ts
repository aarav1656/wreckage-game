/**
 * WRECKAGE — Redis schema layer (spec §8). Devvit Redis supports hashes,
 * sorted sets, and key-value ONLY — no `sAdd`/`sCard`. Set-like membership
 * is emulated with `hSet` + `hLen`/`hKeys`. This module owns every read/
 * write of a `wreckage:*` key; no other server file touches redis directly.
 */
import { redis } from "@devvit/web/server";
import type { ZMember } from "@devvit/redis";
import type { Building, PackedReplay, TeaserSilhouette } from "../../shared/types";
import { ATTEMPT_TTL_S, BUILDING_TTL_S, REPLAY_TTL_S } from "../../shared/constants";

// ---------------------------------------------------------------------------
// Dates (spec §4: seed = mulberry32(xmur3("wreckage:" + isoDateUTC)))
// ---------------------------------------------------------------------------

export function isoDateUtc(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function tomorrowIsoUtc(d = new Date()): string {
  return isoDateUtc(new Date(d.getTime() + 24 * 3600 * 1000));
}

export function yesterdayIsoUtc(d = new Date()): string {
  return isoDateUtc(new Date(d.getTime() - 24 * 3600 * 1000));
}

// ---------------------------------------------------------------------------
// Key builders (spec §8)
// ---------------------------------------------------------------------------

export const buildingKey = (date: string): string => `wreckage:building:${date}`;
export const scoresKey = (date: string): string => `wreckage:scores:${date}`;
export const alltimeKey = "wreckage:alltime";
export const attemptsKey = (date: string): string => `wreckage:attempts:${date}`;
export const replayKey = (date: string, userId: string): string => `wreckage:replay:${date}:${userId}`;
export const streakKey = (userId: string): string => `wreckage:streak:${userId}`;
export const teaserKey = (date: string): string => `wreckage:teaser:${date}`;
export const historyKey = (date: string): string => `wreckage:history:${date}`;

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

export async function getBuilding(date: string): Promise<Building | undefined> {
  const raw = await redis.get(buildingKey(date));
  if (!raw) return undefined;
  return JSON.parse(raw) as Building;
}

export async function saveBuilding(building: Building): Promise<void> {
  await redis.set(buildingKey(building.date), JSON.stringify(building), {
    expiration: new Date(Date.now() + BUILDING_TTL_S * 1000),
  });
}

// ---------------------------------------------------------------------------
// Attempts (one attempt/day gate, spec §8)
// ---------------------------------------------------------------------------

export async function hasAttempted(date: string, userId: string): Promise<boolean> {
  const v = await redis.hGet(attemptsKey(date), userId);
  return v !== undefined;
}

export async function markAttempted(date: string, userId: string): Promise<void> {
  await redis.hSet(attemptsKey(date), { [userId]: "1" });
  await redis.expire(attemptsKey(date), ATTEMPT_TTL_S);
}

export async function attemptsToday(date: string): Promise<number> {
  return redis.hLen(attemptsKey(date));
}

// ---------------------------------------------------------------------------
// Leaderboards (daily sorted set per date + one persistent all-time set)
// ---------------------------------------------------------------------------

export async function recordDailyScore(date: string, userId: string, accuracy: number): Promise<void> {
  const member: ZMember = { member: userId, score: accuracy };
  await redis.zAdd(scoresKey(date), member);
  await redis.expire(scoresKey(date), ATTEMPT_TTL_S);
}

export async function recordAllTimeBestIfHigher(userId: string, accuracy: number): Promise<number> {
  const existing = await redis.zScore(alltimeKey, userId);
  const best = Math.max(existing ?? 0, accuracy);
  if (best !== existing) {
    const member: ZMember = { member: userId, score: best };
    await redis.zAdd(alltimeKey, member);
  }
  return best;
}

export async function rankOf(key: string, userId: string): Promise<number> {
  const card = await redis.zCard(key);
  const ascRank = await redis.zRank(key, userId);
  if (ascRank === undefined) return card + 1;
  return card - ascRank;
}

export async function topN(key: string, n: number): Promise<{ member: string; score: number }[]> {
  return redis.zRange(key, 0, n - 1, { by: "rank", reverse: true });
}

export async function scoreOf(key: string, userId: string): Promise<number | undefined> {
  return redis.zScore(key, userId);
}

export async function leaderboardCard(key: string): Promise<number> {
  return redis.zCard(key);
}

// ---------------------------------------------------------------------------
// Streaks (spec §8)
// ---------------------------------------------------------------------------

export interface StreakRecord {
  count: number;
  lastDate: string;
}

export async function getStreak(userId: string): Promise<StreakRecord> {
  const h = await redis.hGetAll(streakKey(userId));
  return { count: h.count ? parseInt(h.count, 10) : 0, lastDate: h.lastDate ?? "" };
}

/** Advances the streak on a fresh attempt for `date`; idempotent per date. */
export async function bumpStreak(userId: string, date: string, yesterday: string): Promise<number> {
  const current = await getStreak(userId);
  if (current.lastDate === date) return current.count; // already counted today
  const nextCount = current.lastDate === yesterday ? current.count + 1 : 1;
  await redis.hSet(streakKey(userId), { count: String(nextCount), lastDate: date });
  return nextCount;
}

// ---------------------------------------------------------------------------
// Replays
// ---------------------------------------------------------------------------

export interface StoredReplay {
  username: string;
  accuracy: number;
  replay: PackedReplay;
  ts: number;
  /** Charge placement for rival ghost rings (friend beat path). */
  charges?: Array<{ x: number; y: number }>;
}

export async function saveReplay(date: string, userId: string, rec: StoredReplay): Promise<void> {
  await redis.set(replayKey(date, userId), JSON.stringify(rec), {
    expiration: new Date(Date.now() + REPLAY_TTL_S * 1000),
  });
}

export async function getReplay(date: string, userId: string): Promise<StoredReplay | undefined> {
  const raw = await redis.get(replayKey(date, userId));
  if (!raw) return undefined;
  return JSON.parse(raw) as StoredReplay;
}

// ---------------------------------------------------------------------------
// Teaser (spec §15)
// ---------------------------------------------------------------------------

export async function saveTeaser(teaser: TeaserSilhouette): Promise<void> {
  await redis.set(teaserKey(teaser.date), JSON.stringify(teaser), {
    expiration: new Date(Date.now() + BUILDING_TTL_S * 1000),
  });
}

export async function getTeaser(date: string): Promise<TeaserSilhouette | undefined> {
  const raw = await redis.get(teaserKey(date));
  if (!raw) return undefined;
  return JSON.parse(raw) as TeaserSilhouette;
}

// ---------------------------------------------------------------------------
// History (rotation-cron archive, spec §10)
// ---------------------------------------------------------------------------

export interface HistorySummary {
  date: string;
  winner: string | null;
  topAccuracy: number;
  participants: number;
}

export async function saveHistory(summary: HistorySummary): Promise<void> {
  await redis.set(historyKey(summary.date), JSON.stringify(summary));
}

export async function getHistory(date: string): Promise<HistorySummary | undefined> {
  const raw = await redis.get(historyKey(date));
  if (!raw) return undefined;
  return JSON.parse(raw) as HistorySummary;
}
