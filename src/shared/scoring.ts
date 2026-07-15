/**
 * WRECKAGE — server-authoritative scoring (spec §7). Pure geometry against
 * the seed-derived footprint polygon; NEVER trusts a client-sent percentage.
 *
 * No headless physics re-simulation runs here — the spec itself documents
 * this as an accepted limitation ("bound obvious spoofing without a full
 * server-side re-simulation", spec §7), unlike SIEGE's ghost-raid AI which
 * genuinely needs a live sim to *aim*. Wreckage's server only needs the
 * bodies' REST positions, which the client already computed; recomputing
 * accuracy from those positions is math, not physics.
 */
import type { Building, BodySnapshot } from "./types";
import { MAX_TICKS_ELAPSED, MAX_VELOCITY_PER_TICK } from "./constants";

const GROUND_TOLERANCE = 6; // px slack for a resting body's center vs the ground line

export function footprintContains(building: Building, x: number, y: number): boolean {
  const { footprint, groundY } = building;
  const left = footprint.x - footprint.w / 2;
  const right = footprint.x + footprint.w / 2;
  const top = groundY - footprint.h;
  const bottom = groundY + GROUND_TOLERANCE;
  return x >= left && x <= right && y >= top && y <= bottom;
}

/** accuracy% = mass-weighted share of bodies whose final centroid lands inside the footprint. */
export function computeAccuracy(building: Building, snapshot: BodySnapshot[]): number {
  if (building.totalMass <= 0) return 0;
  const byId = new Map(building.bodies.map((b) => [b.id, b]));
  let landedMass = 0;
  for (const s of snapshot) {
    const spec = byId.get(s.id);
    if (!spec) continue;
    if (footprintContains(building, s.x, s.y)) landedMass += spec.mass;
  }
  const pct = (landedMass / building.totalMass) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

/**
 * Anti-cheat sanity checks (spec §7): body count matches the day's expected
 * count; per-body displacement bounded by elapsed ticks * max velocity;
 * ticksElapsed itself bounded by the settle timeout + grace window.
 */
export function validateSnapshot(building: Building, snapshot: BodySnapshot[], ticksElapsed: number): ValidationResult {
  if (!Number.isFinite(ticksElapsed) || ticksElapsed < 0 || ticksElapsed > MAX_TICKS_ELAPSED) {
    return { ok: false, reason: "TICKS_OUT_OF_RANGE" };
  }
  if (snapshot.length !== building.bodies.length) {
    return { ok: false, reason: "BODY_COUNT_MISMATCH" };
  }
  const byId = new Map(building.bodies.map((b) => [b.id, b]));
  const seen = new Set<number>();
  const maxDisplacement = ticksElapsed * MAX_VELOCITY_PER_TICK + building.worldW; // generous ceiling incl. blast radius
  for (const s of snapshot) {
    if (seen.has(s.id)) return { ok: false, reason: "DUPLICATE_BODY_ID" };
    seen.add(s.id);
    const spec = byId.get(s.id);
    if (!spec) return { ok: false, reason: "UNKNOWN_BODY_ID" };
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.angle)) {
      return { ok: false, reason: "NON_FINITE_POSITION" };
    }
    const dist = Math.hypot(s.x - spec.x, s.y - spec.y);
    if (dist > maxDisplacement) return { ok: false, reason: "DISPLACEMENT_TOO_LARGE" };
    // world bounds with generous margin (debris can fly off-frame briefly)
    if (s.y > building.groundY + building.worldH || s.y < -building.worldH) {
      return { ok: false, reason: "POSITION_OUT_OF_WORLD" };
    }
  }
  return { ok: true };
}
