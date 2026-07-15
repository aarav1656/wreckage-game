/**
 * WRECKAGE — Collapse scene (spec §3, §5, §6, §7, §13, §14): live Matter
 * world, multi-layer blast spectacle, combo callouts, dual slow-mo, settle
 * detection, delta-encoded replay capture, then POSTs the trust-boundary
 * snapshot to the server for authoritative scoring.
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
import { addArtChrome, renderBackdrop } from "../lib/buildingView";
import {
  sfxBlastBoom,
  sfxComboPop,
  sfxImpactClick,
  sfxSlowMoWhoosh,
  sfxStartDebrisRumble,
  sfxStopDebrisRumble,
  unlockSfx,
} from "../lib/sfx";
import type { ResultData } from "./Result";

export type CollapseData = {
  building: Building;
  charges: Charge[];
};

type TrackedBody = {
  id: number;
  img: Phaser.Physics.Matter.Image;
  staged: boolean;
  kind: "floor" | "column";
  mass: number;
  w: number;
  h: number;
  floorIndex: number;
  hasFallen: boolean;
};

const MOVE_EPS = 0.08;

type MatterBodyType = ReturnType<Phaser.Physics.Matter.Factory["rectangle"]>;

/**
 * AUDITED: `GameObject.body` is typed by Phaser as a wide Arcade|Matter
 * union; every body here was created via `this.matter.add.image(...)`.
 */
function matterBody(img: Phaser.Physics.Matter.Image): MatterBodyType {
  const body = img.body;
  if (!body || !("isStatic" in body)) throw new Error("matterBody: expected a Matter body on this Image");
  return body as MatterBodyType;
}

const COMBO_LABELS = ["CHAIN REACTION", "TOTAL WRECK", "STRUCTURAL FAIL", "FLOOR DROP", "DEMOLITION"];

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
  private lastImpactSparkMs = 0;
  private impactSparksThisSecond = 0;
  private impactSparkWindowStart = 0;

  private recentImpacts = 0;
  private lastComboMs = 0;
  private comboIndex = 0;
  private floorFallTriggered = false;
  private largestFloorId = -1;
  private chaosLevel = 0;
  private vignette!: Phaser.GameObjects.Rectangle;
  private speedLines: Phaser.GameObjects.Image[] = [];
  private dustLoops: Phaser.GameObjects.Particles.ParticleEmitter[] = [];
  private rumbling = false;
  private peakSpeed = 0;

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
    this.recentImpacts = 0;
    this.lastComboMs = 0;
    this.comboIndex = 0;
    this.floorFallTriggered = false;
    this.chaosLevel = 0;
    this.speedLines = [];
    this.dustLoops = [];
    this.rumbling = false;
    this.peakSpeed = 0;

    unlockSfx();

    const b = this.building;
    renderBackdrop(this, b);
    addArtChrome(this);

    this.matter.world.engine.positionIterations = POSITION_ITERATIONS;
    this.matter.world.engine.velocityIterations = VELOCITY_ITERATIONS;

    this.matter.add.rectangle(b.worldW / 2, b.groundY + 30, b.worldW + 200, 40, { isStatic: true });
    this.matter.add.rectangle(-20, b.worldH / 2, 20, b.worldH + 400, { isStatic: true });
    this.matter.add.rectangle(b.worldW + 20, b.worldH / 2, 20, b.worldH + 400, { isStatic: true });

    let maxFloorMass = 0;
    for (const spec of b.bodies) {
      if (spec.kind === "floor" && spec.mass > maxFloorMass) {
        maxFloorMass = spec.mass;
        this.largestFloorId = spec.id;
      }
    }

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
      const tracked: TrackedBody = {
        id: spec.id,
        img,
        staged: !nearCharge,
        kind: spec.kind,
        mass: spec.mass,
        w: spec.w,
        h: spec.h,
        floorIndex: spec.floorIndex,
        hasFallen: false,
      };
      this.tracked.push(tracked);
      this.byMatterId.set(matterBody(img).id, tracked);
      this.lastRecordedPose.set(spec.id, { x: spec.x, y: spec.y, angle: 0 });
    }

    this.matter.world.on("collisionstart", (event: Phaser.Physics.Matter.Events.CollisionStartEvent) => {
      for (const pair of event.pairs) {
        const a = this.byMatterId.get(pair.bodyA.id);
        const bTracked = this.byMatterId.get(pair.bodyB.id);
        if (a?.staged && bTracked && !bTracked.staged) this.wake(a);
        if (bTracked?.staged && a && !a.staged) this.wake(bTracked);
        this.maybeImpactSpark(pair.bodyA, pair.bodyB, a, bTracked);
      }
    });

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

    // full-screen chaos vignette (alpha driven by peak speed)
    this.vignette = this.add
      .rectangle(b.worldW / 2, b.worldH / 2, b.worldW * 1.2, b.worldH * 1.2, 0x061420, 0)
      .setDepth(45)
      .setScrollFactor(0);
    // soft edge rings via ADD heat particles during chaos only

    this.keyframes.push({ t: 0, bodies: b.bodies.map((s) => ({ id: s.id, x: s.x, y: s.y, angle: 0 })) });

    this.time.delayedCall(180, () => this.startDetonation());
  }

  private wake(tb: TrackedBody): void {
    tb.staged = false;
    tb.img.setStatic(false);
  }

  private maybeImpactSpark(
    bodyA: MatterBodyType,
    bodyB: MatterBodyType,
    a: TrackedBody | undefined,
    b: TrackedBody | undefined
  ): void {
    if (!this.detonating || this.finalized) return;
    if (!a || !b) return;
    if (bodyA.isStatic || bodyB.isStatic) return;
    if (a.staged || b.staged) return;

    const rvx = (bodyA.velocity?.x ?? 0) - (bodyB.velocity?.x ?? 0);
    const rvy = (bodyA.velocity?.y ?? 0) - (bodyB.velocity?.y ?? 0);
    const relSpeed = Math.hypot(rvx, rvy);
    if (relSpeed < 2.0) return;

    const now = this.time.now;
    if (now - this.impactSparkWindowStart > 1000) {
      this.impactSparkWindowStart = now;
      this.impactSparksThisSecond = 0;
    }
    if (this.impactSparksThisSecond >= 12) return;
    if (now - this.lastImpactSparkMs < 30) return;
    this.lastImpactSparkMs = now;
    this.impactSparksThisSecond += 1;
    this.recentImpacts += 1;

    const cx = ((bodyA.position?.x ?? 0) + (bodyB.position?.x ?? 0)) / 2;
    const cy = ((bodyA.position?.y ?? 0) + (bodyB.position?.y ?? 0)) / 2;
    const qty = Math.min(14, 5 + Math.floor(relSpeed * 1.2));

    // cyan sparks
    const sparks = this.add.particles(cx, cy, "tex-spark", {
      speed: { min: 40, max: 110 + relSpeed * 10 },
      lifespan: 320,
      quantity: qty,
      scale: { start: 1.1, end: 0 },
      alpha: { start: 1, end: 0 },
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    sparks.setDepth(36);
    sparks.explode(qty);

    // orange heat sparks for hard hits
    if (relSpeed > 3.5) {
      const heat = this.add.particles(cx, cy, "tex-heat", {
        speed: { min: 20, max: 70 + relSpeed * 6 },
        lifespan: 260,
        quantity: Math.min(8, 3 + Math.floor(relSpeed)),
        scale: { start: 0.9, end: 0 },
        alpha: { start: 0.95, end: 0 },
        blendMode: Phaser.BlendModes.ADD,
        emitting: false,
      });
      heat.setDepth(37);
      heat.explode(Math.min(8, 3 + Math.floor(relSpeed)));
      this.time.delayedCall(400, () => heat.destroy());
    }

    // paper confetti chips on heavier impacts
    if (relSpeed > 4.0) {
      const confetti = this.add.particles(cx, cy, "tex-confetti", {
        speed: { min: 30, max: 90 },
        angle: { min: 0, max: 360 },
        gravityY: 220,
        lifespan: 900,
        quantity: 6,
        scale: { start: 1, end: 0.4 },
        alpha: { start: 1, end: 0 },
        rotate: { min: 0, max: 360 },
        emitting: false,
      });
      confetti.setDepth(34);
      confetti.explode(6);
      this.time.delayedCall(1000, () => confetti.destroy());
    }

    this.time.delayedCall(400, () => sparks.destroy());
    sfxImpactClick(Phaser.Math.Clamp(relSpeed / 10, 0.2, 1));

    // combo text when several bodies crush in a short window
    if (this.recentImpacts >= 4 && now - this.lastComboMs > 900) {
      this.spawnComboText(cx, cy);
      this.lastComboMs = now;
      this.recentImpacts = 0;
    }
  }

  private spawnComboText(x: number, y: number): void {
    const label = COMBO_LABELS[this.comboIndex % COMBO_LABELS.length] ?? "TOTAL WRECK";
    this.comboIndex += 1;
    sfxComboPop();
    const t = this.add
      .text(x, y - 20, label, {
        fontSize: "18px",
        color: "#ffb347",
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: "#061420",
        strokeThickness: 4,
      })
      .setOrigin(0.5)
      .setDepth(55)
      .setScale(0.4)
      .setAlpha(0);
    this.tweens.add({
      targets: t,
      y: y - 70,
      alpha: 1,
      scale: 1.15,
      duration: 280,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({
          targets: t,
          alpha: 0,
          y: y - 100,
          duration: 500,
          delay: 200,
          onComplete: () => t.destroy(),
        });
      },
    });
  }

  private startDetonation(): void {
    this.detonating = true;
    sfxBlastBoom();
    sfxStartDebrisRumble();
    this.rumbling = true;

    // first slow-mo pulse (blast beat)
    this.applySlowMo(0.15, 200, 0.9);

    let totalImpulse = 0;
    for (const c of this.charges) {
      for (const t of this.tracked) totalImpulse += this.chargeMagnitudeOn(c, t);
      this.spawnBlastFx(c);
    }
    const intensity = Phaser.Math.Clamp(totalImpulse / 4000, 0.01, 0.05);
    this.cameras.main.shake(360, intensity);
    this.cameras.main.flash(80, 255, 230, 180, false);

    // ambient dust plumes while collapsing
    for (const c of this.charges) {
      const dust = this.add.particles(c.x, c.y, "tex-dust", {
        speed: { min: 10, max: 40 },
        angle: { min: 240, max: 300 },
        gravityY: 40,
        lifespan: 1600,
        scale: { start: 1.2, end: 0.2 },
        alpha: { start: 0.5, end: 0 },
        frequency: 80,
        quantity: 1,
        x: { min: -50, max: 50 },
        y: { min: -30, max: 30 },
      });
      dust.setDepth(30);
      this.dustLoops.push(dust);
    }
  }

  private applySlowMo(targetScale: number, inMs: number, letterboxAlpha: number): void {
    this.tweens.add({ targets: this.time, timeScale: targetScale, duration: inMs, ease: "Sine.easeIn" });
    this.tweens.addCounter({
      from: this.matter.world.engine.timing.timeScale,
      to: targetScale,
      duration: inMs,
      onUpdate: (tw) => {
        this.matter.world.engine.timing.timeScale = tw.getValue() ?? 1;
      },
    });
    this.tweens.add({ targets: [this.letterboxTop, this.letterboxBottom], alpha: letterboxAlpha, duration: inMs + 50 });
  }

  private restoreTimeScale(duration = 500): void {
    this.tweens.add({ targets: this.time, timeScale: 1, duration, ease: "Sine.easeOut" });
    this.tweens.addCounter({
      from: this.matter.world.engine.timing.timeScale,
      to: 1,
      duration,
      onUpdate: (tw) => {
        this.matter.world.engine.timing.timeScale = tw.getValue() ?? 1;
      },
    });
    this.tweens.add({ targets: [this.letterboxTop, this.letterboxBottom], alpha: 0, duration: duration - 100 });
  }

  private spawnBlastFx(c: Charge): void {
    const flash = this.add.image(c.x, c.y, "tex-flash").setDepth(40).setBlendMode(Phaser.BlendModes.ADD).setScale(0.2);
    this.tweens.add({ targets: flash, scale: 1.6, alpha: 0, duration: 180, onComplete: () => flash.destroy() });

    // layer 1: dust
    const dust = this.add.particles(c.x, c.y, "tex-dust", {
      speed: { min: 50, max: 180 },
      angle: { min: 190, max: 350 },
      gravityY: 280,
      lifespan: 1400,
      scale: { start: 1.3, end: 0.25 },
      alpha: { start: 1, end: 0 },
      quantity: 22,
      emitting: false,
    });
    dust.setDepth(35);
    dust.explode(22);

    // layer 2: sparks
    const sparks = this.add.particles(c.x, c.y, "tex-spark", {
      speed: { min: 80, max: 260 },
      angle: { min: 0, max: 360 },
      lifespan: 500,
      scale: { start: 1.2, end: 0 },
      alpha: { start: 1, end: 0 },
      blendMode: Phaser.BlendModes.ADD,
      quantity: 28,
      emitting: false,
    });
    sparks.setDepth(38);
    sparks.explode(28);

    // layer 3: paper confetti chips
    const confetti = this.add.particles(c.x, c.y, "tex-confetti", {
      speed: { min: 60, max: 200 },
      angle: { min: 200, max: 340 },
      gravityY: 320,
      lifespan: 1600,
      scale: { start: 1.2, end: 0.3 },
      alpha: { start: 1, end: 0 },
      rotate: { min: -180, max: 180 },
      quantity: 18,
      emitting: false,
    });
    confetti.setDepth(36);
    confetti.explode(18);

    // expanding shock ring
    const ring = this.add
      .image(c.x, c.y, "tex-radius-ring")
      .setDepth(39)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setScale(0.15)
      .setAlpha(0.9)
      .setTint(0xffb347);
    this.tweens.add({
      targets: ring,
      scale: (CHARGE_RADIUS * 2.2) / 120,
      alpha: 0,
      duration: 420,
      ease: "Cubic.easeOut",
      onComplete: () => ring.destroy(),
    });

    this.time.delayedCall(1600, () => {
      dust.destroy();
      sparks.destroy();
      confetti.destroy();
    });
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

  private updateChaosVisuals(maxSpeed: number): void {
    this.peakSpeed = Math.max(this.peakSpeed * 0.985, maxSpeed);
    this.chaosLevel = Phaser.Math.Clamp(this.peakSpeed / 8, 0, 1);

    // vignette darkens during max chaos
    this.vignette.setFillStyle(0x061420, this.chaosLevel * 0.35);

    // spawn speed lines when chaos is high
    if (this.chaosLevel > 0.45 && this.speedLines.length < 10 && Math.random() < 0.35) {
      const b = this.building;
      const y = Phaser.Math.Between(40, b.worldH - 80);
      const line = this.add
        .image(b.worldW / 2 + Phaser.Math.Between(-40, 40), y, "tex-speedline")
        .setDepth(44)
        .setAlpha(0.15 + this.chaosLevel * 0.35)
        .setScale(Phaser.Math.FloatBetween(1.5, 3.2), Phaser.Math.FloatBetween(0.6, 1.4))
        .setBlendMode(Phaser.BlendModes.ADD)
        .setTint(0x9fe8fb);
      this.speedLines.push(line);
      this.tweens.add({
        targets: line,
        x: line.x + Phaser.Math.Between(-80, 80),
        alpha: 0,
        duration: 180 + Math.random() * 200,
        onComplete: () => {
          line.destroy();
          this.speedLines = this.speedLines.filter((s) => s !== line);
        },
      });
    }
  }

  private checkLargestFloorFall(): void {
    if (this.floorFallTriggered || this.largestFloorId < 0) return;
    const floor = this.tracked.find((t) => t.id === this.largestFloorId);
    if (!floor || floor.staged) return;
    const body = matterBody(floor.img);
    if (body.isStatic) return;
    // trigger when the big floor has dropped significantly and is moving
    const drop = floor.img.y - (this.building.bodies.find((s) => s.id === floor.id)?.y ?? floor.img.y);
    if (drop > 40 && body.speed > 1.2) {
      this.floorFallTriggered = true;
      sfxSlowMoWhoosh();
      this.spawnComboText(floor.img.x, floor.img.y);
      // second slow-mo pulse
      this.applySlowMo(0.2, 160, 0.85);
      this.cameras.main.shake(220, 0.018);
      this.time.delayedCall(650, () => this.restoreTimeScale(400));
    }
  }

  override update(_time: number, delta: number): void {
    if (!this.detonating || this.finalized) return;

    if (this.blastTick <= CHARGE_SHOCKWAVE_TICKS) {
      this.applyChargeTick(1 - this.blastTick / CHARGE_SHOCKWAVE_TICKS);
      this.blastTick++;
      // restore from first slow-mo after shockwave
      if (this.blastTick === CHARGE_SHOCKWAVE_TICKS + 1) {
        this.time.delayedCall(350, () => {
          if (!this.floorFallTriggered && !this.finalized) this.restoreTimeScale(450);
        });
      }
    }

    this.elapsedMs += delta;
    this.frameCounter++;
    if (this.elapsedMs <= REPLAY_CAPTURE_WINDOW_MS && this.frameCounter % REPLAY_CAPTURE_TICK_STRIDE === 0) {
      this.captureKeyframe();
    }

    // decay combo window
    if (this.frameCounter % 20 === 0) this.recentImpacts = Math.max(0, this.recentImpacts - 1);

    let maxSpeed = 0;
    for (const t of this.tracked) {
      const body = matterBody(t.img);
      if (body.isStatic) continue;
      if (body.speed > maxSpeed) maxSpeed = body.speed;
    }
    this.updateChaosVisuals(maxSpeed);
    this.checkLargestFloorFall();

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
    if (this.rumbling) {
      sfxStopDebrisRumble();
      this.rumbling = false;
    }
    for (const d of this.dustLoops) d.stop();
    this.restoreTimeScale(500);
    this.tweens.add({ targets: this.vignette, alpha: 0, duration: 400 });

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
