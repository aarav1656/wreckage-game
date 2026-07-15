/**
 * WRECKAGE — standalone Replay scene (spec §14 deep link):
 * `game.html?replay={date}:{userId}` skips placement/detonation entirely
 * and plays the stored collapse back directly.
 */
import * as Phaser from "phaser";
import type { Building, PackedReplay } from "../../shared/types";
import { unpackReplay } from "../../shared/replayCodec";
import { ReplayPlayer } from "../lib/replayPlayer";
import { renderBackdrop, drawFootprintOutline } from "../lib/buildingView";
import { ensureChipTexture } from "../lib/textures";
import { DigitReadout } from "../lib/digits";

export interface ReplayData {
  building: Building;
  packedReplay: PackedReplay;
  accuracy: number;
  username: string;
}

export class Replay extends Phaser.Scene {
  private player!: ReplayPlayer;
  private sprites = new Map<number, Phaser.GameObjects.Image>();
  private playheadMs = 0;

  constructor() {
    super("Replay");
  }

  create(data: ReplayData): void {
    const building = data.building;
    const frames = unpackReplay(building, data.packedReplay);
    this.player = new ReplayPlayer(frames);
    this.playheadMs = 0;
    this.sprites.clear();

    renderBackdrop(this, building);
    drawFootprintOutline(this, building);
    for (const b of building.bodies) {
      const key = ensureChipTexture(this, b.kind, b.w, b.h, b.reinforced);
      const img = this.add.image(b.x, b.y, key).setDepth(b.kind === "floor" ? 2 : 1);
      this.sprites.set(b.id, img);
    }

    const cam = this.cameras.main;
    cam.setBounds(0, 0, building.worldW, building.worldH);
    cam.centerOn(building.worldW / 2, building.worldH / 2 - 20);

    const w = this.scale.width;
    this.add.image(w / 2, 46, "tex-hud-plate").setScrollFactor(0).setDepth(60).setDisplaySize(w, 60);
    this.add
      .text(24, 12, `${data.username.slice(0, 18)}'s demolition`, { fontSize: "12px", color: "#9fe8fb", fontFamily: "monospace" })
      .setScrollFactor(0)
      .setDepth(61);
    new DigitReadout(this, 24, 34, `${data.accuracy}%`, 1.3).setScrollFactor(0).setDepth(61);

    const restart = this.add
      .text(w - 20, 34, "[ REPLAY ]", { fontSize: "12px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(1, 0.5)
      .setScrollFactor(0)
      .setDepth(61)
      .setInteractive({ useHandCursor: true });
    restart.on("pointerup", () => {
      this.playheadMs = 0;
    });
  }

  override update(_time: number, delta: number): void {
    if (!this.player) return;
    this.playheadMs = Math.min(this.player.durationMs, this.playheadMs + delta);
    const pose = this.player.sampleAt(this.playheadMs);
    for (const [id, img] of this.sprites) {
      const p = pose.get(id);
      if (p) {
        img.setPosition(p.x, p.y);
        img.setRotation(p.angle);
      }
    }
  }
}
