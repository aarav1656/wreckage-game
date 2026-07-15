/**
 * WRECKAGE — daily building lifecycle (spec §4, §10). Generation is pure and
 * deterministic per UTC date (shared/buildingGen.ts), so "ensure" is just an
 * idempotent get-or-generate-and-cache; the rotation cron additionally
 * pre-computes tomorrow's teaser silhouette and archives yesterday's scores.
 */
import { buildBuilding, buildingSilhouetteOutline, shapeHint } from "../../shared/buildingGen";
import type { Building, TeaserSilhouette } from "../../shared/types";
import {
  getBuilding,
  getHistory,
  isoDateUtc,
  leaderboardCard,
  saveBuilding,
  saveHistory,
  saveTeaser,
  scoresKey,
  topN,
  tomorrowIsoUtc,
  yesterdayIsoUtc,
} from "./redis";

export async function ensureBuildingForDate(date: string): Promise<Building> {
  const existing = await getBuilding(date);
  if (existing) return existing;
  const building = buildBuilding(date);
  await saveBuilding(building);
  return building;
}

export async function ensureTeaserForDate(date: string): Promise<TeaserSilhouette> {
  const building = await ensureBuildingForDate(date);
  const teaser: TeaserSilhouette = {
    date,
    shapeVariant: building.shapeVariant,
    floors: building.floors,
    gridCols: building.gridCols,
    outline: buildingSilhouetteOutline(building),
    hint: shapeHint(building.shapeVariant, building.floors),
  };
  await saveTeaser(teaser);
  return teaser;
}

export interface RotationResult {
  rotatedDate: string;
  nextDate: string;
  archivedParticipants: number;
}

/**
 * Cron target for POST /internal/jobs/rotate-building (spec §10, midnight
 * UTC). Ensures today's + tomorrow's buildings and tomorrow's teaser exist,
 * and archives yesterday's daily leaderboard into a lightweight summary
 * before that sorted set ages out (TTL set at write time in redis.ts).
 */
export async function rotateBuilding(now = new Date()): Promise<RotationResult> {
  const today = isoDateUtc(now);
  const yesterday = yesterdayIsoUtc(now);
  const tomorrow = tomorrowIsoUtc(now);

  await ensureBuildingForDate(today);
  await ensureTeaserForDate(tomorrow);

  const existingHistory = await getHistory(yesterday);
  let archivedParticipants = existingHistory?.participants ?? 0;
  if (!existingHistory) {
    const top = await topN(scoresKey(yesterday), 1);
    const winnerEntry = top[0];
    const participants = await leaderboardCard(scoresKey(yesterday));
    archivedParticipants = participants;
    await saveHistory({
      date: yesterday,
      winner: winnerEntry?.member ?? null,
      topAccuracy: winnerEntry?.score ?? 0,
      participants,
    });
  }

  return { rotatedDate: yesterday, nextDate: tomorrow, archivedParticipants };
}
