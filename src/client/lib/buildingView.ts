/**
 * WRECKAGE — shared building rendering helpers, reused by BuildingReveal,
 * ChargePlacement, Collapse (initial pose) and Replay. Keeps the "demolition
 * blueprint" look (spec §12) consistent across every scene that draws the
 * structure.
 */
import * as Phaser from "phaser";
import type { Building } from "../../shared/types";
import { ensureChipTexture } from "./textures";
import { COLORS } from "./palette";

export function renderBackdrop(scene: Phaser.Scene, building: Building): void {
  scene.add.image(building.worldW / 2, building.worldH / 2, "tex-blueprint-bg");
  scene.add.image(building.worldW / 2, building.groundY + 40, "tex-ground");
}

export function renderStaticBodies(scene: Phaser.Scene, building: Building): Map<number, Phaser.GameObjects.Image> {
  const out = new Map<number, Phaser.GameObjects.Image>();
  for (const b of building.bodies) {
    const key = ensureChipTexture(scene, b.kind, b.w, b.h, b.reinforced);
    const img = scene.add.image(b.x, b.y, key);
    img.setDepth(b.kind === "floor" ? 2 : 1);
    out.set(b.id, img);
  }
  return out;
}

export function drawDashedRect(scene: Phaser.Scene, x: number, y: number, w: number, h: number, color: number): Phaser.GameObjects.Graphics {
  const g = scene.add.graphics({ x, y });
  const dash = 8;
  const gap = 5;
  const left = -w / 2;
  const top = -h / 2;
  g.lineStyle(2, color, 0.9);
  drawDashedLine(g, left, top, left + w, top, dash, gap);
  drawDashedLine(g, left + w, top, left + w, top + h, dash, gap);
  drawDashedLine(g, left + w, top + h, left, top + h, dash, gap);
  drawDashedLine(g, left, top + h, left, top, dash, gap);
  return g;
}

function drawDashedLine(g: Phaser.GameObjects.Graphics, x0: number, y0: number, x1: number, y1: number, dash: number, gap: number): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const nx = dx / len;
  const ny = dy / len;
  let d = 0;
  while (d < len) {
    const segLen = Math.min(dash, len - d);
    g.lineBetween(x0 + nx * d, y0 + ny * d, x0 + nx * (d + segLen), y0 + ny * (d + segLen));
    d += dash + gap;
  }
}

export function drawFootprintOutline(scene: Phaser.Scene, building: Building): Phaser.GameObjects.Graphics {
  const { footprint, groundY } = building;
  const g = drawDashedRect(scene, footprint.x, groundY - footprint.h / 2, footprint.w, footprint.h, COLORS.footprintDash);
  g.setDepth(5);
  return g;
}

export function pulse(scene: Phaser.Scene, target: Phaser.GameObjects.GameObject): void {
  scene.tweens.add({
    targets: target,
    alpha: { from: 0.4, to: 1 },
    duration: 900,
    yoyo: true,
    repeat: -1,
    ease: "Sine.easeInOut",
  });
}

/** camera pull-back: start zoomed toward the footprint, tween to a full fit */
export function pullBackCamera(scene: Phaser.Scene, building: Building, durationMs = 1400): void {
  const cam = scene.cameras.main;
  cam.setBounds(0, 0, building.worldW, building.worldH);
  cam.centerOn(building.footprint.x, building.groundY - building.footprint.h / 2);
  cam.setZoom(1.6);
  scene.tweens.add({
    targets: cam,
    zoom: 1,
    duration: durationMs,
    ease: "Cubic.easeOut",
    onUpdate: () => cam.centerOn(building.worldW / 2, building.worldH / 2 - 20),
  });
}
