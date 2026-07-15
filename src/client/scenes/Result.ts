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
      accuracy = store.lastResult?.accuracy ?? 0;
      rank = store.lastResult?.rank ?? 0;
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
    this.add.image(w / 2, 46, "tex-hud-plate").setScrollFactor(0).setDepth(60).setDisplaySize(w, 92);

    this.add.text(24, 14, "ACCURACY", { fontSize: "10px", color: "#9fe8fb", fontFamily: "monospace" }).setScrollFactor(0).setDepth(61);
    const accReadout = new DigitReadout(this, 24, 34, "0%", 1.6).setScrollFactor(0).setDepth(61);
    const countDur = Math.min(1600, 450 + accuracy * 14);
    this.tweens.addCounter({
      from: 0,
      to: accuracy,
      duration: countDur,
      ease: "Cubic.easeOut",
      onUpdate: (tw) => {
        const v = Math.round(tw.getValue() ?? 0);
        accReadout.setText(`${v}%`);
      },
      onComplete: () => {
        this.tweens.add({
          targets: accReadout,
          scale: 1.12,
          duration: 120,
          yoyo: true,
          ease: "Back.out",
        });
        this.cameras.main.shake(60, 0.004);
      },
    });

    this.add.text(w - 110, 14, "RANK", { fontSize: "10px", color: "#9fe8fb", fontFamily: "monospace" }).setScrollFactor(0).setDepth(61);
    const rankReadout = new DigitReadout(this, w - 110, 34, rank > 0 ? `${rank}` : "-", 1.4)
      .setScrollFactor(0)
      .setDepth(61)
      .setScale(0.2)
      .setAlpha(0);
    this.tweens.add({
      targets: rankReadout,
      scale: 1.25,
      alpha: 1,
      duration: 400,
      delay: 480,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({ targets: rankReadout, scale: 1, duration: 130 });
      },
    });

    const isBest = this.isPersonalBest(accuracy);
    const isTop10 = rank > 0 && rank <= 10;

    // Style stamp (giant, angled)
    const styleY = 78;
    const styleStamp = this.add
      .text(w / 2, styleY, this.style.title, {
        fontSize: this.style.title.length > 18 ? "13px" : "15px",
        color: this.style.color,
        fontFamily: "monospace",
        fontStyle: "bold",
        stroke: "#061420",
        strokeThickness: 4,
        backgroundColor: "#0a1f33cc",
        padding: { x: 10, y: 4 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(63)
      .setAngle(-5)
      .setScale(0.3)
      .setAlpha(0);
    this.tweens.add({
      targets: styleStamp,
      scale: 1.08,
      alpha: 1,
      duration: 380,
      delay: 350,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({ targets: styleStamp, scale: 1, duration: 120 });
      },
    });

    this.time.delayedCall(Math.min(900, countDur * 0.7), () => {
      unlockSfx();
      if (isTop10) sfxResultFanfare("top10");
      else if (accuracy >= 60 || isBest) sfxResultFanfare("great");
      else sfxResultFanfare("ok");
    });

    let bannerY = 100;
    if (isBest) {
      const bestBanner = this.add
        .text(w / 2, bannerY, "★ BEST COLLAPSE ★", {
          fontSize: "14px",
          color: "#f0c14a",
          fontFamily: "monospace",
          fontStyle: "bold",
          backgroundColor: "#3a2a0a",
          padding: { x: 12, y: 4 },
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(63)
        .setScale(0.3)
        .setAlpha(0);
      this.tweens.add({
        targets: bestBanner,
        scale: 1.12,
        alpha: 1,
        duration: 420,
        delay: 700,
        ease: "Back.out",
        onComplete: () => {
          this.tweens.add({ targets: bestBanner, scale: 1, duration: 140, yoyo: true, repeat: 2 });
        },
      });
      bannerY = 122;
    } else if (isTop10) {
      const banner = this.add
        .text(w / 2, bannerY, "TOP 10 TODAY", {
          fontSize: "14px",
          color: "#f0c14a",
          fontFamily: "monospace",
          fontStyle: "bold",
          backgroundColor: "#3a2a0a",
          padding: { x: 14, y: 4 },
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(62)
        .setScale(0.4)
        .setAlpha(0);
      this.tweens.add({
        targets: banner,
        scale: 1.1,
        alpha: 1,
        duration: 420,
        delay: 780,
        ease: "Back.out",
        onComplete: () => {
          this.tweens.add({
            targets: banner,
            scale: 1,
            duration: 140,
            yoyo: true,
            repeat: 2,
          });
        },
      });
      bannerY = 122;
    }

    const shareY = bannerY + (isBest || isTop10 ? 6 : 8);

    // Primary: feed comment (critics: invert CTA hierarchy; clipboard was wrong primary)
    const shareBtn = this.add
      .text(w / 2, shareY, "▸ POST TO COMMENTS ◂", {
        fontSize: "15px",
        color: "#0a1f33",
        fontFamily: "monospace",
        fontStyle: "bold",
        backgroundColor: "#5fd4f0",
        padding: { x: 18, y: 9 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true })
      .setScale(0.85)
      .setAlpha(0);
    this.tweens.add({
      targets: shareBtn,
      alpha: 1,
      scale: 1,
      duration: 300,
      delay: 900,
      ease: "Back.out",
    });
    this.tweens.add({
      targets: shareBtn,
      scale: 1.05,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: 1200,
    });
    shareBtn.on("pointerover", () => shareBtn.setStyle({ backgroundColor: "#9fe8fb" }));
    shareBtn.on("pointerout", () => shareBtn.setStyle({ backgroundColor: "#5fd4f0" }));
    shareBtn.on("pointerup", () => void this.share(accuracy, rank));

    // Secondary: clipboard fallback for DMs / external paste
    const bragBtn = this.add
      .text(w / 2, shareY + 30, "[ COPY BRAG ]", {
        fontSize: "11px",
        color: "#9fe8fb",
        fontFamily: "monospace",
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true })
      .setAlpha(0);
    this.tweens.add({ targets: bragBtn, alpha: 1, duration: 250, delay: 1100 });
    bragBtn.on("pointerup", () => void this.copyBrag(accuracy, rank));

    // Secondary re-run: practice loop, non-pulsing (POST TO COMMENTS stays sole primary)
    const againY = shareY + 54;
    const againBtn = this.add
      .text(w / 2, againY, "[ DEMOLISH AGAIN ]", {
        fontSize: "12px",
        color: "#9fe8fb",
        fontFamily: "monospace",
        backgroundColor: "#0a1f33cc",
        padding: { x: 12, y: 6 },
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(62)
      .setInteractive({ useHandCursor: true })
      .setAlpha(0);
    this.tweens.add({
      targets: againBtn,
      alpha: 1,
      duration: 280,
      delay: 1300,
    });
    againBtn.on("pointerover", () => againBtn.setStyle({ color: "#ffb347" }));
    againBtn.on("pointerout", () => againBtn.setStyle({ color: "#9fe8fb" }));
    againBtn.on("pointerup", () => this.demolishAgain());

    const lbBtn = this.add
      .text(w - 20, this.scale.height - 20, "[ LEADERBOARD ]", { fontSize: "12px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(1, 1)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true });
    lbBtn.on("pointerup", () => this.scene.start("Leaderboard", {}));

    // Celebration dust + confetti after count-up peaks
    this.time.delayedCall(Math.min(1000, countDur * 0.85), () => this.burstResultConfetti(accuracy, isTop10 || isBest));
  }

  /** Practice loop: same daily building, new charge placement. */
  private demolishAgain(): void {
    unlockSfx();
    const building = this.building ?? store.init?.building;
    if (!building) {
      toast("Building data missing. Retry from the splash.");
      return;
    }
    store.charges = [];
    // Keep lastResult / style for scored day; practice re-runs stay local fun.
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
