/**
 * WRECKAGE — shared domain types. CONTRACT FILE: server and client both
 * import from here; neither side may redefine these shapes.
 * Spec: specs/WRECKAGE-SPEC.md
 */

export const SHAPE_VARIANTS = ["rect", "L", "T"] as const;
export type ShapeVariant = (typeof SHAPE_VARIANTS)[number];

export type BodyKind = "floor" | "column";

/**
 * One rectangle physics body in the pre-detonation structure. `id` is a
 * stable index into `Building.bodies` (0-based) and is the ONLY identifier
 * used across the client sim, the replay codec, and server-side scoring —
 * never re-derived from floor/bay indices at read time.
 */
export interface BodySpec {
  id: number;
  kind: BodyKind;
  floorIndex: number; // 0 = lowest floor above ground
  bayIndex: number; // which column line / bay-span this body belongs to
  /** center position in world px, pre-detonation rest pose */
  x: number;
  y: number;
  w: number;
  h: number;
  mass: number;
  reinforced: boolean;
}

/** Target landing zone, ground-anchored rectangle (spec §4/§7). */
export interface Footprint {
  x: number; // center x
  w: number;
  h: number; // vertical tolerance band, measured up from GROUND_Y
}

export interface Building {
  /** ISO UTC date this building is "today" for, e.g. "2026-07-07" */
  date: string;
  seed: number;
  floors: number;
  shapeVariant: ShapeVariant;
  gridCols: number;
  gridRows: number;
  colUnit: number;
  colsPerBay: number;
  footprint: Footprint;
  bodies: BodySpec[];
  totalMass: number;
  worldW: number;
  worldH: number;
  groundY: number;
}

/** Minimal descriptor + outline used to render tomorrow's silhouette teaser. */
export interface TeaserSilhouette {
  date: string;
  shapeVariant: ShapeVariant;
  floors: number;
  gridCols: number;
  /** dim outline polygon, world px, closed ring (first point not repeated) */
  outline: { x: number; y: number }[];
  hint: string;
}

export interface Charge {
  x: number;
  y: number;
}

/** Final rest-pose snapshot of every body, sent client -> server for scoring. */
export interface BodySnapshot {
  id: number;
  x: number;
  y: number;
  angle: number;
}

export interface ReplayKeyframeSample {
  id: number;
  x: number;
  y: number;
  angle: number;
}

export interface ReplayKeyframe {
  /** ms since detonation */
  t: number;
  bodies: ReplayKeyframeSample[];
}

/**
 * Delta-encoded, quantized replay payload (spec §14). Bodies are recorded in
 * a FIXED order every keyframe (Building.bodies order) so no per-frame id
 * array is needed — only a per-frame presence bitmap for bodies that have
 * gone to sleep/off-world and stop being recorded early.
 */
export interface PackedReplay {
  v: 1;
  bodyCount: number;
  tickMs: number;
  frameCount: number;
  /** base64 Int16Array: frame0 absolute quantized x,y,angle for every body */
  x0: string;
  y0: string;
  a0: string;
  /** base64 Int16Array: per-frame presence count (bodies still active) */
  counts: string;
  /** base64 Int16Array: per-sample body id (only needed once bodies drop out) */
  ids: string;
  /** base64 Int16Array: quantized deltas from the previous recorded sample of that body */
  dx: string;
  dy: string;
  da: string;
}

export interface AttemptRecord {
  accuracy: number;
  ts: number;
}

export interface LeaderboardRow {
  username: string;
  accuracy: number;
  rank: number;
}

export type LeaderboardScope = "daily" | "alltime";
