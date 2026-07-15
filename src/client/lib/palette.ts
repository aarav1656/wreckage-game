/**
 * WRECKAGE — "demolition blueprint" palette (spec §12). Navy blueprint
 * background, cyan wireframe lines, paper-cutout debris chips.
 */
export const COLORS = {
  blueprintBg: 0x0a1f33,
  blueprintBgHi: 0x0f2c47,
  gridLine: 0x1f5c82,
  gridLineBright: 0x3fb6e0,
  cyan: 0x5fd4f0,
  cyanBright: 0x9fe8fb,
  ink: 0x061420,
  paper: 0xe8ecdd,
  paperShadow: 0xb9c2ab,
  chipFloor: 0xc7cdb8,
  chipColumn: 0x8fa0ac,
  chipReinforced: 0xd88b3f,
  footprintDash: 0x5fd4f0,
  plungerRed: 0xc0392b,
  plungerRedDark: 0x7a1f16,
  dust: 0xb7ad94,
  blastFlash: 0xffffff,
  hudPanel: 0x0d2436,
  hudPanelLine: 0x2c6f94,
  digitOn: 0x6fe0ff,
  digitOff: 0x123246,
} as const;

export function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}
