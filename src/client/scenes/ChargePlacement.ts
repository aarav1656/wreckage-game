/**
 * WRECKAGE — ChargePlacement scene (spec §3, §5): tap-to-place up to 3
 * charge markers, drag to reposition before confirm, "Detonate" button.
 */
import * as Phaser from "phaser";
import type { Building, Charge } from "../../shared/types";
import { MAX_CHARGES } from "../../shared/constants";
import { drawFootprintOutline, pulse, renderBackdrop, renderStaticBodies } from "../lib/buildingView";
import { DigitReadout } from "../lib/digits";
import { store } from "../lib/store";
import type { CollapseData } from "./Collapse";

export interface ChargePlacementData {
  building: Building;
}

const TAP_MOVE_THRESHOLD = 6;

export class ChargePlacement extends Phaser.Scene {
  private building!: Building;
  private markers: Phaser.GameObjects.Image[] = [];
  private countReadout!: DigitReadout;
  private plunger!: Phaser.GameObjects.Image;
  private pointerDownPos: { x: number; y: number } | undefined;
  private draggingMarker: Phaser.GameObjects.Image | undefined;
  private detonating = false;

  constructor() {
    super("ChargePlacement");
  }

  create(data: ChargePlacementData): void {
    this.building = data.building;
    store.charges = [];
    this.markers = [];

    const b = this.building;
    renderBackdrop(this, b);
    renderStaticBodies(this, b);
    pulse(this, drawFootprintOutline(this, b));

    this.add
      .text(this.scale.width / 2, 20, "PLACE UP TO 3 CHARGES", { fontSize: "13px", color: "#9fe8fb", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    this.countReadout = new DigitReadout(this, this.scale.width / 2 - 12, 44, "0/3", 1.1);
    this.countReadout.setScrollFactor(0).setDepth(30);

    this.plunger = this.add.image(this.scale.width / 2, this.scale.height - 60, "tex-plunger-idle");
    this.plunger.setScrollFactor(0).setDepth(30).setScale(0.55).setAlpha(0.4);
    this.plunger.setInteractive({ useHandCursor: true });
    this.plunger.on("pointerdown", () => {
      this.plunger.setTexture("tex-plunger-down");
      // Subtle screenshake on detonate press before scene switch
      if (store.charges.length >= 1) {
        this.cameras.main.shake(90, 0.006);
      }
    });
    this.plunger.on("pointerup", () => {
      this.plunger.setTexture("tex-plunger-idle");
      this.tryDetonate();
    });
    this.add
      .text(this.scale.width / 2, this.scale.height - 22, "DETONATE", { fontSize: "12px", color: "#e8ecdd", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(30);

    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => {
      this.pointerDownPos = { x: p.worldX, y: p.worldY };
      this.draggingMarker = this.markers.find((m) => Phaser.Math.Distance.Between(m.x, m.y, p.worldX, p.worldY) < 22);
    });
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
      if (!this.draggingMarker || !p.isDown) return;
      const idx = this.markers.indexOf(this.draggingMarker);
      const clamped = this.clampToWorld(p.worldX, p.worldY);
      this.draggingMarker.setPosition(clamped.x, clamped.y);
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
      const marker = this.draggingMarker;
      this.draggingMarker = undefined;
      if (marker && moved < TAP_MOVE_THRESHOLD) {
        this.removeMarker(marker);
        return;
      }
      if (marker) return; // was a drag, already repositioned live
      if (moved >= TAP_MOVE_THRESHOLD) return; // treat as a pan/drag on empty space, not a tap
      if (this.isOverHud(p)) return;
      this.tryAddMarker(p.worldX, p.worldY);
    });
  }

  private isOverHud(p: Phaser.Input.Pointer): boolean {
    return p.y > this.scale.height - 100 || p.y < 60;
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
    const marker = this.add.image(clamped.x, clamped.y, "tex-reticle").setDepth(10).setScale(0.7);
    this.markers.push(marker);
    // Place pop + continuous pulse so markers feel live on the blueprint
    this.tweens.add({ targets: marker, scale: 0.95, duration: 150, yoyo: true });
    this.tweens.add({
      targets: marker,
      scale: 0.82,
      alpha: 0.75,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: 160,
    });
    this.refreshCount();
  }

  private removeMarker(marker: Phaser.GameObjects.Image): void {
    const idx = this.markers.indexOf(marker);
    if (idx < 0) return;
    this.markers.splice(idx, 1);
    store.charges.splice(idx, 1);
    marker.destroy();
    this.refreshCount();
  }

  private refreshCount(): void {
    this.countReadout.setText(`${store.charges.length}/${MAX_CHARGES}`);
    const ready = store.charges.length >= 1;
    this.plunger.setAlpha(ready ? 1 : 0.4);
  }

  private tryDetonate(): void {
    if (this.detonating || store.charges.length < 1) return;
    this.detonating = true;
    // Extra press juice right before the collapse scene takes over
    this.cameras.main.shake(120, 0.01);
    this.tweens.add({
      targets: this.plunger,
      scale: 0.48,
      duration: 80,
      yoyo: true,
      onComplete: () => {
        const data: CollapseData = { building: this.building, charges: [...store.charges] };
        this.scene.start("Collapse", data);
      },
    });
  }
}
