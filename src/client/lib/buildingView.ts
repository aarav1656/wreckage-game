/**
 * WRECKAGE — shared building rendering helpers, reused by BuildingReveal,
 * ChargePlacement, Collapse (initial pose) and Replay. Keeps the "demolition
 * blueprint" look (spec §12) consistent across every scene that draws the
 * structure. Rich art pack (art-bg / art-logo / art-pieces) sits under the
 * cyan grid; Matter chip textures stay procedural so body sizes match.
 */
import * as Phaser from "phaser";
import type { Building } from "../../shared/types";
import { ensureChipTexture } from "./textures";
import { COLORS } from "./palette";

export function renderBackdrop(scene: Phaser.Scene, building: Building): void {
  const cx = building.worldW / 2;
  const cy = building.worldH / 2;

  if (scene.textures.exists("art-bg")) {
    // Full-scene rich industrial backdrop, tinted so cyan grid stays readable
    const art = scene.add.image(cx, cy, "art-bg");
    art.setDisplaySize(building.worldW, building.worldH);
    art.setDepth(-3);
    art.setTint(0xb8d4e8);
    // Soft navy wash so chips/HUD contrast stays strong
    scene.add.rectangle(cx, cy, building.worldW, building.worldH, COLORS.blueprintBg, 0.38).setDepth(-2);
    // Cyan grid overlay (transparent bake)
    if (scene.textures.exists("tex-blueprint-grid")) {
      scene.add.image(cx, cy, "tex-blueprint-grid").setDepth(-1).setAlpha(0.85);
    } else {
      scene.add.image(cx, cy, "tex-blueprint-bg").setDepth(-1).setAlpha(0.4);
    }
  } else {
    scene.add.image(cx, cy, "tex-blueprint-bg").setDepth(-1);
  }

  scene.add.image(cx, building.groundY + 40, "tex-ground").setDepth(0);
}

/**
 * Logo watermark (bottom) + pieces-sheet HUD accents. Scroll-locked chrome
 * for BuildingReveal / ChargePlacement / Collapse.
 * art-pieces frames (3x3 @ 240): 0 slab, 1 beam, 2 C4, 3 reticle, 4 plunger,
 * 5 dust, 6 blast, 7 rubble, 8 mini-set.
 */
export function addArtChrome(scene: Phaser.Scene): void {
  const w = scene.scale.width;
  const h = scene.scale.height;

  if (scene.textures.exists("art-logo")) {
    scene.add
      .image(24, h - 24, "art-logo")
      .setDisplaySize(36, 36)
      .setAlpha(0.34)
      .setScrollFactor(0)
      .setDepth(40);
  }

  if (scene.textures.exists("art-pieces")) {
    // Blueprint panel strip: reticle + C4 + plunger as industrial HUD accent
    const panelX = w - 8;
    const panelY = 10;
    const size = 28;
    const gap = 4;
    const frames = [3, 2, 4]; // reticle, C4 charge, plunger
    const panelW = frames.length * size + (frames.length - 1) * gap + 8;
    const panelH = size + 8;
    const g = scene.add.graphics().setScrollFactor(0).setDepth(24);
    g.fillStyle(COLORS.hudPanel, 0.55);
    g.fillRect(panelX - panelW, panelY, panelW, panelH);
    g.lineStyle(1, COLORS.hudPanelLine, 0.7);
    g.strokeRect(panelX - panelW + 0.5, panelY + 0.5, panelW - 1, panelH - 1);

    frames.forEach((frame, i) => {
      scene.add
        .image(panelX - 4 - size / 2 - i * (size + gap), panelY + panelH / 2, "art-pieces", frame)
        .setDisplaySize(size, size)
        .setAlpha(0.88)
        .setScrollFactor(0)
        .setDepth(25);
    });
  }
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
