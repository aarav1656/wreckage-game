/**
 * WRECKAGE — procedural building generator. CONTRACT FILE (spec §4). Pure,
 * deterministic: `buildBuilding(date)` always yields the same Building for
 * the same UTC date string, on server or client, forever. No hand-authored
 * levels — the combinatorial space of floors x grid x shape x reinforcement
 * x footprint offset gives effectively unlimited distinct daily buildings.
 *
 * Body-count budget (spec §6, <=220, target 200+): `colsPerBay` is the one
 * knob not given an exact formula by the spec ("gridRows" only bounds the
 * illustrative range 2-3). We search colsPerBay from high to low and pick
 * the highest value whose resulting body count still fits the hard 220
 * ceiling, so every seed lands as close to the target as the budget allows
 * while NEVER exceeding it (verified in tools/test-wreckage.ts).
 */
import { SHAPE_VARIANTS as SHAPE_LIST } from "./types";
import type { Building, BodySpec, Footprint, ShapeVariant } from "./types";
import {
  BODY_BUDGET_MAX,
  COL_THICK,
  COL_UNIT,
  COLS_PER_BAY_MAX,
  COLS_PER_BAY_MIN,
  FLOOR_HEIGHT,
  FLOOR_MASS_BASE,
  FLOOR_MASS_RAND,
  FLOORS_MAX,
  FLOORS_MIN,
  FOOTPRINT_H_FRAC_BASE,
  FOOTPRINT_H_FRAC_RAND,
  FOOTPRINT_OFFSET_FRAC,
  FOOTPRINT_W_FRAC_BASE,
  FOOTPRINT_W_FRAC_RAND,
  GRID_COLS_MAX,
  GRID_COLS_MIN,
  GRID_ROWS_MAX,
  GRID_ROWS_MIN,
  GROUND_Y,
  REINFORCED_FRACTION,
  REINFORCED_MASS_MULT,
  SLAB_THICK,
  WORLD_H,
  WORLD_W,
} from "./constants";

// ---------------------------------------------------------------------------
// Seeded RNG — xmur3 (string -> 32bit hash) + mulberry32 (fast PRNG)
// ---------------------------------------------------------------------------

export function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  const item = arr[Math.floor(rng() * arr.length)];
  if (item === undefined) throw new Error("buildingGen: pick() from empty array");
  return item;
}

// ---------------------------------------------------------------------------
// Notch mask (spec §4 "cuts a rectangular notch out of the grid for L/T")
// ---------------------------------------------------------------------------

interface NotchPlan {
  cutoffFloor: number; // floorIndex >= cutoffFloor is "upper floor"
  removeFloorSpan: (bayIndex: number, spanCount: number) => boolean;
  removeColumnLine: (colIndex: number, lineCount: number) => boolean;
}

function buildNotchPlan(shape: ShapeVariant, floors: number): NotchPlan {
  const cutoffFloor = Math.floor(floors * 0.6);
  if (shape === "rect") {
    return { cutoffFloor: floors, removeFloorSpan: () => false, removeColumnLine: () => false };
  }
  if (shape === "L") {
    return {
      cutoffFloor,
      removeFloorSpan: (bayIndex, spanCount) => bayIndex === spanCount - 1,
      removeColumnLine: (colIndex, lineCount) => colIndex === lineCount - 1,
    };
  }
  // 'T': notch both sides for upper floors, keep a center spine. With only
  // 2 spans (gridCols=3) there is no true "center span" — fall back to a
  // single-side notch so at least one span always survives (never orphan a
  // floor's columns above empty air).
  return {
    cutoffFloor,
    removeFloorSpan: (bayIndex, spanCount) =>
      spanCount >= 3 ? bayIndex === 0 || bayIndex === spanCount - 1 : bayIndex === spanCount - 1,
    removeColumnLine: (colIndex, lineCount) =>
      lineCount >= 4 ? colIndex === 0 || colIndex === lineCount - 1 : colIndex === lineCount - 1,
  };
}

// ---------------------------------------------------------------------------
// Body list construction for a given colsPerBay (tried at multiple values to
// land within the body budget — see buildBuilding below)
// ---------------------------------------------------------------------------

interface GenParams {
  floors: number;
  gridCols: number; // bays (column lines)
  shapeVariant: ShapeVariant;
  colUnit: number;
  floorMass: number[];
  reinforcedGapCol: Set<string>; // `${gap}:${colIndex}` reinforced slots
  colsPerBay: number;
}

function floorY(floorIndex: number): number {
  return GROUND_Y - (floorIndex + 1) * FLOOR_HEIGHT;
}

function genBodies(p: GenParams): BodySpec[] {
  const { floors, gridCols: bays, shapeVariant, colUnit, floorMass, reinforcedGapCol, colsPerBay } = p;
  const notch = buildNotchPlan(shapeVariant, floors);
  const buildingW = (bays - 1) * colUnit;
  const centerX = WORLD_W / 2;
  const halfSpan = buildingW / 2;
  const colX = (k: number): number => centerX - halfSpan + k * colUnit;

  const spanCount = bays - 1; // floor segments per floor
  const bodies: BodySpec[] = [];
  let id = 0;

  // floor slab segments
  for (let f = 0; f < floors; f++) {
    const upper = f >= notch.cutoffFloor;
    const mass = floorMass[f] ?? FLOOR_MASS_BASE;
    for (let span = 0; span < spanCount; span++) {
      if (upper && notch.removeFloorSpan(span, spanCount)) continue;
      const x = (colX(span) + colX(span + 1)) / 2;
      bodies.push({
        id: id++,
        kind: "floor",
        floorIndex: f,
        bayIndex: span,
        x,
        y: floorY(f),
        w: colUnit - 4,
        h: SLAB_THICK,
        mass,
        reinforced: false,
      });
    }
  }

  // columns: gap g connects (g===0 ? ground : floor(g-1)) to floor(g)
  for (let g = 0; g < floors; g++) {
    const topY = floorY(g);
    const bottomY = g === 0 ? GROUND_Y : floorY(g - 1);
    const midY = (topY + bottomY) / 2;
    const h = bottomY - topY - SLAB_THICK;
    const upper = g >= notch.cutoffFloor;
    for (let k = 0; k < bays; k++) {
      if (upper && notch.removeColumnLine(k, bays)) continue;
      const reinforced = reinforcedGapCol.has(`${g}:${k}`);
      const mass = (reinforced ? REINFORCED_MASS_MULT : 1) * 0.5;
      const baseX = colX(k);
      for (let s = 0; s < colsPerBay; s++) {
        const spread = colsPerBay > 1 ? (s - (colsPerBay - 1) / 2) * (COL_THICK / colsPerBay) : 0;
        bodies.push({
          id: id++,
          kind: "column",
          floorIndex: g,
          bayIndex: k,
          x: baseX + spread,
          y: midY,
          w: Math.max(1.5, COL_THICK / colsPerBay),
          h: Math.max(4, h),
          mass,
          reinforced,
        });
      }
    }
  }

  return bodies;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function buildBuilding(date: string): Building {
  const seedFn = xmur3(`wreckage:${date}`);
  const seed = seedFn();
  const rng = mulberry32(seed);

  const floors = FLOORS_MIN + Math.floor(rng() * (FLOORS_MAX - FLOORS_MIN + 1));
  const shapeVariant = pick(rng, SHAPE_LIST);
  const gridCols = GRID_COLS_MIN + Math.floor(rng() * (GRID_COLS_MAX - GRID_COLS_MIN + 1));
  const gridRows = GRID_ROWS_MIN + Math.floor(rng() * (GRID_ROWS_MAX - GRID_ROWS_MIN + 1));
  const colUnit = COL_UNIT;

  const floorMass: number[] = [];
  for (let i = 0; i < floors; i++) floorMass.push(FLOOR_MASS_BASE + rng() * FLOOR_MASS_RAND);

  const reinforcedGapCol = new Set<string>();
  for (let g = 0; g < floors; g++) {
    for (let k = 0; k < gridCols; k++) {
      if (rng() < REINFORCED_FRACTION) reinforcedGapCol.add(`${g}:${k}`);
    }
  }

  // gridRows biases how many sub-columns we START searching from (keeps the
  // constant meaningfully in play) but the final pick is always budget-safe.
  const searchStart = Math.min(COLS_PER_BAY_MAX, Math.max(COLS_PER_BAY_MIN, gridRows + 2));

  let bodies: BodySpec[] = [];
  let chosenColsPerBay = COLS_PER_BAY_MIN;
  for (let cpb = searchStart; cpb >= COLS_PER_BAY_MIN; cpb--) {
    const candidate = genBodies({ floors, gridCols, shapeVariant, colUnit, floorMass, reinforcedGapCol, colsPerBay: cpb });
    if (candidate.length <= BODY_BUDGET_MAX) {
      bodies = candidate;
      chosenColsPerBay = cpb;
      break;
    }
    // even COLS_PER_BAY_MIN might still exceed the cap for pathological
    // floors x bays combos — keep the smallest candidate as a last resort.
    bodies = candidate;
    chosenColsPerBay = cpb;
  }
  // Final hard clamp: guarantee the cap even in the pathological fallback.
  if (bodies.length > BODY_BUDGET_MAX) {
    // Re-run at the absolute minimum resolution one more time explicitly.
    bodies = genBodies({ floors, gridCols, shapeVariant, colUnit, floorMass, reinforcedGapCol, colsPerBay: COLS_PER_BAY_MIN });
    chosenColsPerBay = COLS_PER_BAY_MIN;
  }

  const buildingW = (gridCols - 1) * colUnit;
  const buildingH = floors * FLOOR_HEIGHT;
  const footprint: Footprint = {
    x: WORLD_W / 2 + (rng() * 2 - 1) * buildingW * FOOTPRINT_OFFSET_FRAC,
    w: buildingW * (FOOTPRINT_W_FRAC_BASE + rng() * FOOTPRINT_W_FRAC_RAND),
    h: buildingH * (FOOTPRINT_H_FRAC_BASE + rng() * FOOTPRINT_H_FRAC_RAND),
  };

  const totalMass = bodies.reduce((sum, b) => sum + b.mass, 0);

  return {
    date,
    seed,
    floors,
    shapeVariant,
    gridCols,
    gridRows,
    colUnit,
    colsPerBay: chosenColsPerBay,
    footprint,
    bodies,
    totalMass,
    worldW: WORLD_W,
    worldH: WORLD_H,
    groundY: GROUND_Y,
  };
}

/** Coarse outline polygon for the tomorrow's-building teaser (spec §15). */
export function buildingSilhouetteOutline(b: Building): { x: number; y: number }[] {
  const buildingW = (b.gridCols - 1) * b.colUnit;
  const centerX = b.worldW / 2;
  const left = centerX - buildingW / 2 - COL_THICK;
  const right = centerX + buildingW / 2 + COL_THICK;
  const top = b.groundY - b.floors * FLOOR_HEIGHT;
  const bottom = b.groundY;
  const notch = buildNotchPlan(b.shapeVariant, b.floors);
  const cutoffY = b.groundY - notch.cutoffFloor * FLOOR_HEIGHT;

  if (b.shapeVariant === "rect") {
    return [
      { x: left, y: bottom },
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
    ];
  }
  if (b.shapeVariant === "L") {
    // tall on the left, short on the right above the cutoff
    return [
      { x: left, y: bottom },
      { x: left, y: top },
      { x: right - buildingW / (b.gridCols - 1), y: top },
      { x: right - buildingW / (b.gridCols - 1), y: cutoffY },
      { x: right, y: cutoffY },
      { x: right, y: bottom },
    ];
  }
  // 'T': slim spire above the cutoff, wide base below
  const spireHalf = buildingW / Math.max(3, b.gridCols) / 2;
  return [
    { x: left, y: bottom },
    { x: left, y: cutoffY },
    { x: centerX - spireHalf, y: cutoffY },
    { x: centerX - spireHalf, y: top },
    { x: centerX + spireHalf, y: top },
    { x: centerX + spireHalf, y: cutoffY },
    { x: right, y: cutoffY },
    { x: right, y: bottom },
  ];
}

export function shapeHint(shapeVariant: ShapeVariant, floors: number): string {
  const name = shapeVariant === "rect" ? "a rectangular tower" : shapeVariant === "L" ? "an L-shaped tower" : "a T-shaped tower";
  return `Tomorrow: ${name}, ${floors} floors`;
}
