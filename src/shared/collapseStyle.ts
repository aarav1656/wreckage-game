/**
 * WRECKAGE — collapse style titles for viral clips and share copy.
 * Pure client-side flavor only. Never affects server scoring contracts.
 */
import type { Charge } from "./types";

export type CollapseStyleId =
  | "SURGICAL_STRIKE"
  | "RAMPAGE"
  | "CONTROLLED_DEMOLITION"
  | "TOTAL_ANNIHILATION"
  | "SPAGHETTI_STRUCTURE";

export interface CollapseStyle {
  id: CollapseStyleId;
  title: string;
  /** CSS/Phaser hex color string for stamp UI */
  color: string;
  /** Phaser integer color */
  tint: number;
  tagline: string;
}

export interface CollapseStyleMetrics {
  accuracy: number;
  settleMs: number;
  charges: Charge[];
}

const STYLES: Record<CollapseStyleId, CollapseStyle> = {
  SURGICAL_STRIKE: {
    id: "SURGICAL_STRIKE",
    title: "SURGICAL STRIKE",
    color: "#5fd4f0",
    tint: 0x5fd4f0,
    tagline: "clean cuts, no waste",
  },
  RAMPAGE: {
    id: "RAMPAGE",
    title: "RAMPAGE",
    color: "#ff6b35",
    tint: 0xff6b35,
    tagline: "fast, chaotic, loud",
  },
  CONTROLLED_DEMOLITION: {
    id: "CONTROLLED_DEMOLITION",
    title: "CONTROLLED DEMOLITION",
    color: "#f0c14a",
    tint: 0xf0c14a,
    tagline: "textbook drop",
  },
  TOTAL_ANNIHILATION: {
    id: "TOTAL_ANNIHILATION",
    title: "TOTAL ANNIHILATION",
    color: "#ff4d6d",
    tint: 0xff4d6d,
    tagline: "nothing left standing",
  },
  SPAGHETTI_STRUCTURE: {
    id: "SPAGHETTI_STRUCTURE",
    title: "SPAGHETTI STRUCTURE",
    color: "#c39bd3",
    tint: 0xc39bd3,
    tagline: "architecture? optional",
  },
};

/** Mean pairwise distance between charges (0 if fewer than 2). */
export function chargeSpreadPx(charges: Charge[]): number {
  if (charges.length < 2) return 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < charges.length; i++) {
    for (let j = i + 1; j < charges.length; j++) {
      const a = charges[i]!;
      const b = charges[j]!;
      sum += Math.hypot(a.x - b.x, a.y - b.y);
      n += 1;
    }
  }
  return n > 0 ? sum / n : 0;
}

/**
 * Assign a named collapse style from accuracy, settle time, and placement spread.
 * Priority is intentionally clip-friendly: funny misses and god runs first.
 */
export function assignCollapseStyle(m: CollapseStyleMetrics): CollapseStyle {
  const acc = Math.max(0, Math.min(100, m.accuracy));
  const settle = Math.max(0, m.settleMs);
  const spread = chargeSpreadPx(m.charges);
  // ~140 charge radius: tight cluster under ~90, wide over ~160
  const tight = spread > 0 && spread < 95;
  const wide = spread >= 160 || m.charges.length <= 1;

  if (acc < 30) return STYLES.SPAGHETTI_STRUCTURE;
  if (acc >= 90) return STYLES.TOTAL_ANNIHILATION;
  if (acc >= 78 && tight) return STYLES.SURGICAL_STRIKE;
  if (acc >= 82 && settle >= 3500) return STYLES.SURGICAL_STRIKE;
  if (settle < 2400 && acc >= 40) return STYLES.RAMPAGE;
  if (wide && acc >= 55 && settle < 3200) return STYLES.RAMPAGE;
  if (acc >= 85) return STYLES.TOTAL_ANNIHILATION;
  if (acc >= 70 && !wide) return STYLES.CONTROLLED_DEMOLITION;
  if (acc >= 50) return STYLES.CONTROLLED_DEMOLITION;
  return STYLES.SPAGHETTI_STRUCTURE;
}

/** Viral clipboard / share comment line. */
export function viralShareLine(opts: {
  style: CollapseStyle;
  accuracy: number;
  rank: number;
  date?: string;
}): string {
  const rankBit = opts.rank > 0 ? `rank #${opts.rank} today` : "unranked today";
  const dateBit = opts.date ? ` · ${opts.date}` : "";
  const stars =
    opts.accuracy >= 75 ? "★★★" : opts.accuracy >= 50 ? "★★☆" : opts.accuracy >= 25 ? "★☆☆" : "☆☆☆";
  return `WRECKAGE: ${opts.style.title}. ${opts.accuracy}% ${stars}, ${rankBit}${dateBit}. Can you drop it cleaner?`;
}

export function allCollapseStyles(): CollapseStyle[] {
  return Object.values(STYLES);
}
