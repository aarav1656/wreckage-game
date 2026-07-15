/**
 * WRECKAGE — replay codec. CONTRACT FILE (spec §14). Packs a sequence of
 * keyframes into a compact, delta-encoded, quantized-int16, base64 payload
 * and back. Pure functions, no deps — runs identically in Devvit server and
 * browser.
 *
 * Encoding: frame 0 stores every body's ABSOLUTE quantized pose (dense
 * baseline, fixed order = Building.bodies order). Every later frame stores
 * ONLY the bodies whose pose changed since their own last recorded sample
 * (sparse "awake-only" delta), because a settled 200+-body building has
 * most bodies at rest for most of the capture window — this is what keeps
 * the payload under the ~15KB target even with 200+ bodies (spec §14),
 * where a naive dense-every-frame encoding would blow well past it.
 */
import type { Building, PackedReplay, ReplayKeyframe } from "./types";
import { ANGLE_QUANT, MAX_REPLAY_BYTES, MAX_REPLAY_KEYFRAMES, POSITION_QUANT, REPLAY_TICK_MS } from "./constants";

// ---- base64 <-> Int16Array (no Buffer: browser + workerd safe) ----

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function i16ToB64(arr: Int16Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64[b0 >> 2]! + B64[((b0 & 3) << 4) | (b1 >> 4)]!;
    out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)]! : "=";
    out += i + 2 < bytes.length ? B64[b2 & 63]! : "=";
  }
  return out;
}

export function b64ToI16(s: string): Int16Array {
  if (s.length === 0) return new Int16Array(0);
  let pad = 0;
  if (s.endsWith("==")) pad = 2;
  else if (s.endsWith("=")) pad = 1;
  const byteLen = (s.length / 4) * 3 - pad;
  const bytes = new Uint8Array(byteLen);
  let bi = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c0 = B64.indexOf(s[i]!);
    const c1 = B64.indexOf(s[i + 1]!);
    const c2 = s[i + 2] === "=" ? 0 : B64.indexOf(s[i + 2]!);
    const c3 = s[i + 3] === "=" ? 0 : B64.indexOf(s[i + 3]!);
    if (bi < byteLen) bytes[bi++] = (c0 << 2) | (c1 >> 4);
    if (bi < byteLen) bytes[bi++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (bi < byteLen) bytes[bi++] = ((c2 & 3) << 6) | c3;
  }
  if (byteLen % 2 !== 0) throw new Error("replayCodec: odd byte length");
  return new Int16Array(bytes.buffer);
}

// ---------------------------------------------------------------------------
// pack / unpack
// ---------------------------------------------------------------------------

export function packReplay(building: Building, framesIn: ReplayKeyframe[]): PackedReplay {
  const frames = framesIn.slice(0, MAX_REPLAY_KEYFRAMES);
  if (frames.length === 0) {
    throw new Error("replayCodec: cannot pack zero frames (frame0 baseline required)");
  }
  const bodyCount = building.bodies.length;
  const order = building.bodies.map((b) => b.id);

  const last = new Map<number, { x: number; y: number; angle: number }>();
  const x0 = new Int16Array(bodyCount);
  const y0 = new Int16Array(bodyCount);
  const a0 = new Int16Array(bodyCount);

  const frame0Map = new Map(frames[0]!.bodies.map((s) => [s.id, s]));
  order.forEach((id, i) => {
    const rest = building.bodies[i]!;
    const s = frame0Map.get(id) ?? { x: rest.x, y: rest.y, angle: 0 };
    x0[i] = Math.round(s.x * POSITION_QUANT);
    y0[i] = Math.round(s.y * POSITION_QUANT);
    a0[i] = Math.round(s.angle * ANGLE_QUANT);
    last.set(id, { x: s.x, y: s.y, angle: s.angle });
  });

  const idsOut: number[] = [];
  const dxOut: number[] = [];
  const dyOut: number[] = [];
  const daOut: number[] = [];
  const countsOut: number[] = [];

  for (let f = 1; f < frames.length; f++) {
    const frame = frames[f]!;
    let n = 0;
    for (const s of frame.bodies) {
      const prev = last.get(s.id);
      if (!prev) continue; // unknown id, ignore defensively
      const dx = Math.round((s.x - prev.x) * POSITION_QUANT);
      const dy = Math.round((s.y - prev.y) * POSITION_QUANT);
      const da = Math.round((s.angle - prev.angle) * ANGLE_QUANT);
      if (dx === 0 && dy === 0 && da === 0) continue; // truly static, skip
      idsOut.push(s.id);
      dxOut.push(dx);
      dyOut.push(dy);
      daOut.push(da);
      last.set(s.id, { x: s.x, y: s.y, angle: s.angle });
      n++;
    }
    countsOut.push(n);
  }

  return {
    v: 1,
    bodyCount,
    tickMs: REPLAY_TICK_MS,
    frameCount: frames.length,
    x0: i16ToB64(x0),
    y0: i16ToB64(y0),
    a0: i16ToB64(a0),
    counts: i16ToB64(Int16Array.from(countsOut)),
    ids: i16ToB64(Int16Array.from(idsOut)),
    dx: i16ToB64(Int16Array.from(dxOut)),
    dy: i16ToB64(Int16Array.from(dyOut)),
    da: i16ToB64(Int16Array.from(daOut)),
  };
}

/** Reconstructs FULL dense keyframes (every body present every frame, holding last known pose). */
export function unpackReplay(building: Building, p: PackedReplay): ReplayKeyframe[] {
  const order = building.bodies.map((b) => b.id);
  const x0 = b64ToI16(p.x0);
  const y0 = b64ToI16(p.y0);
  const a0 = b64ToI16(p.a0);
  const counts = b64ToI16(p.counts);
  const ids = b64ToI16(p.ids);
  const dx = b64ToI16(p.dx);
  const dy = b64ToI16(p.dy);
  const da = b64ToI16(p.da);

  const current = new Map<number, { x: number; y: number; angle: number }>();
  order.forEach((id, i) => {
    current.set(id, { x: x0[i]! / POSITION_QUANT, y: y0[i]! / POSITION_QUANT, angle: a0[i]! / ANGLE_QUANT });
  });

  const frames: ReplayKeyframe[] = [];
  frames.push({ t: 0, bodies: order.map((id) => ({ id, ...current.get(id)! })) });

  let cursor = 0;
  for (let f = 0; f < counts.length; f++) {
    const n = counts[f]!;
    for (let k = 0; k < n; k++, cursor++) {
      const id = ids[cursor]!;
      const prev = current.get(id);
      if (!prev) continue;
      current.set(id, {
        x: prev.x + dx[cursor]! / POSITION_QUANT,
        y: prev.y + dy[cursor]! / POSITION_QUANT,
        angle: prev.angle + da[cursor]! / ANGLE_QUANT,
      });
    }
    frames.push({ t: (f + 1) * p.tickMs, bodies: order.map((id) => ({ id, ...current.get(id)! })) });
  }

  return frames;
}

export function packedSize(p: PackedReplay): number {
  return p.x0.length + p.y0.length + p.a0.length + p.counts.length + p.ids.length + p.dx.length + p.dy.length + p.da.length;
}

/** Drops every other non-baseline frame, halving temporal resolution. */
export function thinFrames(frames: ReplayKeyframe[]): ReplayKeyframe[] {
  if (frames.length <= 2) return frames;
  const out: ReplayKeyframe[] = [frames[0]!];
  for (let i = 1; i < frames.length; i += 2) {
    const f = frames[i];
    if (f) out.push(f);
  }
  return out;
}

/** Packs and, if over the byte budget, progressively halves frame resolution until it fits. */
export function fitReplayToBudget(building: Building, framesIn: ReplayKeyframe[]): PackedReplay {
  let frames = framesIn;
  let packed = packReplay(building, frames);
  while (packedSize(packed) > MAX_REPLAY_BYTES && frames.length > 4) {
    frames = thinFrames(frames);
    packed = packReplay(building, frames);
  }
  return packed;
}
