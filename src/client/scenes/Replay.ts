/**
 * ReplayScene (spec §2.2/§4.3): watch a single recorded raid via pure
 * interpolation (no re-sim). Used for "watch your raid" right after a raid.
 */
import * as Phaser from "phaser";
import { ReplayPlayer } from "../lib/replayPlayer";
import { paintBackground, title, button, COLORS } from "../lib/ui";
import { VIEW } from "../lib/geom";
import { store } from "../lib/store";
import { toast } from "../lib/ui";

export type ReplayData = { fromRaid?: boolean };

export class Replay extends Phaser.Scene {
  private player: ReplayPlayer | undefined;
  private done = false;

  constructor() {
    super("Replay");
  }

  init(): void {
    this.done = false;
    this.player = undefined;
  }

  create(): void {
    paintBackground(this);
    title(this, "REPLAY");
    const pr = store.pendingReplay;
    if (!pr) {
      toast("No replay to show.");
      this.time.delayedCall(300, () => this.scene.start("Home"));
      return;
    }
    this.player = new ReplayPlayer(this, pr.replay);
  }

  override update(_time: number, delta: number): void {
    if (!this.player || this.done) return;
    if (this.player.update(delta)) {
      this.done = true;
      this.showEnd();
    }
  }

  private showEnd(): void {
    if (!this.player) return;
    const overlay = this.add.graphics().setDepth(40);
    overlay.fillStyle(COLORS.ink, 0.55);
    overlay.fillRect(0, VIEW.H * 0.4, VIEW.W, VIEW.H * 0.6);
    this.player.verdictLabel(this, VIEW.H * 0.5);
    button(this, VIEW.W / 2, VIEW.H * 0.62, "CONTINUE", () => this.scene.start("Home"), { w: 220 }).setDepth(41);
  }
}
