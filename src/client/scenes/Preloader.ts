/**
 * WRECKAGE — Preloader scene (spec §3 scene table): "Loads texture atlas
 * (building chips, HUD, particles), custom bitmap font." Everything is
 * procedural (spec §12), so "loading" means baking the atlas + hitting
 * GET /api/init, then routing to the right next scene:
 *  - a `?replay=date:userId` deep link (spec §14 share links) -> Replay
 *  - already attempted today -> Result (re-showing the stored outcome)
 *  - fresh day -> BuildingReveal
 */
import * as Phaser from "phaser";
import { buildTextures } from "../lib/textures";
import { buildDigitAtlas } from "../lib/digits";
import { api } from "../lib/net";
import { toast } from "../lib/ui";
import { store } from "../lib/store";
import type { ReplayData } from "./Replay";
import type { ResultData } from "./Result";
import type { BuildingRevealData } from "./BuildingReveal";

export class Preloader extends Phaser.Scene {
  constructor() {
    super("Preloader");
  }

  async create(): Promise<void> {
    buildTextures(this);
    buildDigitAtlas(this);

    const deepLink = this.parseReplayDeepLink();
    if (deepLink) {
      try {
        const res = await api.replay(deepLink.date, deepLink.userId);
        const data: ReplayData = { building: res.building, packedReplay: res.replay, accuracy: res.accuracy, username: res.username };
        this.scene.start("Replay", data);
        return;
      } catch (err) {
        console.error("[Preloader] replay deep link failed:", err);
        toast("That replay could not be found.");
        // fall through to the normal boot flow
      }
    }

    try {
      const init = await api.init();
      store.init = init;

      if (init.attempted) {
        const data: ResultData = { fromHistory: true };
        this.scene.start("Result", data);
        return;
      }

      const revealData: BuildingRevealData = { building: init.building };
      this.scene.start("BuildingReveal", revealData);
    } catch (err) {
      console.error("[Preloader] init failed:", err);
      this.showRetry();
    }
  }

  private parseReplayDeepLink(): { date: string; userId: string } | undefined {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("replay");
    if (!raw) return undefined;
    const idx = raw.indexOf(":");
    if (idx < 0) return undefined;
    return { date: raw.slice(0, idx), userId: raw.slice(idx + 1) };
  }

  private showRetry(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    this.add.rectangle(w / 2, h / 2, w, h, 0x0a1f33, 1);
    this.add
      .text(w / 2, h / 2 - 30, "Could not reach the server.", { fontSize: "16px", color: "#9fe8fb" })
      .setOrigin(0.5);
    const retry = this.add
      .text(w / 2, h / 2 + 20, "[ RETRY ]", { fontSize: "18px", color: "#5fd4f0" })
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    retry.on("pointerup", () => this.scene.start("Preloader"));
  }
}
