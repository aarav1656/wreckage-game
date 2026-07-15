/**
 * WRECKAGE — procedural SFX via Web Audio API. No asset downloads: every
 * hit is a short oscillator / noise burst so the collapse still feels
 * expensive inside a Devvit iframe with zero audio files.
 *
 * All public methods are safe no-ops until the first user gesture resumes
 * the AudioContext (mobile autoplay policy).
 */

type OscType = OscillatorType;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let rumbleNodes: { osc: OscillatorNode; gain: GainNode; lfo: OscillatorNode; lfoGain: GainNode } | null = null;
let unlocked = false;

function ensureCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.55;
    master.connect(ctx.destination);
  }
  return ctx;
}

/** Call from any pointer handler so iOS/Android allow audio. */
export function unlockSfx(): void {
  const c = ensureCtx();
  if (!c || !master) return;
  if (c.state === "suspended") {
    void c.resume().then(() => {
      unlocked = true;
    });
  } else {
    unlocked = true;
  }
  // tiny silent blip to fully open the graph on some WebKit builds
  if (unlocked) {
    const g = c.createGain();
    g.gain.value = 0.0001;
    g.connect(master);
    const o = c.createOscillator();
    o.frequency.value = 40;
    o.connect(g);
    o.start();
    o.stop(c.currentTime + 0.02);
  }
}

function now(): number {
  return ensureCtx()?.currentTime ?? 0;
}

function envGain(start: number, peak: number, attack: number, release: number): GainNode | null {
  const c = ensureCtx();
  if (!c || !master) return null;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), start + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, start + attack + release);
  g.connect(master);
  return g;
}

function tone(freq: number, type: OscType, peak: number, attack: number, release: number, when = now()): void {
  const c = ensureCtx();
  if (!c || !unlocked) return;
  const g = envGain(when, peak, attack, release);
  if (!g) return;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, when);
  o.connect(g);
  o.start(when);
  o.stop(when + attack + release + 0.02);
}

function noiseBurst(peak: number, attack: number, release: number, when = now(), bandHz = 800): void {
  const c = ensureCtx();
  if (!c || !unlocked || !master) return;
  const seconds = attack + release + 0.05;
  const sampleRate = c.sampleRate;
  const len = Math.max(1, Math.floor(sampleRate * seconds));
  const buffer = c.createBuffer(1, len, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

  const src = c.createBufferSource();
  src.buffer = buffer;

  const filter = c.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = bandHz;
  filter.Q.value = 0.7;

  const g = envGain(when, peak, attack, release);
  if (!g) return;
  src.connect(filter);
  filter.connect(g);
  src.start(when);
  src.stop(when + seconds);
}

/** Short UI tick when a charge reticle is placed. */
export function sfxChargePlace(): void {
  unlockSfx();
  const t = now();
  tone(880, "square", 0.12, 0.005, 0.06, t);
  tone(1320, "triangle", 0.08, 0.005, 0.05, t + 0.02);
}

/** Soft tick when a charge snaps into place after drag. */
export function sfxChargeSnap(): void {
  unlockSfx();
  tone(660, "triangle", 0.1, 0.004, 0.05);
}

/** Rising 3-2-1 countdown into detonation. */
export function sfxDetonateCountdown(): void {
  unlockSfx();
  const t = now();
  // three beeps climbing into a siren blip
  tone(420, "square", 0.14, 0.01, 0.1, t);
  tone(560, "square", 0.16, 0.01, 0.1, t + 0.18);
  tone(740, "square", 0.18, 0.01, 0.12, t + 0.36);
  tone(980, "sawtooth", 0.12, 0.02, 0.18, t + 0.52);
}

/** Heavy blast boom on charge detonation. */
export function sfxBlastBoom(): void {
  unlockSfx();
  const c = ensureCtx();
  if (!c || !unlocked || !master) return;
  const t = now();

  // sub thump
  const subG = envGain(t, 0.55, 0.01, 0.45);
  if (subG) {
    const sub = c.createOscillator();
    sub.type = "sine";
    sub.frequency.setValueAtTime(90, t);
    sub.frequency.exponentialRampToValueAtTime(35, t + 0.4);
    sub.connect(subG);
    sub.start(t);
    sub.stop(t + 0.5);
  }

  // mid body
  const midG = envGain(t, 0.28, 0.005, 0.28);
  if (midG) {
    const mid = c.createOscillator();
    mid.type = "triangle";
    mid.frequency.setValueAtTime(180, t);
    mid.frequency.exponentialRampToValueAtTime(50, t + 0.25);
    mid.connect(midG);
    mid.start(t);
    mid.stop(t + 0.32);
  }

  noiseBurst(0.4, 0.008, 0.35, t, 400);
  noiseBurst(0.18, 0.02, 0.5, t + 0.04, 1200);
}

/** Short impact spark click (throttled by caller). */
export function sfxImpactClick(intensity = 0.5): void {
  if (!unlocked) return;
  const t = now();
  const peak = 0.04 + intensity * 0.08;
  noiseBurst(peak, 0.002, 0.04, t, 2200 + intensity * 800);
  tone(1400 + intensity * 400, "square", peak * 0.4, 0.001, 0.03, t);
}

/** Start a low debris rumble loop; call stopDebrisRumble on settle. */
export function sfxStartDebrisRumble(): void {
  unlockSfx();
  const c = ensureCtx();
  if (!c || !unlocked || !master) return;
  sfxStopDebrisRumble();

  const gain = c.createGain();
  gain.gain.value = 0.0001;
  gain.connect(master);

  const osc = c.createOscillator();
  osc.type = "sawtooth";
  osc.frequency.value = 48;

  const filter = c.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 180;

  const lfo = c.createOscillator();
  lfo.type = "sine";
  lfo.frequency.value = 6.5;
  const lfoGain = c.createGain();
  lfoGain.gain.value = 0.04;
  lfo.connect(lfoGain);
  lfoGain.connect(gain.gain);

  osc.connect(filter);
  filter.connect(gain);
  osc.start();
  lfo.start();
  gain.gain.exponentialRampToValueAtTime(0.09, c.currentTime + 0.25);

  rumbleNodes = { osc, gain, lfo, lfoGain };
}

/** Fade out and stop the debris rumble. */
export function sfxStopDebrisRumble(): void {
  const c = ensureCtx();
  if (!rumbleNodes || !c) return;
  const { osc, gain, lfo } = rumbleNodes;
  const t = c.currentTime;
  try {
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.stop(t + 0.4);
    lfo.stop(t + 0.4);
  } catch {
    // already stopped
  }
  rumbleNodes = null;
}

/** Fanfare for high accuracy / top-10 finishes. */
export function sfxResultFanfare(tier: "great" | "top10" | "ok" = "ok"): void {
  unlockSfx();
  const t = now();
  if (tier === "ok") {
    tone(520, "triangle", 0.12, 0.01, 0.15, t);
    tone(660, "triangle", 0.1, 0.01, 0.18, t + 0.12);
    return;
  }
  if (tier === "great") {
    tone(523, "square", 0.14, 0.01, 0.12, t);
    tone(659, "square", 0.14, 0.01, 0.12, t + 0.1);
    tone(784, "triangle", 0.16, 0.01, 0.22, t + 0.2);
    tone(1046, "triangle", 0.12, 0.01, 0.28, t + 0.34);
    return;
  }
  // top10: bigger arpeggio + noise sparkle
  const notes = [523, 659, 784, 1046, 1318];
  notes.forEach((f, i) => {
    tone(f, i % 2 === 0 ? "square" : "triangle", 0.16, 0.008, 0.2, t + i * 0.08);
  });
  noiseBurst(0.12, 0.01, 0.2, t + 0.35, 3000);
}

/** Soft whoosh for camera punch / slow-mo hit. */
export function sfxSlowMoWhoosh(): void {
  if (!unlocked) return;
  const t = now();
  noiseBurst(0.15, 0.02, 0.25, t, 600);
  tone(220, "sine", 0.08, 0.01, 0.2, t);
}

/** Combo pop for chain-reaction floating text. */
export function sfxComboPop(): void {
  if (!unlocked) return;
  const t = now();
  tone(740, "square", 0.1, 0.005, 0.08, t);
  tone(990, "triangle", 0.1, 0.005, 0.1, t + 0.05);
}
