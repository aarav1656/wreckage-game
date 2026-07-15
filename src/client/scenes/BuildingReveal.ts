/**
 * WRECKAGE — BuildingReveal scene (spec §3): renders today's building,
 * camera slowly zooms in on the silhouette, then unlocks placement.
 */
import * as Phaser from "phaser";
import type { Building } from "../../shared/types";
import { inventProGhostCharges } from "../../shared/proGhost";
import { CHARGE_RADIUS, MAX_CHARGES } from "../../shared/constants";
import { addArtChrome, drawFootprintOutline, pulse, renderBackdrop, renderStaticBodies } from "../lib/buildingView";
import type { ChargePlacementData } from "./ChargePlacement";

export interface BuildingRevealData {
  building: Building;
}

/** Short reveal — critics wanted boom, not architecture school (was 600ms). */
const ZOOM_IN_MS = 220;
/** Allow skip almost immediately so judges hit placement under 1s. */
const SKIP_AFTER_MS = 80;

export class BuildingReveal extends Phaser.Scene {
  private building!: Building;
  private started = false;
  private placementUnlocked = false;

  constructor() {
    super("BuildingReveal");
  }

  create(data: BuildingRevealData): void {
    this.building = data.building;
    this.started = false;
    this.placementUnlocked = false;
    const b = this.building;

    renderBackdrop(this, b);
    renderStaticBodies(this, b);
    addArtChrome(this);
    const outline = drawFootprintOutline(this, b);
    pulse(this, outline);
    this.drawProGhostPreview(b);

    // Snap-in zoom (Phaser game-feel: short anticipation, not a cutscene)
    const cam = this.cameras.main;
    cam.setBounds(0, 0, b.worldW, b.worldH);
    cam.centerOn(b.worldW / 2, b.worldH / 2 - 20);
    cam.setZoom(1);
    const focusX = b.footprint.x;
    const focusY = b.groundY - b.footprint.h / 2;
    this.tweens.add({
      targets: cam,
      zoom: 1.28,
      duration: ZOOM_IN_MS,
      ease: "Cubic.easeOut",
      onUpdate: () =>
        cam.centerOn(
          Phaser.Math.Linear(b.worldW / 2, focusX, (cam.zoom - 1) / 0.28),
          Phaser.Math.Linear(b.worldH / 2 - 20, focusY, (cam.zoom - 1) / 0.28)
        ),
      onComplete: () => {
        this.placementUnlocked = true;
        this.tweens.add({
          targets: cam,
          zoom: 1.1,
          duration: 160,
          ease: "Sine.easeOut",
          onUpdate: () => cam.centerOn(b.worldW / 2, b.worldH / 2 - 20),
        });
      },
    });

    const shapeName = b.shapeVariant === "rect" ? "Rectangular" : b.shapeVariant === "L" ? "L-Shaped" : "T-Shaped";
    this.add
      .text(this.scale.width / 2, 28, `${shapeName} Tower - ${b.floors} Floors`, {
        fontSize: "13px",
        color: "#9fe8fb",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(20);
    this.add
      .text(this.scale.width / 2, 48, "GOAL: drop the rubble into the yellow landing zone", {
        fontSize: "11px",
        color: "#ffb347",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(20);

    const prompt = this.add
      .text(this.scale.width / 2, this.scale.height - 40, "[ TAP TO PLACE CHARGES ]", {
        fontSize: "16px",
        color: "#5fd4f0",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(20)
      .setAlpha(0.3)
      .setInteractive({ useHandCursor: true });

    // Early skip + full unlock after short zoom
    this.time.delayedCall(SKIP_AFTER_MS, () => {
      this.placementUnlocked = true;
      this.tweens.add({ targets: prompt, alpha: 1, duration: 140 });
      pulse(this, prompt);
      prompt.on("pointerup", () => this.goToPlacement());
      this.input.once("pointerup", () => this.goToPlacement());
    });
    // Auto-advance if scroller doesn't tap (keep momentum)
    this.time.delayedCall(ZOOM_IN_MS + 420, () => this.goToPlacement());
  }

  private goToPlacement(): void {
    if (this.started || !this.placementUnlocked) return;
    this.started = true;
    this.cameras.main.setZoom(1);
    const data: ChargePlacementData = { building: this.building };
    this.scene.start("ChargePlacement", data);
  }

  /** Soft ghost of today's pro-hint charges during the silhouette reveal. */
  private drawProGhostPreview(b: Building): void {
    const ghosts = inventProGhostCharges(b, MAX_CHARGES);
    if (ghosts.length === 0) return;
    const g = this.add.graphics().setDepth(6).setAlpha(0.35);
    for (const c of ghosts) {
      g.lineStyle(1, 0x9fe8fb, 0.5);
      g.strokeCircle(c.x, c.y, CHARGE_RADIUS * 0.35);
      g.fillStyle(0x5fd4f0, 0.15);
      g.fillCircle(c.x, c.y, 3);
    }
    if (ghosts.length >= 2) {
      g.lineStyle(1, 0x5fd4f0, 0.3);
      g.beginPath();
      ghosts.forEach((c, i) => {
        if (i === 0) g.moveTo(c.x, c.y);
        else g.lineTo(c.x, c.y);
      });
      g.strokePath();
    }
    const anchor = ghosts[0]!;
    this.add
      .text(anchor.x, anchor.y - 18, "PRO HINT", {
        fontSize: "9px",
        color: "#9fe8fb",
        fontFamily: "monospace",
        backgroundColor: "#0a1f3399",
        padding: { x: 4, y: 2 },
      })
      .setOrigin(0.5)
      .setDepth(10)
      .setAlpha(0.7);
  }
}
