/**
 * WRECKAGE — BuildingReveal scene (spec §3): renders today's building,
 * camera slowly zooms in on the silhouette, then unlocks placement.
 */
import * as Phaser from "phaser";
import type { Building } from "../../shared/types";
import { addArtChrome, drawFootprintOutline, pulse, renderBackdrop, renderStaticBodies } from "../lib/buildingView";
import type { ChargePlacementData } from "./ChargePlacement";

export interface BuildingRevealData {
  building: Building;
}

const ZOOM_IN_MS = 600;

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

    // Start pulled back, then slowly zoom in on the silhouette for 0.6s
    const cam = this.cameras.main;
    cam.setBounds(0, 0, b.worldW, b.worldH);
    cam.centerOn(b.worldW / 2, b.worldH / 2 - 20);
    cam.setZoom(1);
    const focusX = b.footprint.x;
    const focusY = b.groundY - b.footprint.h / 2;
    this.tweens.add({
      targets: cam,
      zoom: 1.35,
      duration: ZOOM_IN_MS,
      ease: "Sine.easeInOut",
      onUpdate: () => cam.centerOn(
        Phaser.Math.Linear(b.worldW / 2, focusX, (cam.zoom - 1) / 0.35),
        Phaser.Math.Linear(b.worldH / 2 - 20, focusY, (cam.zoom - 1) / 0.35)
      ),
      onComplete: () => {
        this.placementUnlocked = true;
        // Soft settle onto a comfortable placement framing
        this.tweens.add({
          targets: cam,
          zoom: 1.12,
          duration: 280,
          ease: "Sine.easeOut",
          onUpdate: () => cam.centerOn(b.worldW / 2, b.worldH / 2 - 20),
        });
      },
    });

    const shapeName = b.shapeVariant === "rect" ? "Rectangular" : b.shapeVariant === "L" ? "L-Shaped" : "T-Shaped";
    this.add
      .text(this.scale.width / 2, 34, `${shapeName} Tower - ${b.floors} Floors`, {
        fontSize: "13px",
        color: "#9fe8fb",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(20);

    const prompt = this.add
      .text(this.scale.width / 2, this.scale.height - 40, "[ TAP TO BEGIN ]", {
        fontSize: "16px",
        color: "#5fd4f0",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(20)
      .setAlpha(0.25)
      .setInteractive({ useHandCursor: true });

    // Unlock tap only after the zoom-in finishes
    this.time.delayedCall(ZOOM_IN_MS + 40, () => {
      this.placementUnlocked = true;
      this.tweens.add({ targets: prompt, alpha: 1, duration: 220 });
      pulse(this, prompt);
      prompt.on("pointerup", () => this.goToPlacement());
      this.input.once("pointerup", () => this.goToPlacement());
    });
  }

  private goToPlacement(): void {
    if (this.started || !this.placementUnlocked) return;
    this.started = true;
    this.cameras.main.setZoom(1);
    const data: ChargePlacementData = { building: this.building };
    this.scene.start("ChargePlacement", data);
  }
}
