/**
 * WRECKAGE — Collapse scene (spec §3, §5, §6, §7, §13, §14): live Matter
 * world, charge impulse formula, perf-tuned solver settings, slow-mo /
 * particles / shake, settle detection, delta-encoded replay capture, then
 * POSTs the trust-boundary snapshot to the server for authoritative scoring.
 */
import * as Phaser from "phaser";
import type { Building, Charge, ReplayKeyframe } from "../../shared/types";
import {
  CHARGE_BASE_FORCE,
  CHARGE_IMPULSE_CAP_PER_MASS,
  CHARGE_RADIUS,
  CHARGE_SHOCKWAVE_TICKS,
  FIXED_DT_MS,
  POSITION_ITERATIONS,
  REPLAY_CAPTURE_TICK_STRIDE,
  REPLAY_CAPTURE_WINDOW_MS,
  SETTLE_HARD_TIMEOUT_MS,
  SETTLE_TICKS_REQUIRED,
  SETTLE_VELOCITY_EPS,
  VELOCITY_ITERATIONS,
} from "../../shared/constants";
import { fitReplayToBudget, unpackReplay } from "../../shared/replayCodec";
import type { DetonateRequestBody } from "../../shared/contract";
import { api } from "../lib/net";
import { store } from "../lib/store";
import { toast } from "../lib/ui";
import { ensureChipTexture } from "../lib/textures";
import { renderBackdrop } from "../lib/buildingView";
import type { ResultData } from "./Result";

export interface CollapseData {
  building: Building;
  charges: Charge[];
}

interface TrackedBody {
  id: number;
  img: Phaser.Physics.Matter.Image;
  staged: boolean; // true while still artificially isStatic pending activation
}

const MOVE_EPS = 0.08; // px, movement gate for sparse replay recording (matches shared/replayCodec doc)

// Resolved via the Factory's own return type so no bare ambient `MatterJS`
// identifier appears in source (keeps eslint's no-undef happy; the ambient
// global namespace itself is only usable from .d.ts-visible type positions).
type MatterBodyType = ReturnType<Phaser.Physics.Matter.Factory["rectangle"]>;

/**
 * AUDITED: `GameObject.body` is typed by Phaser as a wide Arcade|Matter
 * union because GameObjects are physics-engine-agnostic; every body used in
 * this scene was created via `this.matter.add.image(...)`, so at runtime it
 * is always a real Matter body. This is the single narrowing point.
 */
function matterBody(img: Phaser.Physics.Matter.Image): MatterBodyType {
  const body = img.body;
  if (!body || !("isStatic" in body)) throw new Error("matterBody: expected a Matter body on this Image");
  return body as MatterBodyType;
}

export class Collapse extends Phaser.Scene {
  private building!: Building;
  private charges: Charge[] = [];
  private tracked: TrackedBody[] = [];
  private byMatterId = new Map<number, TrackedBody>();

  private blastTick = 0;
  private detonating = false;
  private settledFrames = 0;
  private elapsedMs = 0;
  private frameCounter = 0;
  private lastRecordedPose = new Map<number, { x: number; y: number; angle: number }>();
  private keyframes: ReplayKeyframe[] = [];
  private finalized = false;
  private letterboxTop!: Phaser.GameObjects.Image;
  private letterboxBottom!: Phaser.GameObjects.Image;
  /** Wall-clock ms of last impact spark (throttle max 8/sec). */
  private lastImpactSparkMs = 0;
  private impactSparksThisSecond = 0;
  private impactSparkWindowStart = 0;

  constructor() {
    super("Collapse");
  }

  create(data: CollapseData): void {
    this.building = data.building;
    this.charges = data.charges;
    this.tracked = [];
    this.byMatterId.clear();
    this.blastTick = 0;
    this.detonating = false;
    this.settledFrames = 0;
    this.elapsedMs = 0;
    this.frameCounter = 0;
    this.lastRecordedPose.clear();
    this.keyframes = [];
    this.finalized = false;
    this.lastImpactSparkMs = 0;
    this.impactSparksThisSecond = 0;
    this.impactSparkWindowStart = 0;

    const b = this.building;
    renderBackdrop(this, b);

    this.matter.world.engine.positionIterations = POSITION_ITERATIONS;
    this.matter.world.engine.velocityIterations = VELOCITY_ITERATIONS;

    // ground + side colliders (invisible; ground art already drawn by renderBackdrop)
    this.matter.add.rectangle(b.worldW / 2, b.groundY + 30, b.worldW + 200, 40, { isStatic: true });
    this.matter.add.rectangle(-20, b.worldH / 2, 20, b.worldH + 400, { isStatic: true });
    this.matter.add.rectangle(b.worldW + 20, b.worldH / 2, 20, b.worldH + 400, { isStatic: true });

    for (const spec of b.bodies) {
      const key = ensureChipTexture(this, spec.kind, spec.w, spec.h, spec.reinforced);
      const nearCharge = this.charges.some((c) => Math.hypot(c.x - spec.x, c.y - spec.y) < CHARGE_RADIUS * 1.4);
      const img = this.matter.add.image(spec.x, spec.y, key, undefined, {
        density: spec.mass / (spec.w * spec.h),
        friction: 0.7,
        frictionStatic: 1.2,
        restitution: 0.02,
        frictionAir: 0.015,
        isStatic: !nearCharge,
        sleepThreshold: 60,
      });
      img.setDepth(spec.kind === "floor" ? 2 : 1);
      const tracked: TrackedBody = { id: spec.id, img, staged: !nearCharge };
      this.tracked.push(tracked);
      this.byMatterId.set(matterBody(img).id, tracked);
      this.lastRecordedPose.set(spec.id, { x: spec.x, y: spec.y, angle: 0 });
    }

    // staged activation (spec §6): a contacted still-static body wakes up for real
    // + mid-collapse impact sparks when two non-static bodies slam hard
    this.matter.world.on("collisionstart", (event: Phaser.Physics.Matter.Events.CollisionStartEvent) => {
      for (const pair of event.pairs) {
        const a = this.byMatterId.get(pair.bodyA.id);
        const bTracked = this.byMatterId.get(pair.bodyB.id);
        if (a?.staged && bTracked && !bTracked.staged) this.wake(a);
        if (bTracked?.staged && a && !a.staged) this.wake(bTracked);
        this.maybeImpactSpark(pair.bodyA, pair.bodyB, a, bTracked);
      }
    });

    // charge reticles (visual only, matches ChargePlacement's markers)
    for (const c of this.charges) {
      this.add.image(c.x, c.y, "tex-reticle").setDepth(15).setAlpha(0.85).setScale(0.7);
    }

    this.letterboxTop = this.add.image(b.worldW / 2, 0, "tex-letterbox").setOrigin(0.5, 0).setScrollFactor(0).setDepth(50).setAlpha(0);
    this.letterboxBottom = this.add
      .image(b.worldW / 2, b.worldH, "tex-letterbox")
      .setOrigin(0.5, 1)
      .setScrollFactor(0)
      .setDepth(50)
      .setAlpha(0);

    // frame0 dense baseline for the replay codec
    this.keyframes.push({ t: 0, bodies: b.bodies.map((s) => ({ id: s.id, x: s.x, y: s.y, angle: 0 })) });

    this.time.delayedCall(250, () => this.startDetonation());
  }

  private wake(tb: TrackedBody): void {
    tb.staged = false;
    tb.img.setStatic(false);
  }

  /**
   * Spark burst on high-speed collisions between two dynamic (non-static) bodies.
   * Throttled to max 8 sparks per second so dense piles stay readable.
   */
  private maybeImpactSpark(
    bodyA: MatterBodyType,
    bodyB: MatterBodyType,
    a: TrackedBody | undefined,
    b: TrackedBody | undefined
  ): void {
    if (!this.detonating || this.finalized) return;
    // only when both are tracked building pieces (not ground/walls) and both dynamic
    if (!a || !b) return;
    if (bodyA.isStatic || bodyB.isStatic) return;
    if (a.staged || b.staged) return;

    const rvx = (bodyA.velocity?.x ?? 0) - (bodyB.velocity?.x ?? 0);
    const rvy = (bodyA.velocity?.y ?? 0) - (bodyB.velocity?.y ?? 0);
    const relSpeed = Math.hypot(rvx, rvy);
    // Matter velocities are px/step; ~2.5+ feels like a hard hit under our solver
    if (relSpeed < 2.5) return;

    const now = this.time.now;
    if (now - this.impactSparkWindowStart > 1000) {
      this.impactSparkWindowStart = now;
      this.impactSparksThisSecond = 0;
    }
    if (this.impactSparksThisSecond >= 8) return;
    // also space individual bursts so they don't stack same-frame
    if (now - this.lastImpactSparkMs < 40) return;
    this.lastImpactSparkMs = now;
    this.impactSparksThisSecond += 1;

    const cx = ((bodyA.position?.x ?? 0) + (bodyB.position?.x ?? 0)) / 2;
    const cy = ((bodyA.position?.y ?? 0) + (bodyB.position?.y ?? 0)) / 2;
    const qty = Math.min(10, 4 + Math.floor(relSpeed));
    const emitter = this.add.particles(cx, cy, "tex-spark", {
      speed: { min: 30, max: 90 + relSpeed * 8 },
      lifespan: 280,
      quantity: qty,
      scale: { start: 0.9, end: 0 },
      alpha: { start: 1, end: 0 },
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    emitter.setDepth(36);
    emitter.explode(qty);
    this.time.delayedCall(400, () => emitter.destroy());
  }

  private startDetonation(): void {
    this.detonating = true;

    this.tweens.add({ targets: this.time, timeScale: 0.15, duration: 200, ease: "Sine.easeIn" });
    this.tweens.addCounter({
      from: 1,
      to: 0.15,
      duration: 200,
      onUpdate: (tw) => {
        this.matter.world.engine.timing.timeScale = tw.getValue() ?? 1;
      },
    });
    this.tweens.add({ targets: [this.letterboxTop, this.letterboxBottom], alpha: 0.9, duration: 250 });

    let totalImpulse = 0;
    for (const c of this.charges) {
      for (const t of this.tracked) totalImpulse += this.chargeMagnitudeOn(c, t);
      this.spawnBlastFx(c);
    }
    const intensity = Phaser.Math.Clamp(totalImpulse / 4000, 0.01, 0.045);
    this.cameras.main.shake(300, intensity);
  }

  private spawnBlastFx(c: Charge): void {
    const flash = this.add.image(c.x, c.y, "tex-flash").setDepth(40).setBlendMode(Phaser.BlendModes.ADD).setScale(0.2);
    this.tweens.add({ targets: flash, scale: 1.4, alpha: 0, duration: 150, onComplete: () => flash.destroy() });

    const emitter = this.add.particles(c.x, c.y, "tex-dust", {
      speed: { min: 40, max: 140 },
      angle: { min: 200, max: 340 },
      gravityY: 260,
      lifespan: 1200,
      scale: { start: 1, end: 0.3 },
      alpha: { start: 1, end: 0 },
      quantity: 16,
      emitting: false,
    });
    emitter.setDepth(35);
    emitter.explode(16);
    this.time.delayedCall(1400, () => emitter.destroy());
  }

  private chargeMagnitudeOn(c: Charge, t: TrackedBody): number {
    const dist = Phaser.Math.Distance.Between(c.x, c.y, t.img.x, t.img.y);
    const falloff = Math.max(0, 1 - dist / CHARGE_RADIUS) ** 2;
    return CHARGE_BASE_FORCE * falloff * 1000;
  }

  private applyChargeTick(decay: number): void {
    for (const t of this.tracked) {
      const body = matterBody(t.img);
      if (body.isStatic) continue;
      let fx = 0;
      let fy = 0;
      for (const c of this.charges) {
        const dx = t.img.x - c.x;
        const dy = t.img.y - c.y;
        const dist = Math.hypot(dx, dy) || 1;
        const falloff = Math.max(0, 1 - dist / CHARGE_RADIUS) ** 2;
        const impulse = CHARGE_BASE_FORCE * falloff * decay;
        fx += (dx / dist) * impulse;
        fy += (dy / dist) * impulse;
      }
      if (fx === 0 && fy === 0) continue;
      const mag = Math.hypot(fx, fy);
      const cap = CHARGE_IMPULSE_CAP_PER_MASS * body.mass;
      if (mag > cap && mag > 0) {
        fx = (fx / mag) * cap;
        fy = (fy / mag) * cap;
      }
      this.matter.body.applyForce(body, body.position, { x: fx, y: fy });
      if (t.staged) this.wake(t);
    }
  }

  override update(_time: number, delta: number): void {
    if (!this.detonating || this.finalized) return;

    if (this.blastTick <= CHARGE_SHOCKWAVE_TICKS) {
      this.applyChargeTick(1 - this.blastTick / CHARGE_SHOCKWAVE_TICKS);
      this.blastTick++;
    }

    // real (wall-clock) elapsed ms, independent of the slow-mo timeScale tween —
    // the 8s hard timeout and 4s capture window (spec §7/§14) are perceived-time budgets.
    this.elapsedMs += delta;
    this.frameCounter++;
    if (this.elapsedMs <= REPLAY_CAPTURE_WINDOW_MS && this.frameCounter % REPLAY_CAPTURE_TICK_STRIDE === 0) {
      this.captureKeyframe();
    }

    let maxSpeed = 0;
    for (const t of this.tracked) {
      const body = matterBody(t.img);
      if (body.isStatic) continue;
      if (body.speed > maxSpeed) maxSpeed = body.speed;
    }
    if (maxSpeed < SETTLE_VELOCITY_EPS) this.settledFrames++;
    else this.settledFrames = 0;

    const settled = this.settledFrames >= SETTLE_TICKS_REQUIRED;
    const timedOut = this.elapsedMs >= SETTLE_HARD_TIMEOUT_MS;
    if (settled || timedOut) void this.finalizeCollapse();
  }

  private captureKeyframe(): void {
    const moved: ReplayKeyframe["bodies"] = [];
    for (const t of this.tracked) {
      const prev = this.lastRecordedPose.get(t.id);
      const cur = { x: t.img.x, y: t.img.y, angle: t.img.rotation };
      if (!prev || Math.hypot(cur.x - prev.x, cur.y - prev.y) >= MOVE_EPS || Math.abs(cur.angle - prev.angle) >= 0.01) {
        moved.push({ id: t.id, ...cur });
        this.lastRecordedPose.set(t.id, cur);
      }
    }
    if (moved.length > 0) this.keyframes.push({ t: this.elapsedMs, bodies: moved });
  }

  private async finalizeCollapse(): Promise<void> {
    this.finalized = true;
    this.tweens.add({ targets: this.time, timeScale: 1, duration: 500, ease: "Sine.easeOut" });
    this.tweens.addCounter({
      from: this.matter.world.engine.timing.timeScale,
      to: 1,
      duration: 500,
      onUpdate: (tw) => {
        this.matter.world.engine.timing.timeScale = tw.getValue() ?? 1;
      },
    });
    this.tweens.add({ targets: [this.letterboxTop, this.letterboxBottom], alpha: 0, duration: 400 });

    const finalSnapshot = this.tracked.map((t) => ({ id: t.id, x: t.img.x, y: t.img.y, angle: t.img.rotation }));
    const ticksElapsed = Math.round(this.elapsedMs / FIXED_DT_MS);
    const packed = fitReplayToBudget(this.building, this.keyframes);
    store.lastKeyframes = unpackReplay(this.building, packed);

    const init = store.init;
    if (!init) {
      toast("Session data lost. Returning to leaderboard.");
      this.scene.start("Leaderboard", {});
      return;
    }

    const body: DetonateRequestBody = {
      date: init.date,
      charges: this.charges,
      finalSnapshot,
      ticksElapsed,
      replay: packed,
    };

    try {
      const res = await api.detonate(body);
      store.lastResult = res;
    } catch (err) {
      console.error("[Collapse] detonate failed:", err);
      toast("Could not submit your result. Showing local estimate.");
      store.lastResult = undefined;
    }

    const data: ResultData = { fromHistory: false };
    this.scene.start("Result", data);
  }
}
