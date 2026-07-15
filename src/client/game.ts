/**
 * SIEGE — Phaser bootstrap (spec §2.1). Portrait 390x844, FIT-scaled (letterbox
 * filled by the wood frame), Matter physics with sleeping enabled. No main menu:
 * BootScene hydrates state and routes straight into the game.
 */
import * as Phaser from "phaser";
import { AUTO, Game, Scale } from "phaser";
import { Boot } from "./scenes/Boot";
import { Splash } from "./scenes/Splash";
import { Home } from "./scenes/Home";
import { KeepEditor } from "./scenes/KeepEditor";
import { Raid } from "./scenes/Raid";
import { Replay } from "./scenes/Replay";
import { NightReport } from "./scenes/NightReport";
import { Leaderboard } from "./scenes/Leaderboard";

const config: Phaser.Types.Core.GameConfig = {
  type: AUTO,
  parent: "game-root",
  width: 390,
  height: 844,
  backgroundColor: "#4c331d",
  scale: {
    mode: Scale.FIT,
    autoCenter: Scale.CENTER_BOTH,
    parent: "game-root",
    width: 390,
    height: 844,
  },
  physics: {
    default: "matter",
    matter: {
      gravity: { x: 0, y: 1.1 },
      enableSleeping: true,
      positionIterations: 8,
      velocityIterations: 6,
      debug: false,
    },
  },
  fps: { target: 60, min: 30 },
  scene: [Boot, Splash, Home, KeepEditor, Raid, Replay, NightReport, Leaderboard],
};

const start = (parent: string): Phaser.Game => new Game({ ...config, parent });

document.addEventListener("DOMContentLoaded", () => {
  start("game-root");
});
