/**
 * WRECKAGE — ChargePlacement scene (spec §3, §5): tap-to-place up to 3
 * charge markers, drag with elastic snap, blast-radius rings, danger-zone
 * heat tint, hold-to-confirm detonate with camera punch into Collapse.
 */
import * as Phaser from "phaser";
import type { Building, Charge } from "../../shared/types";
import { CHARGE_RADIUS, MAX_CHARGES } from "../../shared/constants";
import { inventProGhostCharges } from "../../shared/proGhost";
import { footprintContains } from "../../shared/scoring";
import { addArtChrome, drawFootprintOutline, renderBackdrop, renderStaticBodies } from "../lib/buildingView";
import { DigitReadout } from "../lib/digits";
import { api } from "../lib/net";
import { store } from "../lib/store";
import { sfxChargePlace, sfxChargeSnap, sfxDetonateCountdown, unlockSfx } from "../lib/sfx";
import { toast } from "../lib/ui";
import type { CollapseData } from "./Collapse";

/** Active charge budget for this run (level). Clamped to MAX_CHARGES. */
function chargeBudget(): number {
  const b = store.chargeBudget || MAX_CHARGES;
  return Math.max(1, Math.min(MAX_CHARGES, Math.floor(b)));
}

export type ChargePlacementData = {
  building: Building;
};

const TAP_MOVE_THRESHOLD = 6;
const HOLD_MS = 520;
const ELASTIC_SNAP = 0.22; // overshoot fraction toward pointer velocity
const DRAG_MARKER_SCALE = 1.18;
const IDLE_MARKER_SCALE = 0.83;
const PLACE_MARKER_PEAK = 1.22;
/** Soft ghost blast-radius ring: inside footprint (target line) */
const RING_IN_TINT = 0x3dce7a;
/** Soft ghost blast-radius ring: outside footprint */
const RING_OUT_TINT = 0xff5a4a;
const RING_GHOST_ALPHA = 0.28;
const RING_GHOST_ALPHA_PULSE = 0.52;

type MarkerBundle = {
  marker: Phaser.GameObjects.Image;
  ring: Phaser.GameObjects.Image;
  heat: Phaser.GameObjects.Graphics;
  ringBaseScale: number;
  insideFootprint: boolean;
};

export class ChargePlacement extends Phaser.Scene {
  private building!: Building;
  private bundles: MarkerBundle[] = [];
  private footprintOutline!: Phaser.GameObjects.Graphics;
  private allChargesInside = false;
  private countReadout!: DigitReadout;
  private plunger!: Phaser.GameObjects.Image;
  private plungerLabel!: Phaser.GameObjects.Text;
  private holdRing!: Phaser.GameObjects.Graphics;
  private holdCountText!: Phaser.GameObjects.Text;
  private dragLine!: Phaser.GameObjects.Graphics;
  private dragPointer: Phaser.Input.Pointer | undefined;
  private pointerDownPos: { x: number; y: number } | undefined;
  private draggingBundle: MarkerBundle | undefined;
  private detonating = false;
  private holdTimer: Phaser.Time.TimerEvent | undefined;
  private holdStartedAt = 0;
  private holdingPlunger = false;
  private baseCamZoom = 1;
  private tipShown = false;
  private plungerHomeX = 0;
  private subtitleText!: Phaser.GameObjects.Text;
  private proGhostCharges: Charge[] = [];

  constructor() {
    super("ChargePlacement");
  }

  create(data: ChargePlacementData): void {
    this.building = data.building;
    store.charges = [];
    this.bundles = [];
    this.detonating = false;
    this.holdingPlunger = false;
    this.holdTimer = undefined;
    this.tipShown = false;
    this.dragPointer = undefined;
    this.baseCamZoom = this.cameras.main.zoom;
    this.proGhostCharges = inventProGhostCharges(this.building, chargeBudget());

    const b = this.building;
    renderBackdrop(this, b);
    renderStaticBodies(this, b);
    addArtChrome(this);
    this.footprintOutline = drawFootprintOutline(this, b);
    this.allChargesInside = false;
    this.applyFootprintPulse(false);
    // Ghost rings drawn after hydrate (friend/LB real charges, else pro hint)

    // unlock audio on first touch anywhere
    this.input.once("pointerdown", () => unlockSfx());

    const budget = chargeBudget();
    const levelLabel =
      budget >= 3 ? "LEVEL 1 · ROOKIE" : budget === 2 ? "LEVEL 2 · OPERATOR" : "LEVEL 3 · MASTER";
    this.add
      .text(this.scale.width / 2, 12, levelLabel, {
        fontSize: "11px",
        color: "#ffb347",
        fontFamily: "monospace",
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);
    this.add
      .text(this.scale.width / 2, 28, `PLACE UP TO ${budget} CHARGE${budget === 1 ? "" : "S"}`, {
        fontSize: "13px",
        color: "#9fe8fb",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    this.subtitleText = this.add
      .text(this.scale.width / 2, 38, "LAND MASS IN THE YELLOW ZONE · CLEAR 25% / 50% / 75%", {
        fontSize: "9px",
        color: "#ffb347",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    // One-tap pro layout for nervous first-timers / judges (Phaser game-feel shortcut)
    const tryPro = this.add
      .text(this.scale.width / 2, 56, "[ TAP TO TRY PRO HINT ]", {
        fontSize: "11px",
        color: "#0a1f33",
        fontFamily: "monospace",
        fontStyle: "bold",
        backgroundColor: "#5fd4f0",
        padding: { x: 10, y: 5 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(32)
      .setInteractive({ useHandCursor: true })
      .setAlpha(0.95);
    this.tweens.add({
      targets: tryPro,
      scale: 1.04,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    tryPro.on("pointerup", () => {
      unlockSfx();
      this.applyProHintLayout();
      tryPro.disableInteractive();
      this.tweens.add({
        targets: tryPro,
        alpha: 0,
        duration: 200,
        onComplete: () => tryPro.destroy(),
      });
    });

    // Friend/LB real charge ghost when available; else PRO HINT rings
    void this.hydrateRivalTarget().then(() => {
      if (this.proGhostCharges.length === 0) {
        this.proGhostCharges = inventProGhostCharges(this.building, chargeBudget());
      }
      this.drawProGhostHints(!!store.beatUsername, store.beatUsername ?? undefined);
    });

    this.countReadout = new DigitReadout(this, this.scale.width / 2 - 12, 52, "0/3", 1.1);
    this.countReadout.setScrollFactor(0).setDepth(30);

    this.plungerHomeX = this.scale.width / 2;
    this.plunger = this.add.image(this.plungerHomeX, this.scale.height - 70, "tex-plunger-idle");
    this.plunger.setScrollFactor(0).setDepth(30).setScale(0.55).setAlpha(0.4);
    this.plunger.setInteractive({ useHandCursor: true });

    this.holdRing = this.add.graphics().setScrollFactor(0).setDepth(31).setAlpha(0);
    this.dragLine = this.add.graphics().setDepth(13).setAlpha(0);

    this.holdCountText = this.add
      .text(this.scale.width / 2, this.scale.height / 2 - 36, "", {
        fontSize: "72px",
        color: "#ffb347",
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: "#1a0a08",
        strokeThickness: 6,
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(80)
      .setAlpha(0)
      .setVisible(false);

    this.plunger.on("pointerdown", (p: Phaser.Input.Pointer) => {
      p.event?.stopPropagation?.();
      unlockSfx();
      if (this.detonating) return;
      if (store.charges.length < 1) {
        this.rejectEmptyPlunger();
        return;
      }
      this.beginHold();
    });
    this.plunger.on("pointerup", () => this.cancelHold(true));
    this.plunger.on("pointerout", () => this.cancelHold(false));

    this.plungerLabel = this.add
      .text(this.scale.width / 2, this.scale.height - 28, "HOLD TO DETONATE", {
        fontSize: "12px",
        color: "#e8ecdd",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => {
      unlockSfx();
      if (this.isOverHud(p)) return;
      this.pointerDownPos = { x: p.worldX, y: p.worldY };
      const hit = this.bundles.find((b) => Phaser.Math.Distance.Between(b.marker.x, b.marker.y, p.worldX, p.worldY) < 28);
      this.draggingBundle = hit;
      this.dragPointer = hit ? p : undefined;
      if (hit) {
        // kill idle pulse while dragging; scale up for grab feedback
        this.tweens.killTweensOf(hit.marker);
        hit.marker.setScale(DRAG_MARKER_SCALE).setAlpha(1);
        this.tweens.killTweensOf(hit.ring);
        hit.ring.setScale(hit.ringBaseScale * 1.08).setAlpha(0.72);
        this.dragLine.setAlpha(1);
      }
    });
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
      if (!this.draggingBundle || !p.isDown) return;
      this.dragPointer = p;
      const idx = this.bundles.indexOf(this.draggingBundle);
      const clamped = this.clampToWorld(p.worldX, p.worldY);
      this.draggingBundle.marker.setPosition(clamped.x, clamped.y);
      this.draggingBundle.marker.setScale(DRAG_MARKER_SCALE);
      this.syncBundleVisuals(this.draggingBundle);
      this.drawRubberBand(this.draggingBundle.marker.x, this.draggingBundle.marker.y, p.worldX, p.worldY);
      const charge = store.charges[idx];
      if (charge) {
        charge.x = clamped.x;
        charge.y = clamped.y;
      }
    });
    this.input.on("pointerup", (p: Phaser.Input.Pointer) => {
      const down = this.pointerDownPos;
      this.pointerDownPos = undefined;
      this.dragPointer = undefined;
      this.clearRubberBand();
      const moved = down ? Phaser.Math.Distance.Between(down.x, down.y, p.worldX, p.worldY) : 999;
      const bundle = this.draggingBundle;
      this.draggingBundle = undefined;

      if (bundle) {
        // tap existing marker = remove
        if (moved < TAP_MOVE_THRESHOLD) {
          this.removeBundle(bundle);
          return;
        }
        // elastic snap: slight overshoot along drag vector then settle
        const target = this.clampToWorld(bundle.marker.x, bundle.marker.y);
        const ox = Phaser.Math.Clamp(
          target.x + (target.x - (down?.x ?? target.x)) * ELASTIC_SNAP,
          10,
          this.building.worldW - 10
        );
        const oy = Phaser.Math.Clamp(
          target.y + (target.y - (down?.y ?? target.y)) * ELASTIC_SNAP,
          10,
          this.building.groundY + 30
        );
        // rubber-band settle: overshoot then Back.out into rest
        this.tweens.add({
          targets: bundle.marker,
          x: ox,
          y: oy,
          scale: PLACE_MARKER_PEAK * 0.95,
          duration: 90,
          ease: "Sine.easeOut",
          onUpdate: () => this.syncBundleVisuals(bundle),
          onComplete: () => {
            this.tweens.add({
              targets: bundle.marker,
              x: target.x,
              y: target.y,
              scale: IDLE_MARKER_SCALE,
              duration: 180,
              ease: "Back.out",
              onUpdate: () => this.syncBundleVisuals(bundle),
              onComplete: () => {
                const idx = this.bundles.indexOf(bundle);
                const charge = store.charges[idx];
                if (charge) {
                  charge.x = target.x;
                  charge.y = target.y;
                }
                this.syncBundleVisuals(bundle);
                this.pulseMarker(bundle);
                this.startRingPulse(bundle);
                sfxChargeSnap();
              },
            });
          },
        });
        return;
      }

      if (moved >= TAP_MOVE_THRESHOLD) return;
      if (this.isOverHud(p)) return;
      this.tryAddMarker(p.worldX, p.worldY);
    });
  }

  private beginHold(): void {
    if (this.holdingPlunger || this.detonating) return;
    this.holdingPlunger = true;
    this.holdStartedAt = this.time.now;
    this.plunger.setTexture("tex-plunger-down");
    this.plungerLabel.setText("HOLD…");
    this.holdRing.setAlpha(1);
    this.holdCountText.setVisible(true).setText("3").setAlpha(0.95).setScale(0.55);

    // plunger compress: squash down while holding
    this.tweens.killTweensOf(this.plunger);
    this.tweens.add({
      targets: this.plunger,
      scaleX: 0.62,
      scaleY: 0.36,
      duration: HOLD_MS,
      ease: "Sine.easeIn",
    });

    // subtle camera zoom-in drama during hold
    const cam = this.cameras.main;
    cam.zoomTo(this.baseCamZoom * 1.06, HOLD_MS, "Sine.easeIn", true);

    this.holdTimer = this.time.delayedCall(HOLD_MS, () => {
      if (this.holdingPlunger) this.confirmDetonate();
    });
  }

  private cancelHold(wasRelease: boolean): void {
    if (!this.holdingPlunger) {
      this.plunger.setTexture("tex-plunger-idle");
      return;
    }
    if (this.detonating) return;
    const held = this.time.now - this.holdStartedAt;
    this.holdingPlunger = false;
    this.holdTimer?.remove(false);
    this.holdTimer = undefined;
    this.holdRing.clear();
    this.holdRing.setAlpha(0);
    this.holdCountText.setVisible(false).setAlpha(0).setText("");
    this.tweens.killTweensOf(this.plunger);
    this.plunger.setTexture("tex-plunger-idle");
    this.plunger.setScale(0.55);
    this.plungerLabel.setText(store.charges.length >= 1 ? "HOLD TO DETONATE" : "PLACE A CHARGE");
    // ease camera back out
    this.cameras.main.zoomTo(this.baseCamZoom, 160, "Sine.easeOut", true);
    // quick tap still detonates if held past half (mobile fat-finger assist)
    if (wasRelease && held >= HOLD_MS * 0.85) this.confirmDetonate();
  }

  override update(): void {
    // keep rubber band live while drag pointer drifts
    if (this.draggingBundle && this.dragPointer?.isDown) {
      this.drawRubberBand(
        this.draggingBundle.marker.x,
        this.draggingBundle.marker.y,
        this.dragPointer.worldX,
        this.dragPointer.worldY
      );
    }

    if (!this.holdingPlunger || this.detonating) return;
    const t = Phaser.Math.Clamp((this.time.now - this.holdStartedAt) / HOLD_MS, 0, 1);
    const px = this.plunger.x;
    const py = this.plunger.y;
    this.holdRing.clear();
    // outer glow ring intensifies as hold progresses
    this.holdRing.lineStyle(6, 0xc0392b, 0.18 + t * 0.35);
    this.holdRing.strokeCircle(px, py, 44);
    this.holdRing.lineStyle(4, 0xffb347, 0.9);
    this.holdRing.beginPath();
    this.holdRing.arc(px, py, 36, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * t, false);
    this.holdRing.strokePath();
    this.holdRing.lineStyle(2, 0xc0392b, 0.55 + t * 0.35);
    this.holdRing.strokeCircle(px, py, 40);

    // countdown digits during hold: 3…2…1
    const count = t < 0.34 ? "3" : t < 0.67 ? "2" : "1";
    if (this.holdCountText.text !== count) {
      this.holdCountText.setText(count);
      this.holdCountText.setScale(0.5);
      this.tweens.killTweensOf(this.holdCountText);
      this.tweens.add({
        targets: this.holdCountText,
        scale: 1.15,
        alpha: 1,
        duration: 90,
        ease: "Back.out",
      });
    }
    this.holdCountText.setAlpha(0.75 + t * 0.25);
  }

  private isOverHud(p: Phaser.Input.Pointer): boolean {
    return p.y > this.scale.height - 110 || p.y < 70;
  }

  /** Snap all charges to pro-hint layout (judge path: one tap → detonate-ready). */
  private applyProHintLayout(): void {
    if (this.detonating) return;
    // Clear existing
    while (this.bundles.length > 0) {
      const b = this.bundles[this.bundles.length - 1]!;
      this.removeBundle(b);
    }
    const ghosts =
      this.proGhostCharges.length > 0 ? this.proGhostCharges : inventProGhostCharges(this.building, chargeBudget());
    for (const g of ghosts.slice(0, chargeBudget())) {
      this.tryAddMarker(g.x, g.y);
    }
    toast("Pro layout loaded. Drag to tweak, then HOLD TO DETONATE.");
    sfxChargePlace();
  }

  /**
   * Prefer real friend/rival charges from GET /api/ghost; else LB spite line;
   * else pro-hint rings only.
   */
  private async hydrateRivalTarget(): Promise<void> {
    const beat =
      store.beatUsername ??
      (() => {
        try {
          return localStorage.getItem("wreckage_beat_user");
        } catch {
          return null;
        }
      })();

    if (beat) {
      try {
        const ghost = await api.ghost(beat);
        if (ghost.charges?.length) {
          this.proGhostCharges = ghost.charges.map((c) => ({ x: c.x, y: c.y }));
          store.beatUsername = beat;
          if (this.subtitleText?.active) {
            this.subtitleText.setText(
              `BEAT u/${beat} · ${Math.round(ghost.accuracy)}%  ·  REAL GHOST RINGS`
            );
            this.subtitleText.setColor("#ffb347");
          }
          return;
        }
      } catch (err) {
        console.error("[ChargePlacement] friend ghost failed:", err);
      }
    }

    try {
      const lb = await api.leaderboard("daily");
      const top = lb.top?.[0];
      if (!top || typeof top.accuracy !== "number") return;
      const me = lb.me?.username;
      if (me && top.username === me) return;
      // Try real ghost of LB leader; fall back to score line only
      try {
        const ghost = await api.ghost(top.username);
        if (ghost.charges?.length) {
          this.proGhostCharges = ghost.charges.map((c) => ({ x: c.x, y: c.y }));
          store.beatUsername = top.username;
        }
      } catch {
        /* leader may not have charges stored yet (old replays) */
      }
      const line = `BEAT u/${top.username} · ${Math.round(top.accuracy)}%`;
      if (this.subtitleText?.active) {
        this.subtitleText.setText(`${line}  ·  DROP INSIDE THE LINE`);
        this.subtitleText.setColor("#ffb347");
      }
    } catch (err) {
      console.error("[ChargePlacement] rival hydrate failed:", err);
    }
  }

  /**
   * Translucent ghost outline: PRO HINT (synthetic) or REAL friend/rival charges.
   */
  private drawProGhostHints(isRealRival = false, rivalName?: string, rivalAcc?: number): void {
    const ghosts = this.proGhostCharges.length > 0 ? this.proGhostCharges : inventProGhostCharges(this.building, chargeBudget());
    this.proGhostCharges = ghosts;
    if (ghosts.length === 0) return;

    const g = this.add.graphics().setDepth(7);
    const pulseRings: Phaser.GameObjects.Image[] = [];

    for (const c of ghosts) {
      // dashed ring + dim reticle
      g.lineStyle(1.5, 0x9fe8fb, 0.34);
      g.strokeCircle(c.x, c.y, CHARGE_RADIUS * 0.42);
      g.lineStyle(1, 0x5fd4f0, 0.22);
      g.strokeCircle(c.x, c.y, 10);
      g.fillStyle(0x5fd4f0, 0.16);
      g.fillCircle(c.x, c.y, 4);
      // crosshair ticks
      g.lineStyle(1, 0x9fe8fb, 0.42);
      g.lineBetween(c.x - 14, c.y, c.x - 6, c.y);
      g.lineBetween(c.x + 6, c.y, c.x + 14, c.y);
      g.lineBetween(c.x, c.y - 14, c.x, c.y - 6);
      g.lineBetween(c.x, c.y + 6, c.x, c.y + 14);

      // breathing pulse ring image so the pro placement is hard to miss
      if (this.textures.exists("tex-radius-ring")) {
        const ringScale = (CHARGE_RADIUS * 2) / 120;
        const pr = this.add
          .image(c.x, c.y, "tex-radius-ring")
          .setDepth(7)
          .setAlpha(0.22)
          .setTint(0x5fd4f0)
          .setBlendMode(Phaser.BlendModes.ADD)
          .setScale(ringScale * 0.55);
        pulseRings.push(pr);
      }
    }

    // connector ghost line through pro positions (placement path silhouette)
    if (ghosts.length >= 2) {
      g.lineStyle(1, 0x5fd4f0, 0.24);
      g.beginPath();
      ghosts.forEach((c, i) => {
        if (i === 0) g.moveTo(c.x, c.y);
        else g.lineTo(c.x, c.y);
      });
      g.strokePath();
    }

    const first = ghosts[0]!;
    const tag =
      isRealRival && rivalName
        ? `u/${rivalName}${rivalAcc != null ? ` ${Math.round(rivalAcc)}%` : ""}`.slice(0, 18)
        : "PRO HINT";
    const label = this.add
      .text(first.x, first.y - 22, tag, {
        fontSize: "9px",
        color: isRealRival ? "#ffb347" : "#9fe8fb",
        fontFamily: "monospace",
        backgroundColor: "#0a1f3399",
        padding: { x: 4, y: 2 },
      })
      .setOrigin(0.5)
      .setDepth(11)
      .setAlpha(0.85);

    // breathe: alpha + slight scale on rings so player notices "beat this"
    this.tweens.add({
      targets: g,
      alpha: 0.5,
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    this.tweens.add({
      targets: label,
      alpha: 0.55,
      scale: 1.06,
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    if (pulseRings.length > 0) {
      this.tweens.add({
        targets: pulseRings,
        alpha: 0.08,
        scale: pulseRings[0]!.scaleX * 1.18,
        duration: 1100,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }
  }

  private clampToWorld(x: number, y: number): { x: number; y: number } {
    const b = this.building;
    return { x: Phaser.Math.Clamp(x, 10, b.worldW - 10), y: Phaser.Math.Clamp(y, 10, b.groundY + 30) };
  }

  /** Dashed rubber-band from charge rest to live finger while dragging. */
  private drawRubberBand(ax: number, ay: number, bx: number, by: number): void {
    const g = this.dragLine;
    g.clear();
    const dist = Phaser.Math.Distance.Between(ax, ay, bx, by);
    if (dist < 4) return;

    const dx = (bx - ax) / dist;
    const dy = (by - ay) / dist;
    const dash = 7;
    const gap = 5;
    let traveled = 0;
    let draw = true;
    // stretch tint: more orange the farther the pull
    const stretch = Phaser.Math.Clamp(dist / 90, 0, 1);
    const col = stretch > 0.55 ? 0xffb347 : 0x9fe8fb;
    g.lineStyle(2, col, 0.55 + stretch * 0.35);

    while (traveled < dist) {
      const seg = Math.min(draw ? dash : gap, dist - traveled);
      const x0 = ax + dx * traveled;
      const y0 = ay + dy * traveled;
      const x1 = ax + dx * (traveled + seg);
      const y1 = ay + dy * (traveled + seg);
      if (draw) g.lineBetween(x0, y0, x1, y1);
      traveled += seg;
      draw = !draw;
    }

    // fingertip reticle
    g.lineStyle(1.5, col, 0.7);
    g.strokeCircle(bx, by, 8);
    g.fillStyle(col, 0.2);
    g.fillCircle(bx, by, 3);
  }

  private clearRubberBand(): void {
    this.dragLine.clear();
    this.dragLine.setAlpha(0);
  }

  /**
   * Structure density under a blast radius: mass-weighted share of bodies
   * inside CHARGE_RADIUS, falloff-weighted. 0 empty sky, 1 packed core.
   */
  private structureDensityAt(cx: number, cy: number): number {
    let weighted = 0;
    const r = CHARGE_RADIUS;
    const r2 = r * r;
    for (const body of this.building.bodies) {
      const dx = body.x - cx;
      const dy = body.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2);
      const falloff = 1 - d / r;
      weighted += body.mass * falloff * falloff;
    }
    // ~12 mass-units of dense core saturates the heat map
    return Phaser.Math.Clamp(weighted / 12, 0, 1);
  }

  private tryAddMarker(x: number, y: number): void {
    if (store.charges.length >= chargeBudget()) return;
    const clamped = this.clampToWorld(x, y);
    const charge: Charge = { x: clamped.x, y: clamped.y };
    store.charges.push(charge);

    const marker = this.add.image(clamped.x, clamped.y, "tex-reticle").setDepth(12).setScale(0.25).setAlpha(0);
    // Soft ghost blast-radius ring is always full-size under the charge (not heat-only).
    const ringScale = (CHARGE_RADIUS * 2) / 120;
    const ring = this.add
      .image(clamped.x, clamped.y, "tex-radius-ring")
      .setDepth(9)
      .setAlpha(RING_GHOST_ALPHA)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setScale(ringScale * 0.92);

    const heat = this.add.graphics().setDepth(8);
    const inside = footprintContains(this.building, clamped.x, clamped.y);
    const bundle: MarkerBundle = {
      marker,
      ring,
      heat,
      ringBaseScale: ringScale,
      insideFootprint: inside,
    };
    ring.setTint(inside ? RING_IN_TINT : RING_OUT_TINT);
    this.bundles.push(bundle);
    this.syncBundleVisuals(bundle);

    // place pop: bounce scale + ring expand into soft ghost idle
    this.tweens.add({
      targets: marker,
      scale: PLACE_MARKER_PEAK,
      alpha: 1,
      duration: 140,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({
          targets: marker,
          scale: IDLE_MARKER_SCALE,
          duration: 120,
          ease: "Sine.easeInOut",
          onComplete: () => this.pulseMarker(bundle),
        });
      },
    });
    this.tweens.add({
      targets: ring,
      scale: ringScale * 1.1,
      alpha: 0.85,
      duration: 180,
      ease: "Cubic.easeOut",
      onComplete: () => {
        this.tweens.add({
          targets: ring,
          scale: ringScale,
          alpha: RING_GHOST_ALPHA_PULSE,
          duration: 140,
          ease: "Sine.easeIn",
          onComplete: () => this.startRingPulse(bundle),
        });
      },
    });

    // one-shot expand ring that washes out (placement shockwave cue)
    this.spawnPlaceShockwave(clamped.x, clamped.y, ringScale, inside);
    this.spawnPlaceDust(clamped.x, clamped.y);

    sfxChargePlace();
    this.refreshCount();
    this.refreshFootprintPulse();
  }

  /** Idle pulse on soft ghost blast ring: green inside target line, red outside. */
  private startRingPulse(bundle: MarkerBundle): void {
    this.tweens.killTweensOf(bundle.ring);
    const base = bundle.ringBaseScale;
    const tint = bundle.insideFootprint ? RING_IN_TINT : RING_OUT_TINT;
    bundle.ring.setTint(tint);
    bundle.ring.setScale(base).setAlpha(RING_GHOST_ALPHA);
    this.tweens.add({
      targets: bundle.ring,
      scale: base * 1.07,
      alpha: RING_GHOST_ALPHA_PULSE,
      duration: bundle.insideFootprint ? 640 : 780,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * Footprint outline: calm cyan pulse by default; stronger, faster pulse
   * when every placed charge sits inside the target line.
   */
  private applyFootprintPulse(strong: boolean): void {
    this.tweens.killTweensOf(this.footprintOutline);
    if (strong) {
      this.footprintOutline.setAlpha(1);
      this.tweens.add({
        targets: this.footprintOutline,
        alpha: { from: 0.7, to: 1 },
        duration: 380,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    } else {
      this.footprintOutline.setAlpha(0.7);
      this.tweens.add({
        targets: this.footprintOutline,
        alpha: { from: 0.38, to: 0.85 },
        duration: 900,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }
  }

  private refreshFootprintPulse(): void {
    const allInside =
      this.bundles.length > 0 &&
      this.bundles.every((b) => footprintContains(this.building, b.marker.x, b.marker.y));
    if (allInside === this.allChargesInside) return;
    this.allChargesInside = allInside;
    this.applyFootprintPulse(allInside);
  }

  private spawnPlaceShockwave(x: number, y: number, ringScale: number, inside: boolean): void {
    if (!this.textures.exists("tex-radius-ring")) return;
    const wave = this.add
      .image(x, y, "tex-radius-ring")
      .setDepth(10)
      .setAlpha(0.75)
      .setTint(inside ? RING_IN_TINT : RING_OUT_TINT)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setScale(ringScale * 0.3);
    this.tweens.add({
      targets: wave,
      scale: ringScale * 1.45,
      alpha: 0,
      duration: 320,
      ease: "Cubic.easeOut",
      onComplete: () => wave.destroy(),
    });
  }

  private spawnPlaceDust(x: number, y: number): void {
    if (!this.textures.exists("tex-dust")) return;
    const dust = this.add.particles(x, y + 6, "tex-dust", {
      speed: { min: 18, max: 55 },
      angle: { min: 200, max: 340 },
      gravityY: 90,
      lifespan: 380,
      scale: { start: 1.5, end: 0.15 },
      alpha: { start: 0.65, end: 0 },
      quantity: 1,
      emitting: false,
    });
    dust.setDepth(11);
    dust.explode(12);
    this.time.delayedCall(450, () => dust.destroy());
  }

  private pulseMarker(bundle: MarkerBundle): void {
    this.tweens.killTweensOf(bundle.marker);
    bundle.marker.setScale(IDLE_MARKER_SCALE * 0.94).setAlpha(1);
    this.tweens.add({
      targets: bundle.marker,
      scale: IDLE_MARKER_SCALE * 1.06,
      alpha: 0.82,
      duration: 650,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private syncBundleVisuals(bundle: MarkerBundle): void {
    bundle.ring.setPosition(bundle.marker.x, bundle.marker.y);
    const inside = footprintContains(this.building, bundle.marker.x, bundle.marker.y);
    const tint = inside ? RING_IN_TINT : RING_OUT_TINT;
    bundle.ring.setTint(tint);
    if (inside !== bundle.insideFootprint) {
      bundle.insideFootprint = inside;
      // restart green/red pulse when crossing the target line (hold tint-only while dragging)
      if (this.draggingBundle !== bundle) this.startRingPulse(bundle);
    }
    this.drawHeat(bundle);
    this.refreshFootprintPulse();
  }

  private drawHeat(bundle: MarkerBundle): void {
    const g = bundle.heat;
    g.clear();
    const cx = bundle.marker.x;
    const cy = bundle.marker.y;
    const density = this.structureDensityAt(cx, cy);
    const inside = footprintContains(this.building, cx, cy);
    const ghostCol = inside ? RING_IN_TINT : RING_OUT_TINT;

    // Always-on soft ghost blast radius (readable even with zero heat / empty sky)
    g.fillStyle(ghostCol, 0.035 + density * 0.025);
    g.fillCircle(cx, cy, CHARGE_RADIUS);
    g.lineStyle(2, ghostCol, 0.2 + density * 0.08);
    g.strokeCircle(cx, cy, CHARGE_RADIUS);
    g.lineStyle(1, ghostCol, 0.12);
    g.strokeCircle(cx, cy, CHARGE_RADIUS * 0.94);

    // color ramp: sparse amber -> packed deep red (danger heat map under structure)
    const cool = 0xffb347;
    const hot = 0xc0392b;
    const core = 0x8b1a12;
    const baseA = 0.05 + density * 0.12;
    const stepBoost = 0.018 + density * 0.04;

    for (let i = 5; i >= 1; i--) {
      const r = (CHARGE_RADIUS * i) / 5;
      const a = baseA + (6 - i) * stepBoost;
      // outer rings stay warmer amber; core goes redder with density
      const col = i <= 2 ? (density > 0.45 ? core : hot) : density > 0.6 ? hot : cool;
      g.fillStyle(col, Math.min(0.55, a));
      g.fillCircle(cx, cy, r);
    }

    // sharp danger rim when sitting on dense structure
    const rimA = 0.22 + density * 0.45;
    g.lineStyle(1.5 + density * 1.5, density > 0.5 ? hot : cool, rimA);
    g.strokeCircle(cx, cy, CHARGE_RADIUS * 0.55);
    if (density > 0.35) {
      g.lineStyle(1, 0xff6b4a, 0.15 + density * 0.25);
      g.strokeCircle(cx, cy, CHARGE_RADIUS * 0.78);
    }
  }

  private removeBundle(bundle: MarkerBundle): void {
    const idx = this.bundles.indexOf(bundle);
    if (idx < 0) return;
    this.bundles.splice(idx, 1);
    store.charges.splice(idx, 1);
    this.tweens.killTweensOf(bundle.marker);
    this.tweens.killTweensOf(bundle.ring);
    bundle.marker.destroy();
    bundle.ring.destroy();
    bundle.heat.destroy();
    this.refreshCount();
    this.refreshFootprintPulse();
  }

  private refreshCount(): void {
    this.countReadout.setText(`${store.charges.length}/${chargeBudget()}`);
    const ready = store.charges.length >= 1;
    this.plunger.setAlpha(ready ? 1 : 0.4);
    if (!this.holdingPlunger && !this.detonating) {
      this.plungerLabel.setText(ready ? "HOLD TO DETONATE" : "PLACE A CHARGE");
    }
    if (store.charges.length >= chargeBudget() && !this.tipShown && !this.detonating) {
      this.tipShown = true;
      this.promptPlungerTip();
    }
  }

  /** After all 3 charges land: tip toast + plunger shake so detonate is obvious. */
  private promptPlungerTip(): void {
    toast("HOLD THE PLUNGER");
    this.plungerLabel.setText("HOLD THE PLUNGER");
    this.plungerLabel.setColor("#ffb347");
    this.tweens.killTweensOf(this.plunger);
    this.plunger.setX(this.plungerHomeX);
    this.tweens.add({
      targets: this.plunger,
      x: this.plungerHomeX + 5,
      duration: 45,
      yoyo: true,
      repeat: 7,
      ease: "Sine.easeInOut",
      onComplete: () => {
        this.plunger.setX(this.plungerHomeX);
        // idle ready bounce
        this.tweens.add({
          targets: this.plunger,
          scale: 0.6,
          duration: 420,
          yoyo: true,
          repeat: 2,
          ease: "Sine.easeInOut",
          onComplete: () => {
            if (!this.holdingPlunger && !this.detonating) this.plunger.setScale(0.55);
          },
        });
      },
    });
    this.tweens.add({
      targets: this.plungerLabel,
      alpha: 0.55,
      duration: 280,
      yoyo: true,
      repeat: 3,
      onComplete: () => {
        this.plungerLabel.setAlpha(1);
        if (!this.holdingPlunger && !this.detonating) {
          this.plungerLabel.setText("HOLD TO DETONATE");
          this.plungerLabel.setColor("#e8ecdd");
        }
      },
    });
  }

  /** Empty plunger: block detonate, toast + shake so the player places first. */
  private rejectEmptyPlunger(): void {
    toast("PLACE A CHARGE FIRST");
    this.plungerLabel.setText("PLACE A CHARGE FIRST");
    this.plungerLabel.setColor("#ff6b35");
    this.cameras.main.shake(140, 0.012);
    this.tweens.killTweensOf(this.plunger);
    this.plunger.setX(this.plungerHomeX);
    this.tweens.add({
      targets: this.plunger,
      x: this.plungerHomeX + 7,
      duration: 45,
      yoyo: true,
      repeat: 5,
      ease: "Sine.easeInOut",
      onComplete: () => {
        this.plunger.setX(this.plungerHomeX);
        if (!this.holdingPlunger && !this.detonating) this.plunger.setScale(0.55);
      },
    });
    this.tweens.add({
      targets: this.plungerLabel,
      alpha: 0.45,
      duration: 90,
      yoyo: true,
      repeat: 3,
      onComplete: () => {
        this.plungerLabel.setAlpha(1);
        if (!this.holdingPlunger && !this.detonating && store.charges.length < 1) {
          this.plungerLabel.setText("PLACE A CHARGE");
          this.plungerLabel.setColor("#e8ecdd");
        }
      },
    });
  }

  private confirmDetonate(): void {
    if (this.detonating) return;
    if (store.charges.length < 1) {
      this.rejectEmptyPlunger();
      return;
    }
    this.detonating = true;
    this.holdingPlunger = false;
    this.holdTimer?.remove(false);
    this.holdRing.clear();
    this.clearRubberBand();

    sfxDetonateCountdown();
    this.plungerLabel.setText("3 · 2 · 1");
    this.plunger.setTexture("tex-plunger-down");
    this.holdCountText.setVisible(false);

    // big squash press
    this.tweens.killTweensOf(this.plunger);
    this.tweens.add({
      targets: this.plunger,
      scaleX: 0.72,
      scaleY: 0.38,
      duration: 90,
      yoyo: true,
      hold: 40,
    });

    // camera punch zoom into the building mass
    const cam = this.cameras.main;
    const b = this.building;
    const focusY = b.groundY - b.floors * 34 * 0.45;
    cam.pan(b.worldW / 2, focusY, 420, "Sine.easeIn");
    cam.zoomTo(1.18, 420, "Sine.easeIn");
    cam.shake(160, 0.012);
    cam.flash(120, 255, 120, 40, false);

    // brief countdown digits floating
    const nums = ["3", "2", "1"];
    nums.forEach((n, i) => {
      this.time.delayedCall(i * 160, () => {
        const t = this.add
          .text(this.scale.width / 2, this.scale.height / 2 - 40, n, {
            fontSize: "64px",
            color: "#ffb347",
            fontFamily: "monospace",
            fontStyle: "bold",
          })
          .setOrigin(0.5)
          .setScrollFactor(0)
          .setDepth(80)
          .setAlpha(0)
          .setScale(0.4);
        this.tweens.add({
          targets: t,
          alpha: 1,
          scale: 1.2,
          duration: 100,
          yoyo: true,
          hold: 40,
          onComplete: () => t.destroy(),
        });
      });
    });

    this.time.delayedCall(520, () => {
      const data: CollapseData = { building: this.building, charges: [...store.charges] };
      this.scene.start("Collapse", data);
    });
  }
}
