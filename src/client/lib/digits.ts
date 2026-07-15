/**
 * WRECKAGE — hand-rolled bitmap glyph set (spec §12): "custom hand-rolled
 * bitmap glyph set (SVG path-per-glyph...) instead of a system font, so
 * numbers read as part of the blueprint." We bake one texture per glyph
 * with the Phaser Graphics API (path-per-glyph, same technique as the
 * reference project's procedural atlases) — a seven-segment "engineering
 * readout" look for digits, plus hand-drawn shapes for the HUD punctuation
 * we actually need (%, :, -, /).
 */
import * as Phaser from "phaser";
import { COLORS } from "./palette";

const CELL_W = 15;
const CELL_H = 22;
const THICK = 3;

// seven-segment truth table: [a(top), b(top-right), c(bottom-right), d(bottom), e(bottom-left), f(top-left), g(mid)]
const SEG: Record<string, [number, number, number, number, number, number, number]> = {
  "0": [1, 1, 1, 1, 1, 1, 0],
  "1": [0, 1, 1, 0, 0, 0, 0],
  "2": [1, 1, 0, 1, 1, 0, 1],
  "3": [1, 1, 1, 1, 0, 0, 1],
  "4": [0, 1, 1, 0, 0, 1, 1],
  "5": [1, 0, 1, 1, 0, 1, 1],
  "6": [1, 0, 1, 1, 1, 1, 1],
  "7": [1, 1, 1, 0, 0, 0, 0],
  "8": [1, 1, 1, 1, 1, 1, 1],
  "9": [1, 1, 1, 1, 0, 1, 1],
};

const DIGIT_GLYPH_CHARS = Object.keys(SEG);
const EXTRA_GLYPH_CHARS = ["%", ":", "-", "/", "?", " "];

function drawSegments(g: Phaser.GameObjects.Graphics, segs: readonly number[], on: number, off: number): void {
  const w = CELL_W - 4;
  const h = CELL_H - 2;
  const x0 = 2;
  const y0 = 1;
  const midY = y0 + h / 2;
  const bar = (x: number, y: number, len: number, vertical: boolean, litOn: boolean): void => {
    g.fillStyle(litOn ? on : off, litOn ? 1 : 0.28);
    if (vertical) g.fillRoundedRect(x - THICK / 2, y, THICK, len, THICK / 2);
    else g.fillRoundedRect(x, y - THICK / 2, len, THICK, THICK / 2);
  };
  bar(x0, y0, w, false, !!segs[0]); // a: top
  bar(x0 + w, y0, h / 2, true, !!segs[1]); // b: top-right
  bar(x0 + w, midY, h / 2, true, !!segs[2]); // c: bottom-right
  bar(x0, y0 + h, w, false, !!segs[3]); // d: bottom
  bar(x0, midY, h / 2, true, !!segs[4]); // e: bottom-left
  bar(x0, y0, h / 2, true, !!segs[5]); // f: top-left
  bar(x0, midY, w, false, !!segs[6]); // g: middle
}

function bake(scene: Phaser.Scene, key: string, draw: (g: Phaser.GameObjects.Graphics) => void): void {
  if (scene.textures.exists(key)) return;
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  draw(g);
  g.generateTexture(key, CELL_W, CELL_H);
  g.destroy();
}

export function glyphKey(ch: string): string {
  return `glyph-${ch === " " ? "space" : ch}`;
}

export function buildDigitAtlas(scene: Phaser.Scene): void {
  for (const ch of DIGIT_GLYPH_CHARS) {
    bake(scene, glyphKey(ch), (g) => drawSegments(g, SEG[ch]!, COLORS.digitOn, COLORS.digitOff));
  }
  for (const ch of EXTRA_GLYPH_CHARS) {
    bake(scene, glyphKey(ch), (g) => {
      const cx = CELL_W / 2;
      const cy = CELL_H / 2;
      g.fillStyle(COLORS.digitOn, 1);
      if (ch === "%") {
        g.fillCircle(cx - 3.5, cy - 5, 2);
        g.fillCircle(cx + 3.5, cy + 5, 2);
        g.lineStyle(2, COLORS.digitOn, 1);
        g.lineBetween(cx - 5, cy + 7, cx + 5, cy - 7);
      } else if (ch === ":") {
        g.fillRect(cx - 1.5, cy - 6, 3, 3);
        g.fillRect(cx - 1.5, cy + 3, 3, 3);
      } else if (ch === "-") {
        g.fillRoundedRect(cx - 5, cy - 1.5, 10, 3, 1.5);
      } else if (ch === "/") {
        g.lineStyle(3, COLORS.digitOn, 1);
        g.lineBetween(cx - 5, cy + 8, cx + 5, cy - 8);
      } else if (ch === "?") {
        g.fillCircle(cx, cy + 6, 1.6);
        g.lineStyle(2.4, COLORS.digitOn, 1);
        g.beginPath();
        g.arc(cx, cy - 3, 4, Phaser.Math.DegToRad(-160), Phaser.Math.DegToRad(90), false);
        g.strokePath();
        g.lineBetween(cx, cy + 1, cx, cy + 3);
      }
      // " " intentionally blank
    });
  }
}

/** A small live "blueprint readout" number/label made of the hand-rolled glyphs. */
export class DigitReadout extends Phaser.GameObjects.Container {
  private glyphSpacing: number;
  private glyphScale: number;

  constructor(scene: Phaser.Scene, x: number, y: number, text: string, scale = 1.4) {
    super(scene, x, y);
    this.glyphScale = scale;
    this.glyphSpacing = CELL_W * scale * 0.72;
    scene.add.existing(this);
    this.setText(text);
  }

  setText(text: string): void {
    this.removeAll(true);
    let cursor = 0;
    for (const raw of text) {
      const known = raw in SEG || EXTRA_GLYPH_CHARS.includes(raw);
      const ch = known ? raw : " ";
      const img = this.scene.add.image(cursor, 0, glyphKey(ch));
      img.setOrigin(0, 0.5);
      img.setScale(this.glyphScale);
      this.add(img);
      cursor += this.glyphSpacing;
    }
  }
}
