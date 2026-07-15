/**
 * LeaderboardScene (spec §5 /api/leaderboard): top rated keeps + caller rank.
 */
import * as Phaser from "phaser";
import { paintBackground, title, label, button, toast, COLORS, css, FONT_BODY, FONT_DISPLAY } from "../lib/ui";
import { VIEW, PLAY } from "../lib/geom";
import { api } from "../lib/net";
import { store } from "../lib/store";

export class Leaderboard extends Phaser.Scene {
  constructor() {
    super("Leaderboard");
  }

  create(): void {
    paintBackground(this);
    title(this, "LEADERBOARD");
    button(this, VIEW.W / 2, VIEW.H - 44, "HOME", () => this.scene.start("Home"), {
      w: 200,
      fill: COLORS.parchmentLo,
    });
    this.loadRows();
  }

  private async loadRows(): Promise<void> {
    let rows: { username: string; rating: number; rank: number }[] = [];
    let me: { username: string; rating: number; rank: number } | null = null;
    try {
      const lb = await api.leaderboard();
      rows = lb.top;
      me = lb.me;
    } catch (err) {
      console.error("[Leaderboard] load failed:", err);
      toast("Could not load leaderboard.");
    }

    let y = PLAY.y + 20;
    if (rows.length === 0) {
      label(this, VIEW.W / 2, PLAY.y + PLAY.h / 2, "No ranked keeps yet.", 15, COLORS.parchment);
    }
    rows.slice(0, 12).forEach((r) => {
      const mine = me && r.username === me.username;
      this.add
        .text(PLAY.x + 16, y, `${r.rank}.`, { fontFamily: FONT_DISPLAY, fontSize: "16px", color: css(COLORS.flagGold) })
        .setDepth(5);
      this.add
        .text(PLAY.x + 52, y, r.username, {
          fontFamily: FONT_BODY,
          fontSize: "15px",
          color: css(mine ? COLORS.gemGlow : COLORS.parchment),
        })
        .setDepth(5);
      this.add
        .text(PLAY.x + PLAY.w - 16, y, `${r.rating}`, { fontFamily: FONT_BODY, fontSize: "15px", color: css(COLORS.parchment) })
        .setOrigin(1, 0)
        .setDepth(5);
      y += 30;
    });

    const myRank = me ?? (store.profile.rank > 0 ? { username: store.profile.username, rating: store.profile.rating, rank: store.profile.rank } : null);
    if (myRank) {
      label(this, VIEW.W / 2, PLAY.y + PLAY.h - 24, `You: #${myRank.rank}  -  ${myRank.rating}`, 15, COLORS.flagGold);
    }
  }
}
