/**
 * WRECKAGE — ChargePlacement scene (spec §3, §5): tap-to-place up to 3
 * charge markers, drag with elastic snap, blast-radius rings, danger-zone
 * heat tint, hold-to-confirm detonate with camera punch into Collapse.
 */
import * as Phaser from "phaser";
import type { Building, Charge } from "../../shared/types";
import { CHARGE_RADIUS, MAX_CHARGES } from "../../shared/constants";
import { inventProGhostCharges } from "../../shared/proGhost";
import { addArtChrome, drawFootprintOutline, pulse, renderBackdrop, renderStaticBodies } from "../lib/buildingView";
import { DigitReadout } from "../lib/digits";
import { store } from "../lib/store";
import { sfxChargePlace, sfxChargeSnap, sfxDetonateCountdown, unlockSfx } from "../lib/sfx";
import type { CollapseData } from "./Collapse";

export type ChargePlacementData = {
  building: Building;
};

const TAP_MOVE_THRESHOLD = 6;
const HOLD_MS = 520;
const ELASTIC_SNAP = 0.22; // overshoot fraction toward pointer velocity

type MarkerBundle = {
  marker: Phaser.GameObjects.Image;
  ring: Phaser.GameObjects.Image;
  heat: Phaser.GameObjects.Graphics;
};

export class ChargePlacement extends Phaser.Scene {
  private building!: Building;
  private bundles: MarkerBundle[] = [];
  private countReadout!: DigitReadout;
  private plunger!: Phaser.GameObjects.Image;
  private plungerLabel!: Phaser.GameObjects.Text;
  private holdRing!: Phaser.GameObjects.Graphics;
  private pointerDownPos: { x: number; y: number } | undefined;
  private draggingBundle: MarkerBundle | undefined;
  private detonating = false;
  private holdTimer: Phaser.Time.TimerEvent | undefined;
  private holdStartedAt = 0;
  private holdingPlunger = false;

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

    const b = this.building;
    renderBackdrop(this, b);
    renderStaticBodies(this, b);
    addArtChrome(this);
    pulse(this, drawFootprintOutline(this, b));
    this.drawProGhostHints();

    // unlock audio on first touch anywhere
    this.input.once("pointerdown", () => unlockSfx());

    this.add
      .text(this.scale.width / 2, 20, "PLACE UP TO 3 CHARGES", { fontSize: "13px", color: "#9fe8fb", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    this.add
      .text(this.scale.width / 2, 38, "DROP IT INSIDE THE LINE · BEAT THE PRO HINT", {
        fontSize: "10px",
        color: "#6a8fa6",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    this.countReadout = new DigitReadout(this, this.scale.width / 2 - 12, 52, "0/3", 1.1);
    this.countReadout.setScrollFactor(0).setDepth(30);

    this.plunger = this.add.image(this.scale.width / 2, this.scale.height - 70, "tex-plunger-idle");
    this.plunger.setScrollFactor(0).setDepth(30).setScale(0.55).setAlpha(0.4);
    this.plunger.setInteractive({ useHandCursor: true });

    this.holdRing = this.add.graphics().setScrollFactor(0).setDepth(31).setAlpha(0);

    this.plunger.on("pointerdown", (p: Phaser.Input.Pointer) => {
      p.event?.stopPropagation?.();
      unlockSfx();
      if (this.detonating || store.charges.length < 1) return;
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
      if (hit) {
        // kill idle pulse while dragging
        this.tweens.killTweensOf(hit.marker);
        hit.marker.setScale(0.95);
        hit.ring.setScale(hit.ring.scaleX * 1.05);
      }
    });
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
      if (!this.draggingBundle || !p.isDown) return;
      const idx = this.bundles.indexOf(this.draggingBundle);
      const clamped = this.clampToWorld(p.worldX, p.worldY);
      this.draggingBundle.marker.setPosition(clamped.x, clamped.y);
      this.syncBundleVisuals(this.draggingBundle);
      const charge = store.charges[idx];
      if (charge) {
        charge.x = clamped.x;
        charge.y = clamped.y;
      }
    });
    this.input.on("pointerup", (p: Phaser.Input.Pointer) => {
      const down = this.pointerDownPos;
      this.pointerDownPos = undefined;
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
        this.tweens.add({
          targets: bundle.marker,
          x: ox,
          y: oy,
          duration: 90,
          ease: "Sine.easeOut",
          onUpdate: () => this.syncBundleVisuals(bundle),
          onComplete: () => {
            this.tweens.add({
              targets: bundle.marker,
              x: target.x,
              y: target.y,
              duration: 160,
              ease: "Back.out",
              onUpdate: () => this.syncBundleVisuals(bundle),
              onComplete: () => {
                const idx = this.bundles.indexOf(bundle);
                const charge = store.charges[idx];
                if (charge) {
                  charge.x = target.x;
                  charge.y = target.y;
                }
                this.pulseMarker(bundle);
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
    this.tweens.add({
      targets: this.plunger,
      scale: 0.48,
      duration: HOLD_MS,
      ease: "Sine.easeIn",
    });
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
    this.tweens.killTweensOf(this.plunger);
    this.plunger.setTexture("tex-plunger-idle");
    this.plunger.setScale(0.55);
    this.plungerLabel.setText(store.charges.length >= 1 ? "HOLD TO DETONATE" : "PLACE A CHARGE");
    // quick tap still detonates if held past half (mobile fat-finger assist)
    if (wasRelease && held >= HOLD_MS * 0.85) this.confirmDetonate();
  }

  override update(): void {
    if (!this.holdingPlunger || this.detonating) return;
    const t = Phaser.Math.Clamp((this.time.now - this.holdStartedAt) / HOLD_MS, 0, 1);
    const px = this.plunger.x;
    const py = this.plunger.y;
    this.holdRing.clear();
    this.holdRing.lineStyle(4, 0xffb347, 0.9);
    this.holdRing.beginPath();
    this.holdRing.arc(px, py, 36, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * t, false);
    this.holdRing.strokePath();
    this.holdRing.lineStyle(2, 0xc0392b, 0.5);
    this.holdRing.strokeCircle(px, py, 40);
  }

  private isOverHud(p: Phaser.Input.Pointer): boolean {
    return p.y > this.scale.height - 110 || p.y < 70;
  }

  /**
   * Translucent ghost outline of a deterministic "pro" charge placement.
   * Visual-only skill guide (labeled PRO HINT, not a real player).
   */
  private drawProGhostHints(): void {
    const ghosts = inventProGhostCharges(this.building, MAX_CHARGES);
    if (ghosts.length === 0) return;

    const g = this.add.graphics().setDepth(7);
    for (const c of ghosts) {
      // dashed ring + dim reticle
      g.lineStyle(1.5, 0x9fe8fb, 0.28);
      g.strokeCircle(c.x, c.y, CHARGE_RADIUS * 0.42);
      g.lineStyle(1, 0x5fd4f0, 0.18);
      g.strokeCircle(c.x, c.y, 10);
      g.fillStyle(0x5fd4f0, 0.12);
      g.fillCircle(c.x, c.y, 4);
      // crosshair ticks
      g.lineStyle(1, 0x9fe8fb, 0.35);
      g.lineBetween(c.x - 14, c.y, c.x - 6, c.y);
      g.lineBetween(c.x + 6, c.y, c.x + 14, c.y);
      g.lineBetween(c.x, c.y - 14, c.x, c.y - 6);
      g.lineBetween(c.x, c.y + 6, c.x, c.y + 14);
    }

    // connector ghost line through pro positions (placement path silhouette)
    if (ghosts.length >= 2) {
      g.lineStyle(1, 0x5fd4f0, 0.2);
      g.beginPath();
      ghosts.forEach((c, i) => {
        if (i === 0) g.moveTo(c.x, c.y);
        else g.lineTo(c.x, c.y);
      });
      g.strokePath();
    }

    const first = ghosts[0]!;
    const label = this.add
      .text(first.x, first.y - 22, "PRO HINT", {
        fontSize: "9px",
        color: "#9fe8fb",
        fontFamily: "monospace",
        backgroundColor: "#0a1f3399",
        padding: { x: 4, y: 2 },
      })
      .setOrigin(0.5)
      .setDepth(11)
      .setAlpha(0.75);

    this.tweens.add({
      targets: [g, label],
      alpha: 0.45,
      duration: 1100,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private clampToWorld(x: number, y: number): { x: number; y: number } {
    const b = this.building;
    return { x: Phaser.Math.Clamp(x, 10, b.worldW - 10), y: Phaser.Math.Clamp(y, 10, b.groundY + 30) };
  }

  private tryAddMarker(x: number, y: number): void {
    if (store.charges.length >= MAX_CHARGES) return;
    const clamped = this.clampToWorld(x, y);
    const charge: Charge = { x: clamped.x, y: clamped.y };
    store.charges.push(charge);

    const marker = this.add.image(clamped.x, clamped.y, "tex-reticle").setDepth(12).setScale(0.4).setAlpha(0);
    const ring = this.add
      .image(clamped.x, clamped.y, "tex-radius-ring")
      .setDepth(9)
      .setAlpha(0.55)
      .setBlendMode(Phaser.BlendModes.ADD);
    // scale ring so diameter ≈ 2 * CHARGE_RADIUS
    const ringScale = (CHARGE_RADIUS * 2) / 120;
    ring.setScale(ringScale * 0.6);

    const heat = this.add.graphics().setDepth(8);
    const bundle: MarkerBundle = { marker, ring, heat };
    this.bundles.push(bundle);
    this.drawHeat(bundle);
    this.syncBundleVisuals(bundle);

    // place pop
    this.tweens.add({
      targets: marker,
      scale: 0.95,
      alpha: 1,
      duration: 160,
      ease: "Back.out",
      onComplete: () => this.pulseMarker(bundle),
    });
    this.tweens.add({
      targets: ring,
      scale: ringScale,
      alpha: 0.7,
      duration: 220,
      ease: "Sine.easeOut",
      onComplete: () => {
        this.tweens.add({
          targets: ring,
          scale: ringScale * 1.06,
          alpha: 0.45,
          duration: 700,
          yoyo: true,
          repeat: -1,
          ease: "Sine.easeInOut",
        });
      },
    });

    sfxChargePlace();
    this.refreshCount();
  }

  private pulseMarker(bundle: MarkerBundle): void {
    this.tweens.killTweensOf(bundle.marker);
    bundle.marker.setScale(0.78).setAlpha(1);
    this.tweens.add({
      targets: bundle.marker,
      scale: 0.88,
      alpha: 0.8,
      duration: 650,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private syncBundleVisuals(bundle: MarkerBundle): void {
    bundle.ring.setPosition(bundle.marker.x, bundle.marker.y);
    this.drawHeat(bundle);
  }

  private drawHeat(bundle: MarkerBundle): void {
    const g = bundle.heat;
    g.clear();
    const cx = bundle.marker.x;
    const cy = bundle.marker.y;
    // DANGER ZONE radial heat under the charge
    for (let i = 5; i >= 1; i--) {
      const r = (CHARGE_RADIUS * i) / 5;
      const a = 0.04 + (6 - i) * 0.028;
      g.fillStyle(0xc0392b, a);
      g.fillCircle(cx, cy, r);
    }
    g.lineStyle(1, 0xffb347, 0.25);
    g.strokeCircle(cx, cy, CHARGE_RADIUS * 0.55);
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
  }

  private refreshCount(): void {
    this.countReadout.setText(`${store.charges.length}/${MAX_CHARGES}`);
    const ready = store.charges.length >= 1;
    this.plunger.setAlpha(ready ? 1 : 0.4);
    if (!this.holdingPlunger && !this.detonating) {
      this.plungerLabel.setText(ready ? "HOLD TO DETONATE" : "PLACE A CHARGE");
    }
  }

  private confirmDetonate(): void {
    if (this.detonating || store.charges.length < 1) return;
    this.detonating = true;
    this.holdingPlunger = false;
    this.holdTimer?.remove(false);
    this.holdRing.clear();

    sfxDetonateCountdown();
    this.plungerLabel.setText("3 · 2 · 1");
    this.plunger.setTexture("tex-plunger-down");

    // big squash press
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
    const focusY = b.groundY - (b.floors * 34) * 0.45;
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
