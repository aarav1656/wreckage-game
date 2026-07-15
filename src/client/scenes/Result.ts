/**
 * WRECKAGE — Result scene (spec §3, §14, §15): accuracy count-up, rank pop,
 * collapse style stamp, hero-moment replay tease, viral share/brag CTA,
 * dramatic tomorrow silhouette teaser.
 */
import * as Phaser from "phaser";
import type { Building, ReplayKeyframe } from "../../shared/types";
import { unpackReplay } from "../../shared/replayCodec";
import {
  assignCollapseStyle,
  viralShareLine,
  type CollapseStyle,
} from "../../shared/collapseStyle";
import {
  coachingTip,
  demolitionPoints,
  missionsCleared,
  nextMission,
  starGlyphs,
  starsFromAccuracy,
  stylePointBonus,
  DAILY_MISSIONS,
} from "../../shared/rewards";
import { ReplayPlayer } from "../lib/replayPlayer";
import { renderBackdrop, drawFootprintOutline } from "../lib/buildingView";
import { ensureChipTexture } from "../lib/textures";
import { DigitReadout } from "../lib/digits";
import { COLORS } from "../lib/palette";
import { api } from "../lib/net";
import { store } from "../lib/store";
import { toast } from "../lib/ui";
import { sfxResultFanfare, unlockSfx } from "../lib/sfx";
import { crestChipHtml, friendChallengeHtml, wireFriendChallenge } from "../lib/crestUi";

export type ResultData = {
  fromHistory: boolean;
};

const HERO_WINDOW_MS = 1500;
const HERO_PLAYBACK_RATE = 1.75;

export class Result extends Phaser.Scene {
  private building!: Building;
  private player!: ReplayPlayer;
  private sprites = new Map<number, Phaser.GameObjects.Image>();
  private playheadMs = 0;
  private playing = true;
  private scrubbing = false;
  private scrubTrackX = 0;
  private scrubTrackW = 0;
  private scrubHandle!: Phaser.GameObjects.Arc;
  private scrubFill!: Phaser.GameObjects.Rectangle;
  private style!: CollapseStyle;
  private heroMode = false;
  private heroEndMs = 0;
  private heroStartMs = 0;
  private letterboxTop!: Phaser.GameObjects.Rectangle;
  private letterboxBottom!: Phaser.GameObjects.Rectangle;
  private watchAgainBtn!: Phaser.GameObjects.Text;
  private socialHost: HTMLElement | null = null;

  constructor() {
    super("Result");
  }

  async create(data: ResultData): Promise<void> {
    this.cleanupSocialDom();
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.cleanupSocialDom());
    this.events.once(Phaser.Scenes.Events.DESTROY, () => this.cleanupSocialDom());

    this.sprites.clear();
    this.playheadMs = 0;
    this.playing = true;
    this.heroMode = false;
    this.scrubbing = false;

    let accuracy: number;
    let rank: number;
    let keyframes: ReplayKeyframe[] = [];

    if (data.fromHistory) {
      const init = store.init ?? (await this.safeInit());
      if (!init) {
        toast("Could not reach the server. Try again from the leaderboard.");
        this.scene.start("Leaderboard", {});
        return;
      }
      try {
        const res = await api.replay(init.date, init.username);
        this.building = res.building;
        keyframes = unpackReplay(res.building, res.replay);
        accuracy = res.accuracy;
        rank = init.myRank ?? 0;
      } catch (err) {
        console.error("[Result] fetching history replay failed:", err);
        toast("Could not load today's replay.");
        this.building = init.building;
        accuracy = init.myAccuracy ?? 0;
        rank = init.myRank ?? 0;
      }
    } else {
      const init = store.init ?? (await this.safeInit());
      if (!init) {
        toast("Could not reach the server. Try again from the leaderboard.");
        this.scene.start("Leaderboard", {});
        return;
      }
      this.building = init.building;
      keyframes = store.lastKeyframes;
      // Prefer this-run accuracy for the hero number; best-of-day is labeled separately.
      const lr = store.lastResult;
      accuracy = lr?.runAccuracy ?? lr?.accuracy ?? init.myAccuracy ?? 0;
      rank = lr?.rank ?? init.myRank ?? 0;
    }

    this.style =
      store.lastCollapseStyle ??
      assignCollapseStyle({
        accuracy,
        settleMs: store.lastSettleMs || 3500,
        charges: store.charges,
      });
    store.lastCollapseStyle = this.style;

    this.player = new ReplayPlayer(keyframes.length > 0 ? keyframes : this.fallbackFrames());

    renderBackdrop(this, this.building);
    drawFootprintOutline(this, this.building);
    for (const b of this.building.bodies) {
      const key = ensureChipTexture(this, b.kind, b.w, b.h, b.reinforced);
      const img = this.add.image(b.x, b.y, key).setDepth(b.kind === "floor" ? 2 : 1);
      this.sprites.set(b.id, img);
    }
    this.fitCamera();
    this.buildLetterbox();

    this.input.once("pointerdown", () => unlockSfx());
    this.buildHud(accuracy, rank);
    this.mountSocialDom(accuracy);
    this.buildScrubBar();
    this.buildTeaserPanel();
    this.startHeroMoment();
  }

  private cleanupSocialDom(): void {
    if (this.socialHost) {
      this.socialHost.remove();
      this.socialHost = null;
    }
    document.getElementById("result-social")?.remove();
  }

  /** Crest chip + friend dare form over the Phaser canvas (real username input). */
  private mountSocialDom(accuracy: number): void {
    const init = store.init;
    if (!init) return;

    const host = document.createElement("div");
    host.id = "result-social";
    host.className = "result-social";

    const crest = init.crest;
    const crestBlock = crest ? crestChipHtml(crest) : "";
    host.innerHTML = `
      ${crestBlock}
      <div class="result-dare">
        <div class="result-dare-title">CHALLENGE A FRIEND</div>
        ${friendChallengeHtml("their_username", "DARE")}
      </div>
    `;
    document.body.appendChild(host);
    this.socialHost = host;

    const acc = Math.round(accuracy);
    wireFriendChallenge(host, {
      game: "WRECKAGE",
      challenger: init.username,
      useServer: true,
      hookFor: (target) =>
        `I dropped today's tower at ${acc}%. Can you beat me, u/${target}?`,
      onResolved: (target, _text, posted) => {
        try {
          localStorage.setItem("wreckage_beat_user", target);
        } catch {
          /* ignore */
        }
        store.beatUsername = target;
        toast(
          posted
            ? "Dare posted. Your friend can open with real ghost rings."
            : "Dare copied. They will see your charge ghost when they play."
        );
      },
    });
  }

  private async safeInit() {
    try {
      const init = await api.init();
      store.init = init;
      return init;
    } catch (err) {
      console.error("[Result] safeInit refresh failed:", err);
      return undefined;
    }
  }

  private fallbackFrames(): ReplayKeyframe[] {
    return [{ t: 0, bodies: this.building.bodies.map((b) => ({ id: b.id, x: b.x, y: b.y, angle: 0 })) }];
  }

  private fitCamera(): void {
    const cam = this.cameras.main;
    cam.setBounds(0, 0, this.building.worldW, this.building.worldH);
    cam.centerOn(this.building.worldW / 2, this.building.worldH / 2 - 20);
  }

  private buildLetterbox(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const barH = 38;
    this.letterboxTop = this.add
      .rectangle(w / 2, barH / 2, w + 4, barH, 0x000000, 0)
      .setScrollFactor(0)
      .setDepth(70);
    this.letterboxBottom = this.add
      .rectangle(w / 2, h - barH / 2, w + 4, barH, 0x000000, 0)
      .setScrollFactor(0)
      .setDepth(70);
  }

  private setLetterbox(alpha: number, animate = true): void {
    if (animate) {
      this.tweens.add({
        targets: [this.letterboxTop, this.letterboxBottom],
        alpha,
        duration: 220,
        ease: "Sine.easeOut",
      });
    } else {
      this.letterboxTop.setAlpha(alpha);
      this.letterboxBottom.setAlpha(alpha);
    }
  }

  /**
   * Auto-play a ~1.5s "hero moment" (middle collapse slice, sped up) with
   * cinematic letterbox. Ends into normal scrub playback paused at end.
   */
  private startHeroMoment(): void {
    const dur = this.player.durationMs;
    if (dur < 400) {
      this.heroMode = false;
      this.playing = true;
      this.playheadMs = 0;
      this.setLetterbox(0, false);
      return;
    }

    // Prefer middle of the violent window; fallback to early blast
    const window = Math.min(HERO_WINDOW_MS * HERO_PLAYBACK_RATE, dur * 0.55);
    const mid = dur * 0.38;
    this.heroStartMs = Phaser.Math.Clamp(mid - window * 0.35, 0, Math.max(0, dur - window));
    this.heroEndMs = Math.min(dur, this.heroStartMs + window);
    this.playheadMs = this.heroStartMs;
    this.heroMode = true;
    this.playing = true;
    this.setLetterbox(0.92, true);

    const heroLabel = this.add
      .text(this.scale.width / 2, 22, "HERO MOMENT", {
        fontSize: "11px",
        color: "#f0c14a",
        fontFamily: "monospace",
        fontStyle: "bold",
        backgroundColor: "#1a1200",
        padding: { x: 8, y: 3 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(72)
      .setAlpha(0);
    this.tweens.add({ targets: heroLabel, alpha: 1, duration: 180 });
    this.time.delayedCall(HERO_WINDOW_MS + 200, () => {
      this.tweens.add({
        targets: heroLabel,
        alpha: 0,
        duration: 200,
        onComplete: () => heroLabel.destroy(),
      });
    });
  }

  private endHeroMoment(): void {
    if (!this.heroMode) return;
    this.heroMode = false;
    this.playing = false;
    this.playheadMs = this.player.durationMs;
    this.setLetterbox(0, true);
    this.applyPlayhead();
  }

  private isPersonalBest(accuracy: number): boolean {
    const init = store.init;
    const serverBest = store.lastResult?.bestAccuracyEver ?? init?.bestAccuracyEver ?? 0;
    const prevBest = init?.myAccuracy ?? 0;
    if (store.lastResult && accuracy > 0 && accuracy >= serverBest) return true;
    if (store.lastResult && accuracy > prevBest && accuracy > 0) return true;
    return false;
  }

  private buildHud(accuracy: number, rank: number): void {
    const w = this.scale.width;
    const lr = store.lastResult;
    const bestToday = lr?.accuracy ?? accuracy;
    const runAcc = Math.round(lr?.runAccuracy ?? accuracy);
    const displayAcc = Math.round(accuracy);
    const stars = starsFromAccuracy(runAcc);
    const pts = demolitionPoints({
      accuracy: runAcc,
      stars,
      styleBonus: stylePointBonus(this.style.id),
      improvedBest: !!lr?.improved,
    });
    const cleared = missionsCleared(Math.max(runAcc, bestToday));
    const next = nextMission(Math.max(runAcc, bestToday));
    const tip = coachingTip({ accuracy: runAcc, styleId: this.style.id });
    const isBest = this.isPersonalBest(runAcc) || !!lr?.improved;
    const isTop10 = rank > 0 && rank <= 10;
    const localOnly = !!lr?.localOnly;

    this.add.image(w / 2, 52, "tex-hud-plate").setScrollFactor(0).setDepth(60).setDisplaySize(w, 108);

    this.add
      .text(20, 10, "THIS RUN", { fontSize: "9px", color: "#6a8fa6", fontFamily: "monospace" })
      .setScrollFactor(0)
      .setDepth(61);
    const accReadout = new DigitReadout(this, 20, 28, "0%", 1.55).setScrollFactor(0).setDepth(61);
    const countDur = Math.min(1400, 400 + displayAcc * 12);
    this.tweens.addCounter({
      from: 0,
      to: displayAcc,
      duration: countDur,
      ease: "Cubic.easeOut",
      onUpdate: (tw) => {
        const v = Math.round(tw.getValue() ?? 0);
        accReadout.setText(`${v}%`);
      },
      onComplete: () => {
        this.tweens.add({ targets: accReadout, scale: 1.1, duration: 110, yoyo: true, ease: "Back.out" });
        this.cameras.main.shake(50, 0.004);
      },
    });

    // Stars + points: the actual "reward" players look for
    const starsText = this.add
      .text(w / 2, 22, starGlyphs(0), {
        fontSize: "20px",
        color: "#f0c14a",
        fontFamily: "monospace",
        fontStyle: "bold",
      })
      .setOrigin(0.5, 0)
      .setScrollFactor(0)
      .setDepth(62)
      .setAlpha(0);
    this.tweens.add({
      targets: starsText,
      alpha: 1,
      duration: 280,
      delay: 320,
      onStart: () => starsText.setText(starGlyphs(stars)),
    });

    const ptsLabel = this.add
      .text(w / 2, 48, "0 PTS", {
        fontSize: "16px",
        color: "#5fd4f0",
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: "#061420",
        strokeThickness: 3,
      })
      .setOrigin(0.5, 0)
      .setScrollFactor(0)
      .setDepth(62);
    this.tweens.addCounter({
      from: 0,
      to: pts,
      duration: countDur + 200,
      ease: "Cubic.easeOut",
      onUpdate: (tw) => {
        const v = Math.round(tw.getValue() ?? 0);
        ptsLabel.setText(`${v} PTS`);
      },
    });

    this.add
      .text(w - 18, 10, "RANK", { fontSize: "9px", color: "#6a8fa6", fontFamily: "monospace" })
      .setOrigin(1, 0)
      .setScrollFactor(0)
      .setDepth(61);
    const rankStr = rank > 0 ? `#${rank}` : localOnly ? "…" : "-";
    this.add
      .text(w - 18, 28, rankStr, {
        fontSize: "22px",
        color: "#9fe8fb",
        fontFamily: "monospace",
        fontStyle: "bold",
      })
      .setOrigin(1, 0)
      .setScrollFactor(0)
      .setDepth(61);

    // Best-of-day line when practice improved or differed
    if (bestToday !== runAcc || (lr?.previousBest != null && lr.previousBest > 0)) {
      const bestLine =
        bestToday > runAcc
          ? `BEST TODAY ${bestToday}%  ·  this run ${runAcc}%`
          : lr?.improved
            ? `NEW BEST TODAY ${bestToday}%`
            : `BEST TODAY ${bestToday}%`;
      this.add
        .text(w / 2, 72, bestLine, {
          fontSize: "10px",
          color: lr?.improved ? "#f0c14a" : "#6fe0ff",
          fontFamily: "monospace",
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(61);
    }

    // Style stamp
    const styleY = 92;
    this.add
      .text(w / 2, styleY, this.style.title, {
        fontSize: this.style.title.length > 18 ? "12px" : "14px",
        color: this.style.color,
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: "#061420",
        strokeThickness: 4,
        backgroundColor: "#0a1f33cc",
        padding: { x: 10, y: 3 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(63)
      .setAngle(-4);

    // Daily mission levels (the missing "levels" layer)
    let missionY = 112;
    this.add
      .text(w / 2, missionY, "TODAY'S LEVELS", {
        fontSize: "9px",
        color: "#6a8fa6",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(61);
    missionY += 14;
    for (const m of DAILY_MISSIONS) {
      const done = cleared.some((c) => c.id === m.id);
      const line = `${done ? "✓" : "○"}  ${m.label}  ${m.threshold}%+`;
      this.add
        .text(w / 2, missionY, line, {
          fontSize: "11px",
          color: done ? "#3dce7a" : "#6a8fa6",
          fontFamily: "monospace",
          fontStyle: done ? "bold" : "normal",
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(61);
      missionY += 15;
    }

    if (next) {
      this.add
        .text(w / 2, missionY + 2, `Next: ${next.label} (${next.threshold}%+)`, {
          fontSize: "10px",
          color: "#ffb347",
          fontFamily: "monospace",
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(61);
      missionY += 16;
    }

    // Coaching tip (always give a path forward)
    const tipText = this.add
      .text(w / 2, missionY + 6, tip, {
        fontSize: "10px",
        color: "#c7cdb8",
        fontFamily: "monospace",
        align: "center",
        wordWrap: { width: w - 36 },
      })
      .setOrigin(0.5, 0)
      .setScrollFactor(0)
      .setDepth(61);
    missionY = tipText.y + tipText.height + 10;

    this.time.delayedCall(Math.min(900, countDur * 0.7), () => {
      unlockSfx();
      if (stars >= 3 || isTop10) sfxResultFanfare("top10");
      else if (stars >= 2 || isBest) sfxResultFanfare("great");
      else sfxResultFanfare("ok");
    });

    let bannerY = missionY;
    if (isBest || lr?.improved) {
      this.add
        .text(w / 2, bannerY, lr?.improved ? "★ NEW PERSONAL BEST ★" : "★ BEST COLLAPSE ★", {
          fontSize: "13px",
          color: "#f0c14a",
          fontFamily: "monospace",
          fontStyle: "bold",
          backgroundColor: "#3a2a0a",
          padding: { x: 10, y: 3 },
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(63);
      bannerY += 22;
    } else if (isTop10) {
      this.add
        .text(w / 2, bannerY, "TOP 10 TODAY", {
          fontSize: "13px",
          color: "#f0c14a",
          fontFamily: "monospace",
          fontStyle: "bold",
          backgroundColor: "#3a2a0a",
          padding: { x: 12, y: 3 },
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(62);
      bannerY += 22;
    }

    const shareY = bannerY + 4;
    const shareBtn = this.add
      .text(w / 2, shareY, "▸ POST TO COMMENTS ◂", {
        fontSize: "14px",
        color: "#0a1f33",
        fontFamily: "monospace",
        fontStyle: "bold",
        backgroundColor: "#5fd4f0",
        padding: { x: 16, y: 8 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true });
    this.tweens.add({
      targets: shareBtn,
      scale: 1.04,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: 400,
    });
    shareBtn.on("pointerup", () => void this.share(Math.max(runAcc, bestToday), rank));

    this.add
      .text(w / 2, shareY + 28, "[ COPY BRAG ]", {
        fontSize: "11px",
        color: "#9fe8fb",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true })
      .on("pointerup", () => void this.copyBrag(Math.max(runAcc, bestToday), rank));

    // Primary retry: same budget, chase accuracy
    const againLabel = next
      ? `[ TRY FOR ${next.label} ]`
      : stars < 3
        ? "[ DEMOLISH AGAIN · CHASE 3 STARS ]"
        : "[ DEMOLISH AGAIN ]";
    const againBtn = this.add
      .text(w / 2, shareY + 52, againLabel, {
        fontSize: "12px",
        color: "#0a1f33",
        fontFamily: "monospace",
        fontStyle: "bold",
        backgroundColor: "#ffb347",
        padding: { x: 12, y: 7 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(62)
      .setInteractive({ useHandCursor: true });
    againBtn.on("pointerup", () => this.demolishAgain(store.chargeBudget || 3));

    // Real levels: same tower, fewer charges
    const l2 = this.add
      .text(w / 2 - 72, shareY + 82, "[ L2 · 2 CHARGES ]", {
        fontSize: "10px",
        color: "#9fe8fb",
        fontFamily: "monospace",
        backgroundColor: "#0a1f33cc",
        padding: { x: 8, y: 5 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(62)
      .setInteractive({ useHandCursor: true });
    l2.on("pointerup", () => this.demolishAgain(2));
    const l3 = this.add
      .text(w / 2 + 78, shareY + 82, "[ L3 · 1 CHARGE ]", {
        fontSize: "10px",
        color: "#ffb347",
        fontFamily: "monospace",
        backgroundColor: "#0a1f33cc",
        padding: { x: 8, y: 5 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(62)
      .setInteractive({ useHandCursor: true });
    l3.on("pointerup", () => this.demolishAgain(1));

    this.add
      .text(w - 20, this.scale.height - 20, "[ LEADERBOARD ]", {
        fontSize: "12px",
        color: "#5fd4f0",
        fontFamily: "monospace",
      })
      .setOrigin(1, 1)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true })
      .on("pointerup", () => this.scene.start("Leaderboard", {}));

    this.time.delayedCall(Math.min(1000, countDur * 0.85), () =>
      this.burstResultConfetti(runAcc, isTop10 || isBest || stars >= 2)
    );
  }

  /** Practice / next level: same daily building, optional charge budget. */
  private demolishAgain(budget = 3): void {
    unlockSfx();
    const building = this.building ?? store.init?.building;
    if (!building) {
      toast("Building data missing. Retry from the splash.");
      return;
    }
    store.charges = [];
    store.chargeBudget = Math.max(1, Math.min(3, budget));
    toast(
      store.chargeBudget === 1
        ? "Level 3: one charge only. Surgical."
        : store.chargeBudget === 2
          ? "Level 2: two charges. Operator mode."
          : "Level 1: three charges. Drop it clean."
    );
    this.scene.start("ChargePlacement", { building });
  }

  private burstResultConfetti(accuracy: number, celebrateHard: boolean): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const cx = w / 2;
    const cy = 120;
    const hasConfetti = this.textures.exists("tex-confetti");
    const hasDust = this.textures.exists("tex-dust");
    const hasSpark = this.textures.exists("tex-spark");
    const amount = celebrateHard ? 28 : accuracy >= 50 ? 18 : 12;

    if (hasConfetti) {
      const confetti = this.add.particles(cx, cy, "tex-confetti", {
        speed: { min: 80, max: 260 },
        angle: { min: 200, max: 340 },
        lifespan: { min: 900, max: 1600 },
        scale: { start: 1.1, end: 0.2 },
        rotate: { min: 0, max: 360 },
        gravityY: 280,
        quantity: amount,
        emitting: false,
      });
      confetti.setScrollFactor(0).setDepth(75);
      confetti.explode(amount);
      this.time.delayedCall(1800, () => confetti.destroy());
    }

    if (hasDust) {
      const dust = this.add.particles(cx, cy + 20, "tex-dust", {
        speed: { min: 20, max: 90 },
        angle: { min: 240, max: 300 },
        lifespan: { min: 700, max: 1400 },
        scale: { start: 1.4, end: 0.1 },
        alpha: { start: 0.7, end: 0 },
        gravityY: 40,
        quantity: 14,
        emitting: false,
      });
      dust.setScrollFactor(0).setDepth(74);
      dust.explode(14);
      this.time.delayedCall(1600, () => dust.destroy());
    }

    if (hasSpark && celebrateHard) {
      const sparks = this.add.particles(cx, cy, "tex-spark", {
        speed: { min: 60, max: 200 },
        angle: { min: 180, max: 360 },
        lifespan: 700,
        scale: { start: 0.9, end: 0 },
        blendMode: Phaser.BlendModes.ADD,
        quantity: 16,
        emitting: false,
      });
      sparks.setScrollFactor(0).setDepth(76);
      sparks.explode(16);
      this.time.delayedCall(900, () => sparks.destroy());
    }

    // Continuous soft dust drift while on Result (subtle, not spam)
    if (hasDust) {
      const drift = this.add.particles(cx, h * 0.35, "tex-dust", {
        x: { min: -w * 0.4, max: w * 0.4 },
        y: { min: -40, max: 80 },
        speedY: { min: 8, max: 28 },
        speedX: { min: -12, max: 12 },
        lifespan: 2800,
        scale: { start: 0.7, end: 0.1 },
        alpha: { start: 0.28, end: 0 },
        frequency: 180,
        quantity: 1,
      });
      drift.setScrollFactor(0).setDepth(55);
    }
  }

  private bragLine(accuracy: number, rank: number): string {
    const date = store.init?.date;
    return viralShareLine({
      style: this.style,
      accuracy,
      rank,
      ...(date ? { date } : {}),
    });
  }

  private async copyBrag(accuracy: number, rank: number): Promise<void> {
    const line = this.bragLine(accuracy, rank);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(line);
        toast("Copied. Paste it in the comments.");
      } else {
        const ta = document.createElement("textarea");
        ta.value = line;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        toast("Brag line copied.");
      }
    } catch (err) {
      console.error("[Result] clipboard failed:", err);
      toast(line);
    }
  }

  private async share(accuracy: number, rank: number): Promise<void> {
    const init = store.init;
    await this.copyBrag(accuracy, rank);
    if (!init) return;
    try {
      await api.share({ date: init.date, replayId: `${init.date}:${init.username}`, accuracy });
      toast("Posted your wreck to the comments.");
    } catch (err) {
      console.error("[Result] share failed:", err);
      toast("Brag copied. Comment post unavailable right now.");
    }
  }

  private buildScrubBar(): void {
    const w = this.scale.width;
    const y = this.scale.height - 46;
    this.scrubTrackX = 24;
    this.scrubTrackW = w - 48;

    this.add.rectangle(w / 2, y, this.scrubTrackW, 4, COLORS.hudPanelLine, 0.5).setScrollFactor(0).setDepth(60);
    this.scrubFill = this.add
      .rectangle(this.scrubTrackX, y, 1, 4, COLORS.cyanBright, 1)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(61);
    this.scrubHandle = this.add.circle(this.scrubTrackX, y, 7, COLORS.cyanBright).setScrollFactor(0).setDepth(62);
    this.scrubHandle.setInteractive({ useHandCursor: true, draggable: true });
    this.input.setDraggable(this.scrubHandle);

    this.scrubHandle.on("dragstart", () => {
      this.scrubbing = true;
      this.playing = false;
      this.heroMode = false;
      this.setLetterbox(0, true);
    });
    this.scrubHandle.on("drag", (_p: Phaser.Input.Pointer, dragX: number) => {
      const clamped = Phaser.Math.Clamp(dragX, this.scrubTrackX, this.scrubTrackX + this.scrubTrackW);
      const t = (clamped - this.scrubTrackX) / this.scrubTrackW;
      this.playheadMs = t * this.player.durationMs;
      this.applyPlayhead();
    });
    this.scrubHandle.on("dragend", () => {
      this.scrubbing = false;
    });

    this.add
      .text(w / 2, y - 18, "REPLAY", { fontSize: "10px", color: "#9fe8fb", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(60);

    this.watchAgainBtn = this.add
      .text(24, y - 18, "▶ WATCH AGAIN", {
        fontSize: "11px",
        color: "#0a1f33",
        fontFamily: "monospace",
        fontStyle: "bold",
        backgroundColor: "#ffb347",
        padding: { x: 8, y: 4 },
      })
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(62)
      .setInteractive({ useHandCursor: true })
      .setAlpha(0.95);
    this.watchAgainBtn.on("pointerup", () => this.watchAgain());
    this.tweens.add({
      targets: this.watchAgainBtn,
      scale: 1.05,
      duration: 650,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: 1600,
    });
  }

  private watchAgain(): void {
    unlockSfx();
    this.startHeroMoment();
  }

  private buildTeaserPanel(): void {
    const teaser = store.init?.teaser;
    if (!teaser) return;
    const w = this.scale.width;
    const panelH = 88;
    const y = this.scale.height - 120;

    this.add
      .rectangle(w / 2, y, w - 20, panelH, COLORS.hudPanel, 0.92)
      .setScrollFactor(0)
      .setDepth(58)
      .setStrokeStyle(1, COLORS.hudPanelLine, 0.9);

    this.add
      .text(20, y - panelH / 2 + 10, "TOMORROW", {
        fontSize: "10px",
        color: "#6a8fa6",
        fontFamily: "monospace",
      })
      .setScrollFactor(0)
      .setDepth(60);

    const outline = teaser.outline;
    if (outline.length >= 3) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of outline) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
      const bw = Math.max(1, maxX - minX);
      const bh = Math.max(1, maxY - minY);
      const boxW = 72;
      const boxH = 64;
      const scale = Math.min(boxW / bw, boxH / bh) * 0.9;
      const ox = w - 56;
      const oy = y + 6;
      const g = this.add.graphics().setScrollFactor(0).setDepth(59);
      g.fillStyle(COLORS.cyan, 0.12);
      g.lineStyle(2, COLORS.cyanBright, 0.85);
      g.beginPath();
      outline.forEach((p, i) => {
        const px = ox + (p.x - minX - bw / 2) * scale;
        const py = oy + (p.y - minY - bh / 2) * scale;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      });
      g.closePath();
      g.fillPath();
      g.strokePath();
      g.lineStyle(1, COLORS.cyan, 0.4);
      g.strokeRect(ox - boxW / 2 - 4, oy - boxH / 2 - 4, boxW + 8, boxH + 8);
      this.tweens.add({
        targets: g,
        alpha: 0.55,
        duration: 900,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }

    this.add
      .text(20, y + 4, teaser.hint, {
        fontSize: "12px",
        color: "#9fe8fb",
        fontFamily: "monospace",
        wordWrap: { width: w - 140 },
      })
      .setScrollFactor(0)
      .setDepth(60);

    this.add
      .text(20, y + 28, "Come back at midnight UTC", {
        fontSize: "10px",
        color: "#6a8fa6",
        fontFamily: "monospace",
      })
      .setScrollFactor(0)
      .setDepth(60);
  }

  private applyPlayhead(): void {
    const pose = this.player.sampleAt(this.playheadMs);
    for (const [id, img] of this.sprites) {
      const p = pose.get(id);
      if (p) {
        img.setPosition(p.x, p.y);
        img.setRotation(p.angle);
      }
    }
    const t = this.player.durationMs > 0 ? this.playheadMs / this.player.durationMs : 0;
    this.scrubFill.width = Math.max(1, t * this.scrubTrackW);
    this.scrubHandle.setPosition(this.scrubTrackX + t * this.scrubTrackW, this.scrubHandle.y);
  }

  override update(_time: number, delta: number): void {
    if (!this.player) return;
    if (this.playing && !this.scrubbing) {
      const rate = this.heroMode ? HERO_PLAYBACK_RATE : 1;
      this.playheadMs += delta * rate;
      if (this.heroMode) {
        if (this.playheadMs >= this.heroEndMs) {
          this.endHeroMoment();
        }
      } else if (this.playheadMs >= this.player.durationMs) {
        this.playheadMs = this.player.durationMs;
        this.playing = false;
      }
    }
    this.applyPlayhead();
  }
}
