/**
 * WRECKAGE — procedural "demolition blueprint" texture atlas (spec §12).
 * Everything is drawn with the Phaser Graphics API and baked to textures
 * once at Boot: no downloaded assets, no emoji glyphs. Building chips are
 * flat-shaded low-poly rectangles with dotted engineering-annotation ticks;
 * debris chips get a hard drop shadow (paper-cutout look, not photoreal
 * rubble); HUD reads as a control panel (skeuomorphic plunger, blueprint
 * targeting reticles).
 */
import * as Phaser from "phaser";
import { COLORS, mix } from "./palette";

type G = Phaser.GameObjects.Graphics;

function bake(scene: Phaser.Scene, key: string, w: number, h: number, draw: (g: G) => void): void {
  if (scene.textures.exists(key)) return;
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  draw(g);
  g.generateTexture(key, Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
  g.destroy();
}

function paperChip(g: G, w: number, h: number, base: number, reinforced: boolean): void {
  const shadowOffset = 2;
  // hard drop shadow (paper cutout, not photoreal rubble)
  g.fillStyle(COLORS.ink, 0.45);
  g.fillRect(shadowOffset, shadowOffset, w - shadowOffset, h - shadowOffset);
  // flat-shaded face
  g.fillStyle(base, 1);
  g.fillRect(0, 0, w - shadowOffset, h - shadowOffset);
  // top-edge highlight (low-poly cue, not gradient)
  g.fillStyle(mix(base, 0xffffff, 0.35), 0.7);
  g.fillRect(0, 0, w - shadowOffset, Math.max(1, (h - shadowOffset) * 0.22));
  // ink outline
  g.lineStyle(1, COLORS.ink, 0.9);
  g.strokeRect(0.5, 0.5, w - shadowOffset - 1, h - shadowOffset - 1);
  if (reinforced) {
    // engineering cross-hatch tell for reinforced members
    g.lineStyle(1, mix(base, COLORS.ink, 0.5), 0.7);
    const step = 5;
    for (let x = -h; x < w; x += step) {
      g.lineBetween(x, h - shadowOffset, x + h, 0);
    }
  }
}

export function chipTextureKey(kind: "floor" | "column", reinforced: boolean): string {
  return `chip-${kind}${reinforced ? "-r" : ""}`;
}

/** Bakes one reusable chip texture per (kind, reinforced) pair at the given size. */
export function ensureChipTexture(scene: Phaser.Scene, kind: "floor" | "column", w: number, h: number, reinforced: boolean): string {
  const key = `${chipTextureKey(kind, reinforced)}-${Math.round(w)}x${Math.round(h)}`;
  bake(scene, key, w, h, (g) => {
    const base = kind === "floor" ? COLORS.chipFloor : reinforced ? COLORS.chipReinforced : COLORS.chipColumn;
    paperChip(g, w, h, base, reinforced);
  });
  return key;
}

export function buildTextures(scene: Phaser.Scene): void {
  // ---- solid navy blueprint (fallback when art-bg is missing) ----
  bake(scene, "tex-blueprint-bg", 400, 760, (g) => {
    g.fillStyle(COLORS.blueprintBg, 1);
    g.fillRect(0, 0, 400, 760);
    g.fillStyle(COLORS.blueprintBgHi, 0.35);
    g.fillRect(0, 0, 400, 380);
    g.lineStyle(1, COLORS.gridLine, 0.35);
    for (let x = 0; x <= 400; x += 20) g.lineBetween(x, 0, x, 760);
    for (let y = 0; y <= 760; y += 20) g.lineBetween(0, y, 400, y);
    g.lineStyle(1, COLORS.gridLineBright, 0.18);
    for (let x = 0; x <= 400; x += 100) g.lineBetween(x, 0, x, 760);
    for (let y = 0; y <= 760; y += 100) g.lineBetween(0, y, 400, y);
  });

  // ---- transparent cyan grid only (overlays rich art-bg) ----
  bake(scene, "tex-blueprint-grid", 400, 760, (g) => {
    g.lineStyle(1, COLORS.gridLine, 0.45);
    for (let x = 0; x <= 400; x += 20) g.lineBetween(x, 0, x, 760);
    for (let y = 0; y <= 760; y += 20) g.lineBetween(0, y, 400, y);
    g.lineStyle(1, COLORS.gridLineBright, 0.28);
    for (let x = 0; x <= 400; x += 100) g.lineBetween(x, 0, x, 760);
    for (let y = 0; y <= 760; y += 100) g.lineBetween(0, y, 400, y);
  });

  // ---- ground / ground hatch (blueprint cross-section fill) ----
  bake(scene, "tex-ground", 400, 80, (g) => {
    g.fillStyle(mix(COLORS.blueprintBg, COLORS.ink, 0.3), 1);
    g.fillRect(0, 0, 400, 80);
    g.lineStyle(1, COLORS.gridLine, 0.6);
    for (let x = -80; x < 400 + 80; x += 14) g.lineBetween(x, 0, x + 40, 80);
    g.lineStyle(2, COLORS.cyan, 0.8);
    g.lineBetween(0, 1, 400, 1);
  });

  // ---- charge marker: blueprint targeting reticle ----
  bake(scene, "tex-reticle", 44, 44, (g) => {
    const c = 22;
    g.lineStyle(2, COLORS.cyanBright, 0.95);
    g.strokeCircle(c, c, 18);
    g.strokeCircle(c, c, 10);
    g.lineStyle(1, COLORS.cyanBright, 0.7);
    g.lineBetween(c, 2, c, 10);
    g.lineBetween(c, 34, c, 42);
    g.lineBetween(2, c, 10, c);
    g.lineBetween(34, c, 42, c);
    g.fillStyle(COLORS.plungerRed, 1);
    g.fillCircle(c, c, 4);
  });

  // ---- footprint dashed outline tick (drawn tiled by the scene) ----
  bake(scene, "tex-tick", 6, 2, (g) => {
    g.fillStyle(COLORS.footprintDash, 1);
    g.fillRect(0, 0, 6, 2);
  });

  // ---- debris dust particle ----
  bake(scene, "tex-dust", 6, 6, (g) => {
    g.fillStyle(COLORS.dust, 1);
    g.fillRect(0, 0, 6, 6);
  });

  // ---- blast flash sprite ----
  bake(scene, "tex-flash", 64, 64, (g) => {
    const c = 32;
    for (let r = 32; r > 0; r -= 2) {
      const t = r / 32;
      g.fillStyle(COLORS.blastFlash, 0.9 * (1 - t) + 0.05);
      g.fillCircle(c, c, r);
    }
  });

  // ---- spark particle (chip debris "sparkle" on impact) ----
  bake(scene, "tex-spark", 6, 6, (g) => {
    g.fillStyle(COLORS.cyanBright, 1);
    g.fillCircle(3, 3, 2.4);
  });

  // ---- HUD control panel plate ----
  bake(scene, "tex-hud-plate", 400, 90, (g) => {
    g.fillStyle(COLORS.hudPanel, 0.92);
    g.fillRect(0, 0, 400, 90);
    g.lineStyle(2, COLORS.hudPanelLine, 0.8);
    g.lineBetween(0, 1, 400, 1);
    g.fillStyle(COLORS.hudPanelLine, 0.15);
    for (let x = 8; x < 400; x += 16) g.fillRect(x, 4, 1, 6);
  });

  // ---- plunger button (skeuomorphic "Detonate" control) ----
  bake(scene, "tex-plunger-idle", 96, 96, (g) => {
    const c = 48;
    g.fillStyle(mix(COLORS.plungerRedDark, COLORS.ink, 0.3), 1);
    g.fillCircle(c, c, 42);
    g.fillStyle(COLORS.plungerRed, 1);
    g.fillCircle(c, c - 2, 38);
    g.fillStyle(mix(COLORS.plungerRed, 0xffffff, 0.35), 0.6);
    g.fillCircle(c - 8, c - 12, 16);
    g.lineStyle(2, COLORS.ink, 0.8);
    g.strokeCircle(c, c - 2, 38);
    g.lineStyle(2, mix(COLORS.plungerRedDark, 0xffffff, 0.2), 0.9);
    g.strokeCircle(c, c - 2, 26);
  });
  bake(scene, "tex-plunger-down", 96, 96, (g) => {
    const c = 48;
    g.fillStyle(mix(COLORS.plungerRedDark, COLORS.ink, 0.5), 1);
    g.fillCircle(c, c, 42);
    g.fillStyle(mix(COLORS.plungerRed, COLORS.ink, 0.25), 1);
    g.fillCircle(c, c + 1, 36);
    g.lineStyle(2, COLORS.ink, 0.9);
    g.strokeCircle(c, c + 1, 36);
  });

  // ---- letterbox bar (cinematic framing, spec §13) ----
  bake(scene, "tex-letterbox", 400, 60, (g) => {
    g.fillStyle(COLORS.ink, 1);
    g.fillRect(0, 0, 400, 60);
  });

  // ---- silhouette fill for the teaser panel ----
  bake(scene, "tex-silhouette-fill", 4, 4, (g) => {
    g.fillStyle(COLORS.cyan, 0.14);
    g.fillRect(0, 0, 4, 4);
  });

  // ---- paper confetti chip (collapse spectacle) ----
  bake(scene, "tex-confetti", 8, 5, (g) => {
    g.fillStyle(COLORS.paper, 1);
    g.fillRect(0, 0, 8, 5);
    g.fillStyle(COLORS.cyanBright, 0.9);
    g.fillRect(0, 0, 8, 1);
    g.lineStyle(1, COLORS.ink, 0.5);
    g.strokeRect(0.5, 0.5, 7, 4);
  });

  // ---- orange heat spark for danger zone / impact ----
  bake(scene, "tex-heat", 8, 8, (g) => {
    g.fillStyle(COLORS.plungerRed, 1);
    g.fillCircle(4, 4, 3.5);
    g.fillStyle(0xffb347, 0.9);
    g.fillCircle(4, 4, 1.8);
  });

  // ---- speed-line streak (horizontal blur dash for chaos) ----
  bake(scene, "tex-speedline", 48, 2, (g) => {
    g.fillStyle(0xffffff, 1);
    g.fillRect(0, 0, 48, 2);
  });

  // ---- soft radial vignette soft-pixel (tiled/scaled as overlay) ----
  bake(scene, "tex-vignette", 64, 64, (g) => {
    const c = 32;
    for (let r = 32; r > 12; r -= 2) {
      const t = (r - 12) / 20;
      g.fillStyle(COLORS.ink, 0.08 * t);
      g.fillCircle(c, c, r);
    }
  });

  // ---- blast radius ring (1px ring, scaled to CHARGE_RADIUS*2) ----
  bake(scene, "tex-radius-ring", 128, 128, (g) => {
    const c = 64;
    g.lineStyle(2, COLORS.plungerRed, 0.85);
    g.strokeCircle(c, c, 60);
    g.lineStyle(1, 0xffb347, 0.55);
    g.strokeCircle(c, c, 52);
  });
}
