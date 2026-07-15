/**
 * WRECKAGE — Phaser bootstrap (spec §3, §6). Logical world is 400x760;
 * Scale.FIT letterboxes into whatever viewport the entrypoint gets, so the
 * same build fits 390x844 portrait AND a desktop iframe with no scrolling.
 * Matter physics: sleeping enabled, solver iterations tuned per spec §6.
 */
import * as Phaser from "phaser";
import { AUTO, Game, Scale } from "phaser";
import { WORLD_H, WORLD_W, POSITION_ITERATIONS, VELOCITY_ITERATIONS } from "../shared/constants";
import { Boot } from "./scenes/Boot";
import { Preloader } from "./scenes/Preloader";
import { BuildingReveal } from "./scenes/BuildingReveal";
import { ChargePlacement } from "./scenes/ChargePlacement";
import { Collapse } from "./scenes/Collapse";
import { Result } from "./scenes/Result";
import { Leaderboard } from "./scenes/Leaderboard";
import { Replay } from "./scenes/Replay";

const config: Phaser.Types.Core.GameConfig = {
  type: AUTO,
  parent: "game-root",
  width: WORLD_W,
  height: WORLD_H,
  backgroundColor: "#0a1f33",
  scale: {
    mode: Scale.FIT,
    autoCenter: Scale.CENTER_BOTH,
    parent: "game-root",
    width: WORLD_W,
    height: WORLD_H,
  },
  physics: {
    default: "matter",
    matter: {
      gravity: { x: 0, y: 1 },
      enableSleeping: true,
      positionIterations: POSITION_ITERATIONS,
      velocityIterations: VELOCITY_ITERATIONS,
      debug: false,
    },
  },
  fps: { target: 60, min: 30 },
  scene: [Boot, Preloader, BuildingReveal, ChargePlacement, Collapse, Result, Leaderboard, Replay],
};

const start = (parent: string): Phaser.Game => new Game({ ...config, parent });

document.addEventListener("DOMContentLoaded", () => {
  start("game-root");
});
