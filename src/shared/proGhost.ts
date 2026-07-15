/**
 * WRECKAGE — deterministic "PRO HINT" charge ghosts.
 * Visual-only skill guide when the API does not expose top-player charges.
 * Seeded from the building date so every player sees the same hint.
 */
import type { Building, Charge } from "./types";
import { CHARGE_RADIUS, MAX_CHARGES } from "./constants";
import { mulberry32, xmur3 } from "./buildingGen";

/**
 * Invent a pro placement from the building seed: prefer mass near columns
 * and lower floors (where charges tend to start a clean collapse).
 * Labeled "PRO HINT" in UI — never claimed as a real player.
 */
export function inventProGhostCharges(building: Building, count = MAX_CHARGES): Charge[] {
  const seedFn = xmur3(`wreckage-pro-ghost:${building.date}:${building.seed}`);
  const rng = mulberry32(seedFn());

  const columns = building.bodies.filter((b) => b.kind === "column");
  const floors = building.bodies.filter((b) => b.kind === "floor");
  const pool = columns.length > 0 ? columns : floors.length > 0 ? floors : building.bodies;
  if (pool.length === 0) {
    return [
      { x: building.footprint.x, y: building.groundY - building.footprint.h * 0.5 },
    ];
  }

  // Bias toward lower floors and reinforced columns (harder targets that pros hit)
  const scored = pool
    .map((b) => {
      const floorBias = 1 / (1 + b.floorIndex * 0.35);
      const reinBias = b.reinforced ? 1.4 : 1;
      const massBias = Math.min(2, b.mass / FLOOR_MASS_PROXY);
      return { b, w: floorBias * reinBias * massBias * (0.7 + rng() * 0.6) };
    })
    .sort((a, c) => c.w - a.w);

  const picks: Charge[] = [];
  const minSep = CHARGE_RADIUS * 0.55;

  for (const item of scored) {
    if (picks.length >= count) break;
    const jitterX = (rng() - 0.5) * 18;
    const jitterY = (rng() - 0.5) * 14;
    const candidate: Charge = {
      x: clamp(item.b.x + jitterX, 12, building.worldW - 12),
      y: clamp(item.b.y + jitterY, 12, building.groundY + 20),
    };
    const tooClose = picks.some((p) => Math.hypot(p.x - candidate.x, p.y - candidate.y) < minSep);
    if (tooClose) continue;
    picks.push(candidate);
  }

  // Fill remaining with footprint-biased points if pool was sparse
  while (picks.length < Math.min(count, 3)) {
    const fx = building.footprint.x + (rng() - 0.5) * building.footprint.w * 0.7;
    const fy = building.groundY - building.footprint.h * (0.35 + rng() * 0.5);
    const candidate: Charge = {
      x: clamp(fx, 12, building.worldW - 12),
      y: clamp(fy, 12, building.groundY + 20),
    };
    const tooClose = picks.some((p) => Math.hypot(p.x - candidate.x, p.y - candidate.y) < minSep * 0.7);
    if (!tooClose) picks.push(candidate);
    else break;
  }

  return picks;
}

const FLOOR_MASS_PROXY = 1.3;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
