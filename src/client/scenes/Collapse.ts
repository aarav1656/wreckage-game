/**
 * WRECKAGE — Collapse scene (spec §3, §5, §6, §7, §13, §14): live Matter
 * world, multi-layer blast spectacle, floor-chain joints, cloth debris
 * ribbons, camera choreography, combo callouts, dual slow-mo, settle
 * detection, delta-encoded replay capture, then POSTs the trust-boundary
 * snapshot to the server for authoritative scoring.
 */
import * as Phaser from "phaser";
import type { BodySpec, Building, Charge, ReplayKeyframe } from "../../shared/types";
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
import { computeAccuracy } from "../../shared/scoring";
import { assignCollapseStyle, type CollapseStyle } from "../../shared/collapseStyle";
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

/** Soft structural joint between floor slabs (Matter constraint showcase). */
type FloorJoint = {
  constraint: MatterJS.ConstraintType;
  a: TrackedBody;
  b: TrackedBody;
  restLength: number;
  broken: boolean;
};

type CameraPhase = "pre" | "blast" | "follow" | "settle";

const MOVE_EPS = 0.08;

/** Temporary debris ribbon bodies (not scored, not in replay). Hard cap. */
const DEBRIS_BODY_CAP = 40;
const DEBRIS_LIFETIME_MS = 2000;
const JOINT_STRETCH_BREAK = 1.85;
const JOINT_REL_SPEED_BREAK = 6.5;
const FLOOR_TOUCH_GAP_PX = 6;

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

function constraintSpan(c: MatterJS.ConstraintType): number {
  const ax = (c.bodyA?.position.x ?? 0) + (c.pointA?.x ?? 0);
  const ay = (c.bodyA?.position.y ?? 0) + (c.pointA?.y ?? 0);
  const bx = (c.bodyB?.position.x ?? 0) + (c.pointB?.x ?? 0);
  const by = (c.bodyB?.position.y ?? 0) + (c.pointB?.y ?? 0);
  return Math.hypot(bx - ax, by - ay);
}

/** Escalating combo chain: rarity colors + TOTAL WRECK screen flash. */
const COMBO_TIERS: ReadonlyArray<{
  label: string;
  color: string;
  stroke: string;
  fontSize: string;
  flash: boolean;
  flashColor: [number, number, number];
}> = [
  { label: "FLOOR DROP", color: "#9fe8fb", stroke: "#061420", fontSize: "16px", flash: false, flashColor: [0, 0, 0] },
  { label: "CHAIN REACTION", color: "#5fd4f0", stroke: "#061420", fontSize: "17px", flash: false, flashColor: [0, 0, 0] },
  { label: "STRUCTURAL FAIL", color: "#ffb347", stroke: "#1a0a00", fontSize: "18px", flash: false, flashColor: [0, 0, 0] },
  { label: "DEMOLITION", color: "#e67e22", stroke: "#1a0800", fontSize: "20px", flash: false, flashColor: [0, 0, 0] },
  {
    label: "TOTAL WRECK",
    color: "#ff4d6d",
    stroke: "#2a0010",
    fontSize: "22px",
    flash: true,
    flashColor: [255, 60, 90],
  },
];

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

  /** Floor slab soft links — free extras, never touch scoring/replay ids. */
  private floorJoints: FloorJoint[] = [];
  private lastJointBreakSparkMs = 0;

  /** Cloth-like debris ribbons (temporary Matter bodies, capped). */
  private debrisBodyCount = 0;
  private debrisImages: Phaser.Physics.Matter.Image[] = [];
  private debrisConstraints: MatterJS.ConstraintType[] = [];

  private cameraPhase: CameraPhase = "pre";
  private camFollowX = 0;
  private camFollowY = 0;
  private camTargetZoom = 1;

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
    this.floorJoints = [];
    this.lastJointBreakSparkMs = 0;
    this.debrisBodyCount = 0;
    this.debrisImages = [];
    this.debrisConstraints = [];
    this.cameraPhase = "pre";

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
      const nearCharge = this.charges.some((c) => Math.hypot(c.x - spec.x, c.y - spec.y) < CHARGE_RADIUS * 1.4);
      const img = this.createBuildingChip(spec, nearCharge);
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

    this.linkFloorChains();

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

    this.keyframes.push({ t: 0, bodies: b.bodies.map((s) => ({ id: s.id, x: s.x, y: s.y, angle: 0 })) });

    this.setupPreBlastCamera();
    this.time.delayedCall(180, () => this.startDetonation());
  }

  /**
   * Building chip visuals: prefer art-pieces spritesheet (frame 0 slab, 1 beam).
   * Physics rectangle ALWAYS matches BodySpec w/h. ensureChipTexture is fallback only.
   */
  private createBuildingChip(spec: BodySpec, nearCharge: boolean): Phaser.Physics.Matter.Image {
    const bodyOpts: Phaser.Types.Physics.Matter.MatterBodyConfig = {
      density: spec.mass / (spec.w * spec.h),
      friction: 0.7,
      frictionStatic: 1.2,
      restitution: 0.02,
      frictionAir: 0.015,
      isStatic: !nearCharge,
      sleepThreshold: 60,
      shape: { type: "rectangle", width: spec.w, height: spec.h },
    };

    if (this.textures.exists("art-pieces")) {
      // art-pieces 3x3 @ 240: 0 slab, 1 beam, 2 C4, ...
      const frame = spec.kind === "floor" ? 0 : 1;
      const img = this.matter.add.image(spec.x, spec.y, "art-pieces", frame, bodyOpts);
      img.setDisplaySize(spec.w, spec.h);
      if (spec.kind === "floor") {
        img.setTint(0xd4e8f0);
      } else if (spec.reinforced) {
        // reinforced column: steel hatch cue via warm/amber tint
        img.setTint(0xd4a574);
      } else {
        img.setTint(0xa8b8c0);
      }
      return img;
    }

    const key = ensureChipTexture(this, spec.kind, spec.w, spec.h, spec.reinforced);
    return this.matter.add.image(spec.x, spec.y, key, undefined, bodyOpts);
  }

  /**
   * Soft Matter constraints between adjacent floor slabs that touch/overlap
   * on the same floor index, plus nearest-neighbor floors that share horizontal
   * span. Makes collapse read as connected structure tearing, not free bricks.
   */
  private linkFloorChains(): void {
    const floors = this.tracked.filter((t) => t.kind === "floor");
    if (floors.length < 2) return;

    const byFloor = new Map<number, TrackedBody[]>();
    for (const f of floors) {
      const list = byFloor.get(f.floorIndex) ?? [];
      list.push(f);
      byFloor.set(f.floorIndex, list);
    }

    const linked = new Set<string>();
    const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

    const tryLink = (a: TrackedBody, b: TrackedBody, stiffness: number) => {
      const key = pairKey(a.id, b.id);
      if (linked.has(key)) return;
      linked.add(key);

      const dx = b.img.x - a.img.x;
      const dy = b.img.y - a.img.y;
      const length = Math.hypot(dx, dy) || 1;
      // edge anchors so the joint sits at the slab interface, not the centers
      const nx = dx / length;
      const ny = dy / length;
      const pointA = { x: nx * (a.w * 0.45), y: ny * (a.h * 0.35) };
      const pointB = { x: -nx * (b.w * 0.45), y: -ny * (b.h * 0.35) };
      const rest =
        Math.hypot(
          b.img.x + pointB.x - (a.img.x + pointA.x),
          b.img.y + pointB.y - (a.img.y + pointA.y)
        ) || length * 0.1;

      const constraint = this.matter.add.constraint(matterBody(a.img), matterBody(b.img), rest, stiffness, {
        pointA,
        pointB,
        damping: 0.05,
        render: { visible: false },
      });
      this.floorJoints.push({ constraint, a, b, restLength: rest, broken: false });
    };

    // Same floor index: consecutive slabs sorted by x that touch/overlap
    for (const [, list] of byFloor) {
      list.sort((p, q) => p.img.x - q.img.x);
      for (let i = 0; i < list.length - 1; i++) {
        const a = list[i]!;
        const b = list[i + 1]!;
        const half = (a.w + b.w) / 2;
        const gap = b.img.x - a.img.x - half;
        if (gap <= FLOOR_TOUCH_GAP_PX) {
          tryLink(a, b, 0.55);
        }
      }
    }

    // Nearest-neighbor floors: overlapping horizontal spans get a soft vertical tie
    const indices = [...byFloor.keys()].sort((a, b) => a - b);
    for (let i = 0; i < indices.length - 1; i++) {
      const lower = byFloor.get(indices[i]!) ?? [];
      const upper = byFloor.get(indices[i + 1]!) ?? [];
      for (const a of lower) {
        for (const b of upper) {
          const aL = a.img.x - a.w / 2;
          const aR = a.img.x + a.w / 2;
          const bL = b.img.x - b.w / 2;
          const bR = b.img.x + b.w / 2;
          const overlap = Math.min(aR, bR) - Math.max(aL, bL);
          if (overlap > Math.min(a.w, b.w) * 0.25) {
            tryLink(a, b, 0.45);
          }
        }
      }
    }
  }

  /** Pre-blast: slight zoom-in on the first charge (or footprint center). */
  private setupPreBlastCamera(): void {
    const b = this.building;
    const cam = this.cameras.main;
    cam.setBounds(-40, -40, b.worldW + 80, b.worldH + 80);
    const focus = this.charges[0] ?? { x: b.footprint.x, y: b.groundY - b.footprint.h * 0.6 };
    this.camFollowX = focus.x;
    this.camFollowY = focus.y;
    this.camTargetZoom = 1.28;
    cam.centerOn(focus.x, focus.y);
    cam.setZoom(1.05);
    this.tweens.add({
      targets: cam,
      zoom: 1.28,
      duration: 160,
      ease: "Sine.easeOut",
      onUpdate: () => cam.centerOn(this.camFollowX, this.camFollowY),
    });
    this.cameraPhase = "pre";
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
    const tier = COMBO_TIERS[Math.min(this.comboIndex, COMBO_TIERS.length - 1)] ?? COMBO_TIERS[COMBO_TIERS.length - 1]!;
    this.comboIndex += 1;
    sfxComboPop();

    if (tier.flash) {
      const [fr, fg, fb] = tier.flashColor;
      this.cameras.main.flash(140, fr, fg, fb, false);
      this.cameras.main.shake(120, 0.012);
    }

    const t = this.add
      .text(x, y - 20, tier.label, {
        fontSize: tier.fontSize,
        color: tier.color,
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: tier.stroke,
        strokeThickness: 4,
      })
      .setOrigin(0.5)
      .setDepth(55)
      .setScale(0.35)
      .setAlpha(0);
    this.tweens.add({
      targets: t,
      y: y - 70,
      alpha: 1,
      scale: tier.flash ? 1.35 : 1.15,
      duration: 280,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({
          targets: t,
          alpha: 0,
          y: y - 100,
          duration: tier.flash ? 650 : 500,
          delay: 200,
          onComplete: () => t.destroy(),
        });
      },
    });
  }

  /** Giant style stamp at settle: clip-ready title card over the rubble. */
  private showStyleStamp(style: CollapseStyle): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const cx = w / 2;
    const cy = h / 2 - 10;

    const plate = this.add
      .rectangle(cx, cy, w * 0.92, 88, 0x061420, 0.78)
      .setScrollFactor(0)
      .setDepth(90)
      .setStrokeStyle(2, style.tint, 0.95)
      .setAlpha(0)
      .setScale(0.6);

    const stamp = this.add
      .text(cx, cy - 6, style.title, {
        fontSize: style.title.length > 18 ? "22px" : "28px",
        color: style.color,
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: "#061420",
        strokeThickness: 6,
        align: "center",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(91)
      .setAngle(-6)
      .setScale(0.2)
      .setAlpha(0);

    const sub = this.add
      .text(cx, cy + 26, style.tagline.toUpperCase(), {
        fontSize: "11px",
        color: "#9fe8fb",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(91)
      .setAlpha(0);

    this.tweens.add({
      targets: plate,
      alpha: 1,
      scale: 1,
      duration: 220,
      ease: "Back.out",
    });
    this.tweens.add({
      targets: stamp,
      alpha: 1,
      scale: 1.08,
      duration: 320,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({ targets: stamp, scale: 1, duration: 120 });
      },
    });
    this.tweens.add({ targets: sub, alpha: 0.95, duration: 200, delay: 180 });
    this.cameras.main.flash(90, 255, 240, 200, false);
  }

  private startDetonation(): void {
    this.detonating = true;
    this.cameraPhase = "blast";
    sfxBlastBoom();
    sfxStartDebrisRumble();
    this.rumbling = true;

    // first slow-mo pulse (blast beat) — slightly longer for clip-worthy impact freeze
    this.applySlowMo(0.12, 260, 0.92);
    this.spawnShockwaveRings();

    let totalImpulse = 0;
    for (const c of this.charges) {
      for (const t of this.tracked) totalImpulse += this.chargeMagnitudeOn(c, t);
      this.spawnBlastFx(c);
      this.spawnDebrisRibbons(c);
    }
    const intensity = Phaser.Math.Clamp(totalImpulse / 4000, 0.012, 0.055);
    this.cameras.main.shake(480, intensity * 1.25);
    this.cameras.main.flash(110, 255, 245, 200, false);
    // brief whiteout vignette (game-feel "hit stop" without stopping Matter fully)
    const wash = this.add.rectangle(
      this.building.worldW / 2,
      this.building.worldH / 2,
      this.building.worldW * 2,
      this.building.worldH * 2,
      0xffffff,
      0.35
    );
    wash.setDepth(55).setScrollFactor(0);
    this.tweens.add({
      targets: wash,
      alpha: 0,
      duration: 280,
      ease: "Cubic.easeOut",
      onComplete: () => wash.destroy(),
    });

    // Blast punch zoom then ease into follow framing
    const cam = this.cameras.main;
    const focus = this.charges[0] ?? { x: this.building.worldW / 2, y: this.building.worldH / 2 };
    this.camFollowX = focus.x;
    this.camFollowY = focus.y;
    this.camTargetZoom = 1.52;
    this.tweens.add({
      targets: cam,
      zoom: 1.52,
      duration: 90,
      ease: "Cubic.easeOut",
      onUpdate: () => cam.centerOn(this.camFollowX, this.camFollowY),
      onComplete: () => {
        this.tweens.add({
          targets: cam,
          zoom: 1.22,
          duration: 380,
          ease: "Sine.easeInOut",
          onUpdate: () => cam.centerOn(this.camFollowX, this.camFollowY),
          onComplete: () => {
            if (!this.finalized) {
              this.cameraPhase = "follow";
              this.camTargetZoom = 1.18;
            }
          },
        });
      },
    });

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

  /** Expanding shockwave rings at each charge — free Phaser spectacle, no Agent credits. */
  private spawnShockwaveRings(): void {
    for (const c of this.charges) {
      const ring = this.add.circle(c.x, c.y, 8, 0xffb347, 0).setDepth(36).setStrokeStyle(3, 0xffb347, 0.9);
      this.tweens.add({
        targets: ring,
        scale: 14,
        alpha: 0,
        duration: 520,
        ease: "Cubic.easeOut",
        onComplete: () => ring.destroy(),
      });
      const ring2 = this.add.circle(c.x, c.y, 6, 0x5fd4f0, 0).setDepth(35).setStrokeStyle(2, 0x5fd4f0, 0.7);
      this.tweens.add({
        targets: ring2,
        scale: 10,
        alpha: 0,
        duration: 640,
        delay: 40,
        ease: "Cubic.easeOut",
        onComplete: () => ring2.destroy(),
      });
    }
  }

  /**
   * Cloth-like debris ribbons: 1–2 soft chains of 5–7 small dynamic circles
   * linked by Matter constraints. Pure Phaser Matter showcase; short life;
   * does not enter scoring / replay. Hard-capped by DEBRIS_BODY_CAP.
   */
  private spawnDebrisRibbons(c: Charge): void {
    const chainCount = this.debrisBodyCount + 14 <= DEBRIS_BODY_CAP ? 2 : this.debrisBodyCount + 7 <= DEBRIS_BODY_CAP ? 1 : 0;
    for (let chain = 0; chain < chainCount; chain++) {
      const links = 5 + Math.floor(Math.random() * 3); // 5–7
      if (this.debrisBodyCount + links > DEBRIS_BODY_CAP) break;

      const angle = (-Math.PI / 2) + (chain === 0 ? -0.45 : 0.45) + (Math.random() - 0.5) * 0.35;
      const step = 5 + Math.random() * 2;
      const r = 2.4 + Math.random() * 1.2;
      const imgs: Phaser.Physics.Matter.Image[] = [];

      for (let i = 0; i < links; i++) {
        const px = c.x + Math.cos(angle) * step * i + (Math.random() - 0.5) * 3;
        const py = c.y + Math.sin(angle) * step * i + (Math.random() - 0.5) * 3;
        const texKey = this.textures.exists("tex-dust") ? "tex-dust" : "tex-spark";
        const img = this.matter.add.image(px, py, texKey, undefined, {
          shape: { type: "circle", radius: r },
          density: 0.0008,
          friction: 0.2,
          frictionAir: 0.04,
          restitution: 0.15,
          isStatic: false,
        });
        img.setDisplaySize(r * 2.4, r * 2.4);
        img.setDepth(33);
        img.setAlpha(0.85);
        img.setTint(chain === 0 ? 0xc8d0d4 : 0xa8b0b4);
        // outward kick so the ribbon flings from the blast
        const kick = 0.002 + Math.random() * 0.003;
        this.matter.body.applyForce(matterBody(img), matterBody(img).position, {
          x: Math.cos(angle) * kick * (1 + i * 0.08),
          y: Math.sin(angle) * kick * (1 + i * 0.08) - 0.0015,
        });
        imgs.push(img);
        this.debrisImages.push(img);
        this.debrisBodyCount += 1;
      }

      for (let i = 0; i < imgs.length - 1; i++) {
        const a = imgs[i]!;
        const b = imgs[i + 1]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y) || step;
        const constraint = this.matter.add.constraint(matterBody(a), matterBody(b), len, 0.5, {
          damping: 0.08,
          render: { visible: false },
        });
        this.debrisConstraints.push(constraint);
      }
    }

    // Schedule cleanup for this wave (2s lifetime)
    this.time.delayedCall(DEBRIS_LIFETIME_MS, () => this.cleanupDebrisRibbons());
  }

  private cleanupDebrisRibbons(): void {
    for (const c of this.debrisConstraints) {
      try {
        this.matter.world.removeConstraint(c);
      } catch {
        /* already removed */
      }
    }
    this.debrisConstraints = [];
    for (const img of this.debrisImages) {
      try {
        img.destroy();
      } catch {
        /* already gone */
      }
    }
    this.debrisBodyCount = Math.max(0, this.debrisBodyCount - this.debrisImages.length);
    this.debrisImages = [];
    this.debrisBodyCount = 0;
  }

  /**
   * Structural failure: if a floor joint stretches past break ratio or the
   * constrained pair has high relative velocity, remove the constraint and
   * emit extra sparks at the joint midpoint.
   */
  private updateFloorJoints(): void {
    for (const joint of this.floorJoints) {
      if (joint.broken) continue;
      if (joint.a.staged && joint.b.staged) continue;

      const span = constraintSpan(joint.constraint);
      const bodyA = matterBody(joint.a.img);
      const bodyB = matterBody(joint.b.img);
      const rvx = (bodyA.velocity?.x ?? 0) - (bodyB.velocity?.x ?? 0);
      const rvy = (bodyA.velocity?.y ?? 0) - (bodyB.velocity?.y ?? 0);
      const relSpeed = Math.hypot(rvx, rvy);

      const stretched = joint.restLength > 0 && span > joint.restLength * JOINT_STRETCH_BREAK;
      const sheared = relSpeed > JOINT_REL_SPEED_BREAK && (!joint.a.staged || !joint.b.staged);
      if (!stretched && !sheared) continue;

      joint.broken = true;
      try {
        this.matter.world.removeConstraint(joint.constraint);
      } catch {
        /* already removed */
      }

      const cx = (joint.a.img.x + joint.b.img.x) / 2;
      const cy = (joint.a.img.y + joint.b.img.y) / 2;
      this.emitJointBreakSparks(cx, cy, relSpeed);
    }
  }

  private emitJointBreakSparks(x: number, y: number, relSpeed: number): void {
    const now = this.time.now;
    if (now - this.lastJointBreakSparkMs < 40) return;
    this.lastJointBreakSparkMs = now;

    const qty = Math.min(18, 8 + Math.floor(relSpeed * 1.5));
    const sparks = this.add.particles(x, y, "tex-spark", {
      speed: { min: 60, max: 160 + relSpeed * 12 },
      lifespan: 380,
      quantity: qty,
      scale: { start: 1.3, end: 0 },
      alpha: { start: 1, end: 0 },
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    sparks.setDepth(38);
    sparks.explode(qty);

    const heat = this.add.particles(x, y, "tex-heat", {
      speed: { min: 30, max: 100 },
      lifespan: 300,
      quantity: 6,
      scale: { start: 1, end: 0 },
      alpha: { start: 0.95, end: 0 },
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    heat.setDepth(39);
    heat.explode(6);

    const dust = this.add.particles(x, y, "tex-dust", {
      speed: { min: 20, max: 70 },
      lifespan: 500,
      quantity: 8,
      scale: { start: 1.1, end: 0.2 },
      alpha: { start: 0.7, end: 0 },
      gravityY: 120,
      emitting: false,
    });
    dust.setDepth(34);
    dust.explode(8);

    this.time.delayedCall(500, () => {
      sparks.destroy();
      heat.destroy();
      dust.destroy();
    });
    sfxImpactClick(Phaser.Math.Clamp(0.35 + relSpeed / 12, 0.3, 1));
  }

  /** Mid-collapse: pan toward fastest body or mass centroid; ease zoom. */
  private updateCameraFollow(maxSpeed: number, fastest: TrackedBody | undefined): void {
    if (this.cameraPhase !== "follow" || this.finalized) return;

    const b = this.building;
    let tx: number;
    let ty: number;

    if (fastest && maxSpeed > 1.2) {
      tx = fastest.img.x;
      ty = fastest.img.y;
    } else {
      // mass-weighted centroid of awake bodies
      let sx = 0;
      let sy = 0;
      let m = 0;
      for (const t of this.tracked) {
        const body = matterBody(t.img);
        if (body.isStatic) continue;
        sx += t.img.x * t.mass;
        sy += t.img.y * t.mass;
        m += t.mass;
      }
      if (m > 0) {
        tx = sx / m;
        ty = sy / m;
      } else {
        tx = b.footprint.x;
        ty = b.groundY - b.footprint.h / 2;
      }
    }

    // Smooth follow so the camera doesn't jitter on every body swap
    const blend = 0.06;
    this.camFollowX += (tx - this.camFollowX) * blend;
    this.camFollowY += (ty - this.camFollowY) * blend;
    // Keep framing inside the world
    this.camFollowX = Phaser.Math.Clamp(this.camFollowX, 40, b.worldW - 40);
    this.camFollowY = Phaser.Math.Clamp(this.camFollowY, 40, b.worldH - 40);

    const cam = this.cameras.main;
    cam.centerOn(this.camFollowX, this.camFollowY);
    // Ease zoom toward target (slight pull-back as chaos settles)
    const zBlend = 0.04;
    const nextZoom = cam.zoom + (this.camTargetZoom - cam.zoom) * zBlend;
    cam.setZoom(nextZoom);
  }

  private beginSettleCamera(): void {
    this.cameraPhase = "settle";
    const b = this.building;
    const cam = this.cameras.main;
    const cx = b.worldW / 2;
    const cy = b.worldH / 2 - 10;
    this.tweens.add({
      targets: this,
      camFollowX: cx,
      camFollowY: cy,
      duration: 700,
      ease: "Sine.easeInOut",
      onUpdate: () => cam.centerOn(this.camFollowX, this.camFollowY),
    });
    this.tweens.add({
      targets: cam,
      zoom: 1,
      duration: 750,
      ease: "Cubic.easeOut",
      onUpdate: () => cam.centerOn(this.camFollowX, this.camFollowY),
    });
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
    let fastest: TrackedBody | undefined;
    for (const t of this.tracked) {
      const body = matterBody(t.img);
      if (body.isStatic) continue;
      if (body.speed > maxSpeed) {
        maxSpeed = body.speed;
        fastest = t;
      }
    }
    this.updateChaosVisuals(maxSpeed);
    this.checkLargestFloorFall();
    this.updateFloorJoints();
    this.updateCameraFollow(maxSpeed, fastest);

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
    this.beginSettleCamera();
    if (this.rumbling) {
      sfxStopDebrisRumble();
      this.rumbling = false;
    }
    for (const d of this.dustLoops) d.stop();
    this.cleanupDebrisRibbons();
    this.restoreTimeScale(500);
    this.tweens.add({ targets: this.vignette, alpha: 0, duration: 400 });

    // Only tracked building bodies enter the scored snapshot / replay path
    const finalSnapshot = this.tracked.map((t) => ({ id: t.id, x: t.img.x, y: t.img.y, angle: t.img.rotation }));
    const ticksElapsed = Math.round(this.elapsedMs / FIXED_DT_MS);
    const packed = fitReplayToBudget(this.building, this.keyframes);
    store.lastKeyframes = unpackReplay(this.building, packed);
    store.lastSettleMs = this.elapsedMs;

    // Local accuracy always. Result never shows a blank 0% if the network flakes.
    const localAccuracy = computeAccuracy(this.building, finalSnapshot);
    let style = assignCollapseStyle({
      accuracy: localAccuracy,
      settleMs: this.elapsedMs,
      charges: this.charges,
    });
    store.lastCollapseStyle = style;
    this.showStyleStamp(style);

    // Optimistic local result so Result HUD has numbers even if POST fails
    store.lastResult = {
      accuracy: localAccuracy,
      rank: 0,
      replayId: `local:${Date.now()}`,
      streak: store.init?.streak ?? 0,
      attemptsToday: (store.init?.attemptsToday ?? 0) + 1,
      bestAccuracyEver: Math.max(store.init?.bestAccuracyEver ?? 0, localAccuracy),
      runAccuracy: localAccuracy,
      improved: true,
      previousBest: store.init?.myAccuracy ?? 0,
      localOnly: true,
    };

    const init = store.init;
    if (!init) {
      toast("Session data lost. Returning to leaderboard.");
      this.time.delayedCall(900, () => this.scene.start("Leaderboard", {}));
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
      store.lastResult = { ...res, localOnly: false };
      const stampAcc = res.runAccuracy ?? res.accuracy;
      style = assignCollapseStyle({
        accuracy: stampAcc,
        settleMs: this.elapsedMs,
        charges: this.charges,
      });
      store.lastCollapseStyle = style;
      store.init = {
        ...init,
        attempted: true,
        myAccuracy: res.accuracy,
        myRank: res.rank,
        streak: res.streak,
        attemptsToday: res.attemptsToday,
        bestAccuracyEver: res.bestAccuracyEver,
      };
    } catch (err) {
      console.error("[Collapse] detonate failed:", err);
      const msg = err instanceof Error ? err.message : String(err);
      // One retry with a fresh init date (fixes midnight / stale init races)
      try {
        const fresh = await api.init();
        store.init = fresh;
        const retry = await api.detonate({ ...body, date: fresh.date });
        store.lastResult = { ...retry, localOnly: false };
        store.init = {
          ...fresh,
          attempted: true,
          myAccuracy: retry.accuracy,
          myRank: retry.rank,
          streak: retry.streak,
          attemptsToday: retry.attemptsToday,
          bestAccuracyEver: retry.bestAccuracyEver,
        };
        toast(`Ranked #${retry.rank > 0 ? retry.rank : "—"} · ${retry.accuracy}%`);
      } catch (err2) {
        console.error("[Collapse] detonate retry failed:", err2);
        const msg2 = err2 instanceof Error ? err2.message : msg;
        toast(`Local score ${localAccuracy}% (server: ${msg2.slice(0, 80)})`);
      }
    }

    // Hold the style stamp long enough to read / clip, then Result
    this.time.delayedCall(1100, () => {
      const data: ResultData = { fromHistory: false };
      this.scene.start("Result", data);
    });
  }
}
