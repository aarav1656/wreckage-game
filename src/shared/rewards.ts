/**
 * Wreckage reward math: stars, demolition points, daily mission tiers.
 * Pure functions. Client Result UI and server share the same bands so
 * brag copy and HUD never disagree.
 */

export type MissionId = "rookie" | "operator" | "master";

export interface MissionTier {
  id: MissionId;
  label: string;
  /** Minimum accuracy % to clear this tier */
  threshold: number;
  blurb: string;
}

/** Three clearable "levels" on today's single building. */
export const DAILY_MISSIONS: readonly MissionTier[] = [
  {
    id: "rookie",
    label: "ROOKIE DROP",
    threshold: 25,
    blurb: "Land a quarter of the mass in the zone",
  },
  {
    id: "operator",
    label: "OPERATOR",
    threshold: 50,
    blurb: "Half the tower inside the line",
  },
  {
    id: "master",
    label: "MASTER BLASTER",
    threshold: 75,
    blurb: "Three-quarters clean. Viral territory",
  },
] as const;

export function starsFromAccuracy(accuracy: number): number {
  const a = Math.max(0, Math.min(100, accuracy));
  if (a >= 75) return 3;
  if (a >= 50) return 2;
  if (a >= 25) return 1;
  if (a >= 10) return 1; // participation star so a real collapse still pays
  return 0;
}

/**
 * Demolition points: accuracy is the bulk of the score, stars and style
 * stamp add juice so a clean run feels bigger than the raw %.
 */
export function demolitionPoints(opts: {
  accuracy: number;
  stars: number;
  styleBonus?: number;
  improvedBest?: boolean;
}): number {
  const acc = Math.max(0, Math.min(100, Math.round(opts.accuracy)));
  const starBonus = opts.stars * 40;
  const style = Math.max(0, Math.round(opts.styleBonus ?? 0));
  const bestBonus = opts.improvedBest ? 100 : 0;
  return acc * 10 + starBonus + style + bestBonus;
}

export function stylePointBonus(styleId: string | undefined): number {
  switch (styleId) {
    case "SURGICAL_STRIKE":
      return 80;
    case "TOTAL_ANNIHILATION":
      return 60;
    case "RAMPAGE":
      return 45;
    case "CONTROLLED_DEMOLITION":
      return 35;
    case "SPAGHETTI_STRUCTURE":
      return 10;
    default:
      return 15;
  }
}

export function missionsCleared(accuracy: number): MissionTier[] {
  return DAILY_MISSIONS.filter((m) => accuracy >= m.threshold);
}

export function nextMission(accuracy: number): MissionTier | null {
  return DAILY_MISSIONS.find((m) => accuracy < m.threshold) ?? null;
}

export function starGlyphs(stars: number): string {
  const s = Math.max(0, Math.min(3, Math.round(stars)));
  return "★".repeat(s) + "☆".repeat(3 - s);
}

/** Short coaching line so a low score still teaches the next move. */
export function coachingTip(opts: {
  accuracy: number;
  styleId?: string;
}): string {
  if (opts.accuracy >= 75) return "Master clear. Dare a friend to beat it.";
  if (opts.accuracy >= 50) return "Solid drop. Nudge charges lower for the last star.";
  if (opts.accuracy >= 25) return "In the zone. Stack charges near the base columns.";
  if (opts.styleId === "SPAGHETTI_STRUCTURE") {
    return "Tower flopped sideways. Place charges closer to the yellow landing zone.";
  }
  if (opts.accuracy < 10) {
    return "Mass never hit the zone. Put all 3 charges low, then hold the plunger.";
  }
  return "Try PRO HINT once, then beat that layout by a few percent.";
}
