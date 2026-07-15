/**
 * WRECKAGE — replay scrub playback (spec §14): "linearly interpolates
 * between stored keyframes purely via tweening, no physics re-simulation on
 * playback, so a shared replay always renders identically for every viewer
 * regardless of device."
 */
import type { ReplayKeyframe } from "../../shared/types";

export interface BodyPose {
  x: number;
  y: number;
  angle: number;
}

export class ReplayPlayer {
  readonly durationMs: number;

  constructor(private readonly frames: ReplayKeyframe[]) {
    const last = frames[frames.length - 1];
    this.durationMs = last ? last.t : 0;
  }

  /** Linear-interpolated pose of every body at playback time `tMs`. */
  sampleAt(tMs: number): Map<number, BodyPose> {
    const clamped = Math.max(0, Math.min(this.durationMs, tMs));
    const out = new Map<number, BodyPose>();
    if (this.frames.length === 0) return out;
    if (this.frames.length === 1) {
      for (const b of this.frames[0]!.bodies) out.set(b.id, { x: b.x, y: b.y, angle: b.angle });
      return out;
    }

    let lo = 0;
    let hi = this.frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid]!.t <= clamped) lo = mid;
      else hi = mid;
    }
    const a = this.frames[lo]!;
    const b = this.frames[hi]!;
    const span = b.t - a.t;
    const t = span > 0 ? (clamped - a.t) / span : 0;

    const bMap = new Map(b.bodies.map((s) => [s.id, s]));
    for (const sa of a.bodies) {
      const sb = bMap.get(sa.id);
      if (!sb) {
        out.set(sa.id, { x: sa.x, y: sa.y, angle: sa.angle });
        continue;
      }
      out.set(sa.id, {
        x: sa.x + (sb.x - sa.x) * t,
        y: sa.y + (sb.y - sa.y) * t,
        angle: sa.angle + (sb.angle - sa.angle) * t,
      });
    }
    return out;
  }
}
