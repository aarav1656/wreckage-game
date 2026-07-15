/**
 * WRECKAGE — Result scene (spec §3, §14, §15): accuracy%, rank, replay
 * scrub bar, share-to-comment button, tomorrow's silhouette teaser panel.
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

export interface ResultData {
  fromHistory: boolean;
}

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

  private buildHud(accuracy: number, rank: number): void {
    const w = this.scale.width;
    this.add.image(w / 2, 46, "tex-hud-plate").setScrollFactor(0).setDepth(60).setDisplaySize(w, 92);

    this.add.text(24, 14, "ACCURACY", { fontSize: "10px", color: "#9fe8fb", fontFamily: "monospace" }).setScrollFactor(0).setDepth(61);
    // Accuracy % counts up from 0 with a tween for result drama
    const accReadout = new DigitReadout(this, 24, 34, "0%", 1.6).setScrollFactor(0).setDepth(61);
    this.tweens.addCounter({
      from: 0,
      to: accuracy,
      duration: Math.min(1400, 400 + accuracy * 12),
      ease: "Cubic.easeOut",
      onUpdate: (tw) => {
        const v = Math.round(tw.getValue() ?? 0);
        accReadout.setText(`${v}%`);
      },
    });

    this.add.text(w - 110, 14, "RANK", { fontSize: "10px", color: "#9fe8fb", fontFamily: "monospace" }).setScrollFactor(0).setDepth(61);
    // Rank pops in after the count-up starts
    const rankReadout = new DigitReadout(this, w - 110, 34, `${rank}`, 1.4)
      .setScrollFactor(0)
      .setDepth(61)
      .setScale(0.2)
      .setAlpha(0);
    this.tweens.add({
      targets: rankReadout,
      scale: 1.2,
      alpha: 1,
      duration: 380,
      delay: 520,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({ targets: rankReadout, scale: 1, duration: 120 });
      },
    });

    // Gold "TOP 10 TODAY" banner for podium finishes
    if (rank > 0 && rank <= 10) {
      const banner = this.add
        .text(w / 2, 102, "TOP 10 TODAY", {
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

    const shareBtn = this.add
      .text(w / 2, 74, "[ SHARE REPLAY ]", { fontSize: "13px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true });
    shareBtn.on("pointerup", () => void this.share(accuracy));

    const lbBtn = this.add
      .text(w - 20, this.scale.height - 20, "[ LEADERBOARD ]", { fontSize: "12px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(1, 1)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true });
    lbBtn.on("pointerup", () => this.scene.start("Leaderboard", {}));
  }

  private async share(accuracy: number): Promise<void> {
    const init = store.init;
    if (!init) return;
    try {
      await api.share({ date: init.date, replayId: `${init.date}:${init.username}`, accuracy });
      toast("Posted your replay to the comments.");
    } catch (err) {
      console.error("[Result] share failed:", err);
      toast("Could not post to comments.");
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
    const y = 110;
    this.add.rectangle(w / 2, y, w - 24, 46, COLORS.hudPanel, 0.85).setScrollFactor(0).setDepth(59).setStrokeStyle(1, COLORS.hudPanelLine, 0.8);
    this.add
      .text(w / 2, y, teaser.hint, { fontSize: "12px", color: "#9fe8fb", fontFamily: "monospace" })
      .setOrigin(0.5)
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
