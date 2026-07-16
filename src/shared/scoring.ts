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

const GROUND_TOLERANCE = 10; // px slack for a resting body's center vs the ground line
/** Soft-score pad so a near-miss still pays points (tiny hard zone felt broken). */
const SCORE_PAD_X_FRAC = 0.4;
const SCORE_PAD_Y_PX = 28;
/** Distance (in pad radii) where soft credit hits zero. */
const SOFT_FALLOFF = 1.65;

export function footprintBounds(building: Building): {
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
} {
  const { footprint, groundY } = building;
  const left = footprint.x - footprint.w / 2;
  const right = footprint.x + footprint.w / 2;
  const top = groundY - footprint.h;
  const bottom = groundY + GROUND_TOLERANCE;
  return {
    left,
    right,
    top,
    bottom,
    cx: footprint.x,
    cy: (top + bottom) / 2,
  };
}

export function footprintContains(building: Building, x: number, y: number): boolean {
  const b = footprintBounds(building);
  return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
}

/**
 * 1 if fully inside the hard landing zone, then soft falloff by distance to
 * the zone rect so near-misses still pay. Zero beyond SOFT_FALLOFF * pad.
 */
export function massCreditAt(building: Building, x: number, y: number): number {
  const { footprint, groundY } = building;
  const hardLeft = footprint.x - footprint.w / 2;
  const hardRight = footprint.x + footprint.w / 2;
  const hardTop = groundY - footprint.h;
  const hardBottom = groundY + GROUND_TOLERANCE;

  if (x >= hardLeft && x <= hardRight && y >= hardTop && y <= hardBottom) return 1;

  // Distance to nearest point on the hard footprint rect
  const nearestX = Math.min(Math.max(x, hardLeft), hardRight);
  const nearestY = Math.min(Math.max(y, hardTop), hardBottom);
  const dist = Math.hypot(x - nearestX, y - nearestY);
  const pad = Math.max(footprint.w * SCORE_PAD_X_FRAC, SCORE_PAD_Y_PX, 22);
  const zeroAt = pad * SOFT_FALLOFF;
  if (dist >= zeroAt) return 0;
  return Math.max(0, 1 - dist / zeroAt) * 0.78;
}

/** accuracy% = mass-weighted credit of final body centroids vs the landing zone. */
export function computeAccuracy(building: Building, snapshot: BodySnapshot[]): number {
  if (building.totalMass <= 0) return 0;
  const byId = new Map(building.bodies.map((b) => [b.id, b]));
  let landedMass = 0;
  for (const s of snapshot) {
    const spec = byId.get(s.id);
    if (!spec) continue;
    landedMass += spec.mass * massCreditAt(building, s.x, s.y);
  }
  const pct = (landedMass / building.totalMass) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

/**
 * Anti-cheat sanity checks (spec §7). Lenient enough for real Matter collapses
 * (slow-mo can stretch tick counts; debris can leave the frame briefly) while
 * still blocking empty/garbage payloads.
 */
export function validateSnapshot(building: Building, snapshot: BodySnapshot[], ticksElapsed: number): ValidationResult {
  // 3x grace: slow-mo + long settle + mobile jank was rejecting real runs
  const maxTicks = MAX_TICKS_ELAPSED * 3;
  if (!Number.isFinite(ticksElapsed) || ticksElapsed < 0 || ticksElapsed > maxTicks) {
    return { ok: false, reason: "TICKS_OUT_OF_RANGE" };
  }
  if (!Array.isArray(snapshot) || snapshot.length === 0) {
    return { ok: false, reason: "EMPTY_SNAPSHOT" };
  }
  const byId = new Map(building.bodies.map((b) => [b.id, b]));
  // Accept subset or superset filtered to known body ids (debris ribbons etc.)
  const known = snapshot.filter((s) => byId.has(s.id));
  if (known.length < Math.min(3, building.bodies.length)) {
    return { ok: false, reason: "BODY_COUNT_MISMATCH" };
  }
  const seen = new Set<number>();
  // Very generous: blast can fling slabs across multiple world widths
  const maxDisplacement = Math.max(1, ticksElapsed) * MAX_VELOCITY_PER_TICK * 2 + building.worldW * 4;
  for (const s of known) {
    if (seen.has(s.id)) return { ok: false, reason: "DUPLICATE_BODY_ID" };
    seen.add(s.id);
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.angle)) {
      return { ok: false, reason: "NON_FINITE_POSITION" };
    }
    const spec = byId.get(s.id)!;
    const dist = Math.hypot(s.x - spec.x, s.y - spec.y);
    if (dist > maxDisplacement) return { ok: false, reason: "DISPLACEMENT_TOO_LARGE" };
  }
  return { ok: true };
}
