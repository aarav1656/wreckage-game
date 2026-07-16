/**
 * WRECKAGE — deterministic scoring + replay round-trip test. Run with:
 *   ./node_modules/.bin/tsx tools/test-wreckage.ts
 * No mocks: exercises the real shared/buildingGen, shared/scoring, and
 * shared/replayCodec pure functions against a seeded building, exactly as
 * the server and client do.
 */
import { buildBuilding, buildingSilhouetteOutline, shapeHint } from "../src/shared/buildingGen";
import { computeAccuracy, footprintContains, validateSnapshot } from "../src/shared/scoring";
import { fitReplayToBudget, packedSize, unpackReplay } from "../src/shared/replayCodec";
import {
  assignCollapseStyle,
  chargeSpreadPx,
  viralShareLine,
} from "../src/shared/collapseStyle";
import { inventProGhostCharges } from "../src/shared/proGhost";
import { BODY_BUDGET_MAX, FIXED_DT_MS, MAX_CHARGES, MAX_REPLAY_BYTES } from "../src/shared/constants";
import type { BodySnapshot, ReplayKeyframe } from "../src/shared/types";

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`  PASS  ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL  ${msg}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

// ---------------------------------------------------------------------------
// 1. Building generator: determinism + body budget across a spread of dates
// ---------------------------------------------------------------------------

section("buildBuilding: determinism + body budget");

const dates = Array.from({ length: 60 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 1) + i * 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
});

const seenShapes = new Set<string>();
let maxBodies = 0;
let minBodies = Infinity;

for (const date of dates) {
  const a = buildBuilding(date);
  const b = buildBuilding(date);
  assert(JSON.stringify(a) === JSON.stringify(b), `${date}: buildBuilding is deterministic`);
  assert(a.bodies.length <= BODY_BUDGET_MAX, `${date}: body count ${a.bodies.length} <= budget ${BODY_BUDGET_MAX}`);
  assert(a.bodies.length > 0, `${date}: body count > 0`);
  assert(a.totalMass > 0, `${date}: totalMass > 0`);
  assert(a.floors >= 6 && a.floors <= 14, `${date}: floors ${a.floors} in [6,14]`);
  assert(a.gridCols >= 3 && a.gridCols <= 5, `${date}: gridCols ${a.gridCols} in [3,5]`);
  assert(a.footprint.w > 0 && a.footprint.h > 0, `${date}: footprint has positive extent`);
  // every body id is unique and sequential
  const ids = a.bodies.map((body) => body.id);
  assert(new Set(ids).size === ids.length, `${date}: all body ids unique`);
  maxBodies = Math.max(maxBodies, a.bodies.length);
  minBodies = Math.min(minBodies, a.bodies.length);
  seenShapes.add(a.shapeVariant);
}

assert(seenShapes.size === 3, `all 3 shape variants (rect/L/T) appear across ${dates.length} seeded dates`);
console.log(`  info  body count range across sample: ${minBodies}..${maxBodies}`);
assert(maxBodies >= 150, `at least one seeded building reaches a high body count (>=150), got ${maxBodies}`);

const different = buildBuilding("2026-01-01").seed !== buildBuilding("2026-01-02").seed;
assert(different, "different dates produce different seeds");

// silhouette + hint should never throw and should return a non-degenerate polygon
for (const date of dates.slice(0, 10)) {
  const building = buildBuilding(date);
  const outline = buildingSilhouetteOutline(building);
  assert(outline.length >= 4, `${date}: silhouette outline has >=4 points`);
  const hint = shapeHint(building.shapeVariant, building.floors);
  assert(hint.includes(String(building.floors)), `${date}: shape hint mentions floor count`);
}

// ---------------------------------------------------------------------------
// 2. Scoring: perfect landing, total miss, and partial credit
// ---------------------------------------------------------------------------

section("scoring: computeAccuracy + validateSnapshot");

const testDate = "2026-07-07";
const building = buildBuilding(testDate);

const perfectSnapshot: BodySnapshot[] = building.bodies.map((b) => ({
  id: b.id,
  x: building.footprint.x,
  y: building.groundY - 2,
  angle: 0,
}));
assert(footprintContains(building, building.footprint.x, building.groundY - 2), "footprint center point is contained");
const perfectAccuracy = computeAccuracy(building, perfectSnapshot);
assert(perfectAccuracy === 100, `all-bodies-in-footprint snapshot scores 100%, got ${perfectAccuracy}`);

const missSnapshot: BodySnapshot[] = building.bodies.map((b) => ({
  id: b.id,
  x: building.footprint.x + building.worldW, // far outside the footprint AND the world
  y: building.groundY - 2,
  angle: 0,
}));
const missAccuracy = computeAccuracy(building, missSnapshot);
assert(missAccuracy === 0, `all-bodies-outside-footprint snapshot scores 0%, got ${missAccuracy}`);

// half the (mass-weighted) structure lands inside, half stays at rest-pose (likely outside)
const halfSnapshot: BodySnapshot[] = building.bodies.map((b, i) =>
  i % 2 === 0
    ? { id: b.id, x: building.footprint.x, y: building.groundY - 2, angle: 0 }
    : { id: b.id, x: b.x, y: b.y, angle: 0 }
);
const halfAccuracy = computeAccuracy(building, halfSnapshot);
assert(halfAccuracy > 0 && halfAccuracy < 100, `mixed snapshot scores strictly between 0 and 100, got ${halfAccuracy}`);

const validPerfect = validateSnapshot(building, perfectSnapshot, 200);
assert(validPerfect.ok, `validateSnapshot accepts a well-formed full-body snapshot (reason=${validPerfect.reason ?? "n/a"})`);

// Lenient: missing a few bodies still scores. Empty / tiny snaps still reject.
const wrongCount = validateSnapshot(building, perfectSnapshot.slice(0, 1), 200);
assert(!wrongCount.ok && wrongCount.reason === "BODY_COUNT_MISMATCH", "validateSnapshot rejects a near-empty body snapshot");

const teleport: BodySnapshot[] = building.bodies.map((b) => ({ id: b.id, x: b.x + 100000, y: b.y, angle: 0 }));
const teleportCheck = validateSnapshot(building, teleport, 1);
assert(!teleportCheck.ok && teleportCheck.reason === "DISPLACEMENT_TOO_LARGE", "validateSnapshot rejects an impossible teleport for 1 tick elapsed");

const nonFinite: BodySnapshot[] = building.bodies.map((b, i) => (i === 0 ? { id: b.id, x: NaN, y: b.y, angle: 0 } : { id: b.id, x: b.x, y: b.y, angle: 0 }));
const nonFiniteCheck = validateSnapshot(building, nonFinite, 10);
assert(!nonFiniteCheck.ok && nonFiniteCheck.reason === "NON_FINITE_POSITION", "validateSnapshot rejects NaN positions");

// ---------------------------------------------------------------------------
// 3. Replay codec: pack/unpack round trip fidelity + byte budget
// ---------------------------------------------------------------------------

section("replayCodec: pack/unpack round trip");

function synthesizeCollapseFrames(seedOffset: number): ReplayKeyframe[] {
  // frame0: dense baseline at rest pose (required by packReplay)
  const frames: ReplayKeyframe[] = [
    { t: 0, bodies: building.bodies.map((b) => ({ id: b.id, x: b.x, y: b.y, angle: 0 })) },
  ];
  // simulate ~3.5s of a violent, fully-active collapse (worst case for the byte budget:
  // every body moves every frame) followed by a settle, at the real 20Hz capture rate.
  const totalFrames = 70; // 3.5s at 50ms/frame
  let velocities = building.bodies.map((_, i) => ({ dx: Math.sin(i + seedOffset) * 3, dy: 2 + Math.cos(i) * 2 }));
  let positions = building.bodies.map((b) => ({ x: b.x, y: b.y, angle: 0 }));
  for (let f = 1; f <= totalFrames; f++) {
    const settlingFactor = f > 40 ? Math.max(0, 1 - (f - 40) / 20) : 1; // decays to 0 by frame 60
    positions = positions.map((p, i) => {
      const v = velocities[i]!;
      return {
        x: p.x + v.dx * settlingFactor,
        y: Math.min(building.groundY, p.y + v.dy * settlingFactor),
        angle: p.angle + 0.02 * settlingFactor,
      };
    });
    frames.push({ t: f * 50, bodies: building.bodies.map((b, i) => ({ id: b.id, ...positions[i]! })) });
  }
  return frames;
}

const heavyFrames = synthesizeCollapseFrames(1);
const packed = fitReplayToBudget(building, heavyFrames);
const size = packedSize(packed);
assert(size <= MAX_REPLAY_BYTES, `packed replay (${size}B) fits the ${MAX_REPLAY_BYTES}B budget even under a full-motion worst case`);
assert(packed.frameCount >= 2, `packed replay retains at least 2 frames after thinning, got ${packed.frameCount}`);

const unpacked = unpackReplay(building, packed);
assert(unpacked.length === packed.frameCount, "unpackReplay yields exactly frameCount dense frames");
assert(unpacked.every((f) => f.bodies.length === building.bodies.length), "every unpacked frame is dense (one sample per body)");

const firstUnpacked = unpacked[0]!;
const firstOriginal = heavyFrames[0]!;
const firstById = new Map(firstOriginal.bodies.map((s) => [s.id, s]));
for (const s of firstUnpacked.bodies) {
  const orig = firstById.get(s.id)!;
  assert(Math.abs(s.x - orig.x) < 0.3 && Math.abs(s.y - orig.y) < 0.3, `frame0 body ${s.id} matches original within quantization tolerance`);
}

const lastUnpacked = unpacked[unpacked.length - 1]!;
assert(lastUnpacked.t <= heavyFrames[heavyFrames.length - 1]!.t, "final unpacked frame timestamp does not exceed the original capture window");

// a light, mostly-static replay (only a couple of bodies ever move) should pack far smaller
const lightFrames: ReplayKeyframe[] = [
  { t: 0, bodies: building.bodies.map((b) => ({ id: b.id, x: b.x, y: b.y, angle: 0 })) },
  { t: 50, bodies: [{ id: building.bodies[0]!.id, x: building.bodies[0]!.x + 5, y: building.bodies[0]!.y, angle: 0.1 }] },
  { t: 100, bodies: [{ id: building.bodies[0]!.id, x: building.bodies[0]!.x + 8, y: building.bodies[0]!.y + 1, angle: 0.15 }] },
];
const lightPacked = fitReplayToBudget(building, lightFrames);
assert(packedSize(lightPacked) < size, "a mostly-static replay packs smaller than the full-motion worst case");

// ---------------------------------------------------------------------------
// 4. Fixed timestep sanity (spec §6): FIXED_DT_MS matches 1/60s
// ---------------------------------------------------------------------------

section("physics constants sanity");
assert(Math.abs(FIXED_DT_MS - 1000 / 60) < 1e-9, "FIXED_DT_MS equals 1000/60");

// ---------------------------------------------------------------------------
// 5. Viral helpers: collapse styles + pro ghost (client-only flavor, pure)
// ---------------------------------------------------------------------------

section("collapseStyle + proGhost");

const spaghetti = assignCollapseStyle({
  accuracy: 12,
  settleMs: 5000,
  charges: [
    { x: 100, y: 200 },
    { x: 120, y: 220 },
  ],
});
assert(spaghetti.id === "SPAGHETTI_STRUCTURE", `low accuracy -> SPAGHETTI STRUCTURE, got ${spaghetti.title}`);

const annihilation = assignCollapseStyle({
  accuracy: 94,
  settleMs: 4000,
  charges: [
    { x: 100, y: 200 },
    { x: 250, y: 300 },
  ],
});
assert(annihilation.id === "TOTAL_ANNIHILATION", `94% accuracy -> TOTAL ANNIHILATION, got ${annihilation.title}`);

const surgical = assignCollapseStyle({
  accuracy: 84,
  settleMs: 4200,
  charges: [
    { x: 200, y: 300 },
    { x: 220, y: 310 },
    { x: 210, y: 290 },
  ],
});
assert(surgical.id === "SURGICAL_STRIKE", `tight high accuracy -> SURGICAL STRIKE, got ${surgical.title}`);

const rampage = assignCollapseStyle({
  accuracy: 55,
  settleMs: 1800,
  charges: [
    { x: 80, y: 200 },
    { x: 300, y: 400 },
  ],
});
assert(rampage.id === "RAMPAGE", `fast settle -> RAMPAGE, got ${rampage.title}`);

const controlled = assignCollapseStyle({
  accuracy: 62,
  settleMs: 4000,
  charges: [
    { x: 150, y: 250 },
    { x: 200, y: 260 },
  ],
});
assert(controlled.id === "CONTROLLED_DEMOLITION", `mid accuracy moderate settle -> CONTROLLED DEMOLITION, got ${controlled.title}`);

const spread = chargeSpreadPx([
  { x: 0, y: 0 },
  { x: 30, y: 40 },
]);
assert(Math.abs(spread - 50) < 1e-9, `chargeSpreadPx of 3-4-5 triangle = 50, got ${spread}`);
assert(chargeSpreadPx([{ x: 1, y: 1 }]) === 0, "single charge has zero spread");

const share = viralShareLine({ style: surgical, accuracy: 87, rank: 12, date: "2026-07-15" });
assert(share.includes("SURGICAL STRIKE"), "viral share includes style title");
assert(share.includes("87%"), "viral share includes accuracy");
assert(share.includes("#12"), "viral share includes rank");
assert(share.includes("Can you drop it cleaner?"), "viral share ends with challenge CTA");

const ghostsA = inventProGhostCharges(building);
const ghostsB = inventProGhostCharges(building);
assert(ghostsA.length >= 1 && ghostsA.length <= MAX_CHARGES, `pro ghost count in 1..${MAX_CHARGES}, got ${ghostsA.length}`);
assert(JSON.stringify(ghostsA) === JSON.stringify(ghostsB), "pro ghost placements are deterministic for same building");
const otherBuilding = buildBuilding("2026-01-15");
const ghostsOther = inventProGhostCharges(otherBuilding);
// different seed days almost always differ; allow rare collision but check bounds
assert(
  ghostsOther.every((c) => c.x >= 12 && c.x <= otherBuilding.worldW - 12 && c.y >= 12),
  "pro ghost charges stay inside world bounds"
);

// ---------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
