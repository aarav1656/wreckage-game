/**
 * WRECKAGE — Result scene (spec §3, §14, §15): accuracy count-up, rank pop,
 * BEST COLLAPSE banner, share/brag CTA, dramatic tomorrow silhouette teaser.
 */
import * as Phaser from "phaser";
import type { Building, ReplayKeyframe } from "../../shared/types";
import { unpackReplay } from "../../shared/replayCodec";
import { ReplayPlayer } from "../lib/replayPlayer";
import { renderBackdrop, drawFootprintOutline } from "../lib/buildingView";
import { ensureChipTexture } from "../lib/textures";
import { DigitReadout } from "../lib/digits";
import { COLORS } from "../lib/palette";
import { api } from "../lib/net";
import { store } from "../lib/store";
import { toast } from "../lib/ui";
import { sfxResultFanfare, unlockSfx } from "../lib/sfx";

export type ResultData = {
  fromHistory: boolean;
};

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

  constructor() {
    super("Result");
  }

  async create(data: ResultData): Promise<void> {
    this.sprites.clear();
    this.playheadMs = 0;
    this.playing = true;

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

    this.player = new ReplayPlayer(keyframes.length > 0 ? keyframes : this.fallbackFrames());

    renderBackdrop(this, this.building);
    drawFootprintOutline(this, this.building);
    for (const b of this.building.bodies) {
      const key = ensureChipTexture(this, b.kind, b.w, b.h, b.reinforced);
      const img = this.add.image(b.x, b.y, key).setDepth(b.kind === "floor" ? 2 : 1);
      this.sprites.set(b.id, img);
    }
    this.fitCamera();

    this.input.once("pointerdown", () => unlockSfx());
    this.buildHud(accuracy, rank);
    this.buildScrubBar();
    this.buildTeaserPanel();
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

  private isPersonalBest(accuracy: number): boolean {
    const init = store.init;
    const serverBest = store.lastResult?.bestAccuracyEver ?? init?.bestAccuracyEver ?? 0;
    const prevBest = init?.myAccuracy ?? 0;
    // personal best if this run matches/exceeds all-time best and is a fresh detonation result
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
        // final punch on the number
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

    // fanfare after count-up
    this.time.delayedCall(Math.min(900, countDur * 0.7), () => {
      unlockSfx();
      if (isTop10) sfxResultFanfare("top10");
      else if (accuracy >= 60 || isBest) sfxResultFanfare("great");
      else sfxResultFanfare("ok");
    });

    if (isBest) {
      const bestBanner = this.add
        .text(w / 2, 98, "★ BEST COLLAPSE ★", {
          fontSize: "15px",
          color: "#f0c14a",
          fontFamily: "monospace",
          fontStyle: "bold",
          backgroundColor: "#3a2a0a",
          padding: { x: 12, y: 5 },
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(63)
        .setScale(0.3)
        .setAlpha(0);
      this.tweens.add({
        targets: bestBanner,
        scale: 1.15,
        alpha: 1,
        duration: 420,
        delay: 700,
        ease: "Back.out",
        onComplete: () => {
          this.tweens.add({ targets: bestBanner, scale: 1, duration: 140, yoyo: true, repeat: 2 });
        },
      });
    } else if (isTop10) {
      const banner = this.add
        .text(w / 2, 98, "TOP 10 TODAY", {
          fontSize: "16px",
          color: "#f0c14a",
          fontFamily: "monospace",
          fontStyle: "bold",
          backgroundColor: "#3a2a0a",
          padding: { x: 14, y: 5 },
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(62)
        .setScale(0.4)
        .setAlpha(0);
      this.tweens.add({
        targets: banner,
        scale: 1.12,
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
    }

    // Big share CTA
    const shareY = isBest || isTop10 ? 128 : 76;
    const shareBtn = this.add
      .text(w / 2, shareY, "▸ SHARE YOUR WRECK ◂", {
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
      scale: 1.04,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: 1200,
    });
    shareBtn.on("pointerover", () => shareBtn.setStyle({ backgroundColor: "#9fe8fb" }));
    shareBtn.on("pointerout", () => shareBtn.setStyle({ backgroundColor: "#5fd4f0" }));
    shareBtn.on("pointerup", () => void this.share(accuracy, rank));

    const bragBtn = this.add
      .text(w / 2, shareY + 28, "[ COPY BRAG LINE ]", {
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

    const lbBtn = this.add
      .text(w - 20, this.scale.height - 20, "[ LEADERBOARD ]", { fontSize: "12px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(1, 1)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true });
    lbBtn.on("pointerup", () => this.scene.start("Leaderboard", {}));
  }

  private bragLine(accuracy: number, rank: number): string {
    const date = store.init?.date ?? "today";
    const rankBit = rank > 0 ? ` Rank #${rank}.` : "";
    const bestBit = this.isPersonalBest(accuracy) ? " Personal best." : "";
    return `I dropped today's WRECKAGE tower at ${accuracy}% accuracy.${rankBit}${bestBit} Beat my collapse · ${date}`;
  }

  private async copyBrag(accuracy: number, rank: number): Promise<void> {
    const line = this.bragLine(accuracy, rank);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(line);
        toast("Brag line copied. Paste it anywhere.");
      } else {
        // fallback for restricted iframes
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
    // always offer the brag copy as primary share loop in restricted clients
    await this.copyBrag(accuracy, rank);
    if (!init) return;
    try {
      await api.share({ date: init.date, replayId: `${init.date}:${init.username}`, accuracy });
      toast("Posted your replay to the comments.");
    } catch (err) {
      console.error("[Result] share failed:", err);
      // brag already copied; soft fail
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

    // mystery building outline from teaser polygon, scaled into panel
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
      // glow fill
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
      // dashed outer mystery frame
      g.lineStyle(1, COLORS.cyan, 0.4);
      g.strokeRect(ox - boxW / 2 - 4, oy - boxH / 2 - 4, boxW + 8, boxH + 8);
      // subtle pulse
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
      this.playheadMs += delta;
      if (this.playheadMs >= this.player.durationMs) {
        this.playheadMs = this.player.durationMs;
        this.playing = false;
      }
    }
    this.applyPlayhead();
  }
}
