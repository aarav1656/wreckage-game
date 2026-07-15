/**
 * WRECKAGE — shared gameplay constants. CONTRACT FILE (spec §2-§8).
 * Server generation/scoring and client sim both read these; change here or
 * nowhere. Values not pinned to an exact number by the spec (e.g. charge
 * radius, base force) are calibrated here once and reused everywhere.
 */

// ---------- World (physics/logical px, side-elevation view) ----------

export const WORLD_W = 400;
export const WORLD_H = 760;
/** ground line — buildings rise upward (smaller y) from here */
export const GROUND_Y = 680;

// ---------- Building generator (spec §4) ----------

export const FLOORS_MIN = 6;
export const FLOORS_MAX = 14; // exclusive upper bound offset: 6 + floor(rand()*9) -> 6..14
export const GRID_COLS_MIN = 3;
export const GRID_COLS_MAX = 5; // 3 + floor(rand()*3) -> 3..5
export const GRID_ROWS_MIN = 2;
export const GRID_ROWS_MAX = 3; // 2 + floor(rand()*2) -> 2..3
export const COL_UNIT = 24; // px, fixed column pitch (spec §4 colUnit)
export const FLOOR_HEIGHT = 34; // px story height (center-to-center of floor slabs)
export const SLAB_THICK = 10; // px floor slab rectangle thickness
export const COL_THICK = 8; // px single column thickness (subdivided by colsPerBay)
export const REINFORCED_FRACTION = 0.15; // ~15% of column-gap slots, mass x1.8
export const REINFORCED_MASS_MULT = 1.8;
export const FLOOR_MASS_BASE = 1.0;
export const FLOOR_MASS_RAND = 0.6; // floorMass[i] = 1.0 + rand()*0.6

// Body-count budget (spec §6): <=220 physics bodies pre-detonation, target 200+.
export const BODY_BUDGET_MAX = 220;
export const BODY_BUDGET_TARGET = 210;
export const COLS_PER_BAY_MIN = 1;
export const COLS_PER_BAY_MAX = 6;

// Footprint (spec §4): fraction of building bbox.
// Wider than early builds: a 0.45w zone on a 3-bay tower was ~39px and felt unwinnable.
export const FOOTPRINT_W_FRAC_BASE = 0.72;
export const FOOTPRINT_W_FRAC_RAND = 0.18;
export const FOOTPRINT_H_FRAC_BASE = 0.5;
export const FOOTPRINT_H_FRAC_RAND = 0.18;
export const FOOTPRINT_OFFSET_FRAC = 0.1; // rand_signed() * buildingW * 0.1

// ---------- Charges (spec §5) ----------

export const MAX_CHARGES = 3;
export const CHARGE_RADIUS = 140; // px, R in the falloff formula
export const CHARGE_BASE_FORCE = 0.035; // baseForce, spec range 0.02-0.05
export const CHARGE_IMPULSE_CAP_PER_MASS = 40; // impulse <= 40 * body.mass
export const CHARGE_SHOCKWAVE_TICKS = 4; // spec §5: 4 additional ticks, linear decay

// ---------- Physics perf plan (spec §6) ----------

export const FIXED_DT_MS = 1000 / 60;
export const SLEEP_THRESHOLD_TICKS = 60;
export const POSITION_ITERATIONS = 6;
export const VELOCITY_ITERATIONS = 4;

// ---------- Settle detection (spec §7) ----------

export const SETTLE_VELOCITY_EPS = 0.05;
export const SETTLE_TICKS_REQUIRED = 90;
export const SETTLE_HARD_TIMEOUT_MS = 8000;

// ---------- Anti-cheat bounds (spec §7) ----------

/** legitimate per-tick displacement ceiling used to sanity-check a snapshot */
export const MAX_VELOCITY_PER_TICK = 30; // px/tick at 60fps, generous ceiling post-blast
export const MAX_TICKS_ELAPSED = Math.ceil(SETTLE_HARD_TIMEOUT_MS / FIXED_DT_MS) + SETTLE_TICKS_REQUIRED;

// ---------- Replay (spec §14) ----------

export const REPLAY_CAPTURE_TICK_STRIDE = 3; // every 3 physics ticks
export const REPLAY_CAPTURE_WINDOW_MS = 4000; // for up to 4s
export const REPLAY_TICK_MS = FIXED_DT_MS * REPLAY_CAPTURE_TICK_STRIDE;
export const MAX_REPLAY_KEYFRAMES = Math.ceil(REPLAY_CAPTURE_WINDOW_MS / REPLAY_TICK_MS);
export const MAX_REPLAY_BYTES = 15 * 1024; // spec: "under ~15KB even at 200+ bodies"
export const POSITION_QUANT = 4; // x,y stored as int16 * this factor (0.25px resolution)
export const ANGLE_QUANT = 100; // angle stored as int16 * this factor (rad*100)

// ---------- Redis (spec §8) ----------

export const LEADERBOARD_TOP_N = 50;
export const REPLAY_TTL_S = 30 * 24 * 3600;
export const BUILDING_TTL_S = 3 * 24 * 3600;
export const ATTEMPT_TTL_S = 3 * 24 * 3600;

// ---------- Scheduler (spec §10) ----------

export const ROTATE_CRON = "0 0 * * *";
