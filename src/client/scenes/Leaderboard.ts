/**
 * LeaderboardScene (spec §5 /api/leaderboard): top rated keeps + caller rank.
 * Drama: you-row highlight, gold/silver/bronze top 3, parchment rank rows.
 * Keep ids are not on the API envelope, so rows are visual polish only
 * (no revenge route without keep id).
 */
import * as Phaser from "phaser";
import { paintBackground, title, button, toast, COLORS, css, FONT_BODY, FONT_DISPLAY } from "../lib/ui";
import { VIEW, PLAY } from "../lib/geom";
import { api } from "../lib/net";
import { store } from "../lib/store";

const MEDAL = [COLORS.flagGold, 0xc0c0c8, 0xb87333] as const; // gold / silver / bronze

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

    const myName = me?.username ?? store.profile.username;
    let y = PLAY.y + 16;
    const rowH = 36;
    const maxRows = 12;

    if (rows.length === 0) {
      this.add
        .text(VIEW.W / 2, PLAY.y + PLAY.h / 2, "No ranked keeps yet.\nRaid to claim a seat.", {
          fontFamily: FONT_BODY,
          fontSize: "15px",
          color: css(COLORS.parchment),
          align: "center",
        })
        .setOrigin(0.5)
        .setDepth(5);
      return;
    }

    // Column headers
    this.add
      .text(PLAY.x + 20, y, "RANK", {
        fontFamily: FONT_DISPLAY,
        fontSize: "11px",
        color: css(COLORS.parchmentLo),
        letterSpacing: 1,
      })
      .setDepth(5);
    this.add
      .text(PLAY.x + 70, y, "LORD", {
        fontFamily: FONT_DISPLAY,
        fontSize: "11px",
        color: css(COLORS.parchmentLo),
        letterSpacing: 1,
      })
      .setDepth(5);
    this.add
      .text(PLAY.x + PLAY.w - 20, y, "RATING", {
        fontFamily: FONT_DISPLAY,
        fontSize: "11px",
        color: css(COLORS.parchmentLo),
        letterSpacing: 1,
      })
      .setOrigin(1, 0)
      .setDepth(5);
    y += 22;

    rows.slice(0, maxRows).forEach((r, idx) => {
      const mine = r.username === myName;
      const top3 = r.rank >= 1 && r.rank <= 3;
      const medalColor = top3 ? MEDAL[r.rank - 1]! : COLORS.woodFrame;

      // Row plate
      const plate = this.add.graphics().setDepth(4);
      if (mine) {
        plate.fillStyle(COLORS.flagGold, 0.22);
        plate.fillRoundedRect(PLAY.x + 6, y - 6, PLAY.w - 12, rowH - 2, 8);
        plate.lineStyle(2, COLORS.flagGold, 0.95);
        plate.strokeRoundedRect(PLAY.x + 6, y - 6, PLAY.w - 12, rowH - 2, 8);
      } else if (top3) {
        plate.fillStyle(medalColor, 0.12);
        plate.fillRoundedRect(PLAY.x + 6, y - 6, PLAY.w - 12, rowH - 2, 8);
        plate.lineStyle(1.5, medalColor, 0.55);
        plate.strokeRoundedRect(PLAY.x + 6, y - 6, PLAY.w - 12, rowH - 2, 8);
      } else if (idx % 2 === 0) {
        plate.fillStyle(COLORS.ink, 0.22);
        plate.fillRoundedRect(PLAY.x + 6, y - 6, PLAY.w - 12, rowH - 2, 8);
      }

      // Rank / medal
      if (top3) {
        const disc = this.add.graphics().setDepth(5);
        disc.fillStyle(medalColor, 1);
        disc.fillCircle(PLAY.x + 28, y + 8, 12);
        disc.lineStyle(1.5, COLORS.ink, 0.7);
        disc.strokeCircle(PLAY.x + 28, y + 8, 12);
        this.add
          .text(PLAY.x + 28, y + 8, `${r.rank}`, {
            fontFamily: FONT_DISPLAY,
            fontSize: "13px",
            color: css(COLORS.ink),
            fontStyle: "bold",
          })
          .setOrigin(0.5)
          .setDepth(6);
      } else {
        this.add
          .text(PLAY.x + 28, y + 8, `${r.rank}`, {
            fontFamily: FONT_DISPLAY,
            fontSize: "15px",
            color: css(COLORS.parchmentLo),
          })
          .setOrigin(0.5)
          .setDepth(5);
      }

      // Username (YOU tag when mine)
      const nameColor = mine ? COLORS.flagGold : top3 ? COLORS.parchment : COLORS.parchmentLo;
      const nameStr = mine ? `${r.username}  ·  YOU` : r.username;
      const nameText = this.add
        .text(PLAY.x + 52, y + 8, nameStr, {
          fontFamily: mine || top3 ? FONT_DISPLAY : FONT_BODY,
          fontSize: mine ? "15px" : "14px",
          color: css(nameColor),
          fontStyle: mine || top3 ? "bold" : "normal",
        })
        .setOrigin(0, 0.5)
        .setDepth(5);

      // Soft interactive polish: tap row for a toast (no keep id on API)
      const hit = this.add
        .rectangle(PLAY.x + PLAY.w / 2, y + 8, PLAY.w - 16, rowH - 4, 0x000000, 0.001)
        .setDepth(7)
        .setInteractive({ useHandCursor: true });
      hit.on("pointerover", () => {
        if (!mine) nameText.setColor(css(COLORS.parchment));
      });
      hit.on("pointerout", () => {
        if (!mine) nameText.setColor(css(nameColor));
      });
      hit.on("pointerup", () => {
        if (mine) {
          toast("That's you. Defend the rank.");
        } else {
          // No keep id on leaderboard envelope — polish only, no false revenge.
          toast(`u/${r.username} · ${r.rating} rating`);
        }
      });

      // Rating
      this.add
        .text(PLAY.x + PLAY.w - 20, y + 8, `${Math.round(r.rating)}`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "15px",
          color: css(top3 ? medalColor : COLORS.parchment),
          fontStyle: top3 ? "bold" : "normal",
        })
        .setOrigin(1, 0.5)
        .setDepth(5);

      // Pulse you-row once on enter
      if (mine) {
        this.tweens.add({
          targets: plate,
          alpha: { from: 0.55, to: 1 },
          duration: 500,
          yoyo: true,
          repeat: 2,
          ease: "Sine.easeInOut",
        });
      }

      y += rowH;
    });

    // Footer: you rank if outside top list
    const myRank =
      me ??
      (store.profile.rank > 0
        ? { username: store.profile.username, rating: store.profile.rating, rank: store.profile.rank }
        : null);
    const inList = myRank ? rows.slice(0, maxRows).some((r) => r.username === myRank.username) : false;
    if (myRank && !inList) {
      const fy = Math.min(y + 8, PLAY.y + PLAY.h - 36);
      const g = this.add.graphics().setDepth(4);
      g.fillStyle(COLORS.flagGold, 0.2);
      g.fillRoundedRect(PLAY.x + 6, fy - 6, PLAY.w - 12, 30, 8);
      g.lineStyle(2, COLORS.flagGold, 0.85);
      g.strokeRoundedRect(PLAY.x + 6, fy - 6, PLAY.w - 12, 30, 8);
      this.add
        .text(VIEW.W / 2, fy + 8, `You  #${myRank.rank}  ·  ${Math.round(myRank.rating)}`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "14px",
          color: css(COLORS.flagGold),
          fontStyle: "bold",
        })
        .setOrigin(0.5)
        .setDepth(5);
    }
  }
}
