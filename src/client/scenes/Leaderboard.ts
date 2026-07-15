/**
 * WRECKAGE — Leaderboard scene (spec §3, §9): daily / all-time tabs,
 * sorted-set driven (GET /api/leaderboard?scope=daily|alltime).
 */
import * as Phaser from "phaser";
import type { LeaderboardResponse } from "../../shared/contract";
import type { LeaderboardScope } from "../../shared/types";
import { COLORS } from "../lib/palette";
import { api } from "../lib/net";
import { toast } from "../lib/ui";

export type LeaderboardData = Record<string, never>;

export class Leaderboard extends Phaser.Scene {
  private scope: LeaderboardScope = "daily";
  private rowsContainer!: Phaser.GameObjects.Container;
  private dailyTab!: Phaser.GameObjects.Text;
  private alltimeTab!: Phaser.GameObjects.Text;

  constructor() {
    super("Leaderboard");
  }

  create(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    this.add.rectangle(w / 2, h / 2, w, h, COLORS.blueprintBg, 1);
    this.add
      .text(w / 2, 26, "DEMOLITION RANKINGS", { fontSize: "15px", color: "#9fe8fb", fontFamily: "monospace" })
      .setOrigin(0.5);

    this.dailyTab = this.add
      .text(w / 2 - 60, 56, "[ TODAY ]", { fontSize: "13px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    this.alltimeTab = this.add
      .text(w / 2 + 60, 56, "ALL-TIME", { fontSize: "13px", color: "#6a8fa6", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });

    this.dailyTab.on("pointerup", () => this.setScope("daily"));
    this.alltimeTab.on("pointerup", () => this.setScope("alltime"));

    this.rowsContainer = this.add.container(0, 80);

    const backBtn = this.add
      .text(w / 2, h - 24, "[ CLOSE ]", { fontSize: "13px", color: "#5fd4f0", fontFamily: "monospace" })
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    backBtn.on("pointerup", () => this.scene.start("Preloader"));

    void this.loadScope(this.scope);
  }

  private setScope(scope: LeaderboardScope): void {
    if (this.scope === scope) return;
    this.scope = scope;
    void this.loadScope(scope);
  }

  private async loadScope(scope: LeaderboardScope): Promise<void> {
    this.dailyTab.setColor(scope === "daily" ? "#5fd4f0" : "#6a8fa6");
    this.alltimeTab.setColor(scope === "alltime" ? "#5fd4f0" : "#6a8fa6");
    this.rowsContainer.removeAll(true);

    let res: LeaderboardResponse;
    try {
      res = await api.leaderboard(scope);
    } catch (err) {
      console.error("[Leaderboard] load failed:", err);
      toast("Could not load the leaderboard.");
      return;
    }
    if (this.scope !== scope) return; // a newer tab switch already superseded this load

    const w = this.scale.width;
    res.top.slice(0, 12).forEach((row, i) => {
      const y = i * 26;
      const isMe = res.me && row.username === res.me.username;
      const color = isMe ? "#ffffff" : "#c7cdb8";
      const text = `${String(row.rank).padStart(2, " ")}  ${row.username.slice(0, 16).padEnd(16, " ")}  ${row.accuracy}%`;
      if (isMe) {
        this.rowsContainer.add(this.add.rectangle(w / 2, y + 8, w - 20, 20, COLORS.gridLineBright, 0.12));
      }
      this.rowsContainer.add(
        this.add.text(20, y, text, { fontSize: "12px", color, fontFamily: "monospace" }).setOrigin(0, 0)
      );
    });

    if (res.me && !res.top.some((r) => r.username === res.me?.username)) {
      const y = Math.min(res.top.length, 12) * 26 + 12;
      const text = `${String(res.me.rank).padStart(2, " ")}  ${res.me.username.slice(0, 16).padEnd(16, " ")} (you) ${res.me.accuracy}%`;
      this.rowsContainer.add(this.add.text(20, y, text, { fontSize: "12px", color: "#ffffff", fontFamily: "monospace" }));
    }
  }
}
