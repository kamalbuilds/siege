/**
 * HomeScene (spec §2.2): persistent HUD hub. Shows rating / stone / raids-left,
 * an idle preview of your own keep, and routes to Raid / Editor / Night Report /
 * Leaderboard. Not a "main menu" — reached only after the first raid.
 */
import * as Phaser from "phaser";
import { paintBackground, title, label, button, toast, COLORS, css, FONT_BODY, FONT_DISPLAY } from "../lib/ui";
import { VIEW, PLAY, HUD_Y } from "../lib/geom";
import { buildKeepSprites } from "../lib/keep";
import { store } from "../lib/store";
import { api } from "../lib/net";

export class Home extends Phaser.Scene {
  constructor() {
    super("Home");
  }

  create(): void {
    paintBackground(this);
    title(this, "SIEGE");
    this.drawStats();
    this.drawButtons();
    this.loadPreview();
  }

  private drawStats(): void {
    const p = store.profile;
    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.55);
    g.fillRoundedRect(PLAY.x + 8, PLAY.y + 8, PLAY.w - 16, 34, 8);
    const items = [
      `Rating ${p.rating}`,
      `Stone ${p.stone}`,
      `Raids ${p.shotsLeft}`,
      p.rank > 0 ? `#${p.rank}` : "Unranked",
    ];
    this.add
      .text(VIEW.W / 2, PLAY.y + 25, items.join("    "), {
        fontFamily: FONT_BODY,
        fontSize: "14px",
        color: css(COLORS.parchment),
      })
      .setOrigin(0.5);
  }

  private async loadPreview(): Promise<void> {
    try {
      const mine = await api.getMyKeep();
      if (!mine.keep) {
        label(this, VIEW.W / 2, PLAY.y + PLAY.h / 2, "No keep yet - build one to defend your gem.", 15, COLORS.parchment)
          .setWordWrapWidth(280)
          .setAlign("center");
        return;
      }
      store.profile.hasKeep = true;
      const sk = buildKeepSprites(this, mine.keep.layout);
      this.tweens.add({ targets: sk.gemGlow, alpha: 0.5, duration: 1100, yoyo: true, repeat: -1 });
    } catch (err) {
      console.error("[Home] preview load failed:", err);
    }
  }

  private drawButtons(): void {
    const unread = store.profile.unreadRaids;
    const shotsLeft = store.profile.shotsLeft;

    // Animated "N RAIDS OVERNIGHT" badge when the night report is waiting
    if (unread > 0) {
      const badgeY = PLAY.y + 58;
      const badgeBg = this.add.graphics().setDepth(8);
      badgeBg.fillStyle(COLORS.tntRed, 1);
      badgeBg.fillRoundedRect(VIEW.W / 2 - 110, badgeY - 16, 220, 32, 10);
      badgeBg.lineStyle(2, COLORS.flagGold, 0.85);
      badgeBg.strokeRoundedRect(VIEW.W / 2 - 110, badgeY - 16, 220, 32, 10);

      const badgeTxt = this.add
        .text(VIEW.W / 2, badgeY, `${unread} RAID${unread === 1 ? "" : "S"} OVERNIGHT`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "14px",
          color: css(COLORS.parchment),
          fontStyle: "bold",
        })
        .setOrigin(0.5)
        .setDepth(9);

      // Bounce until opened (tapping the badge opens Night Report)
      const bounceTargets = [badgeBg, badgeTxt];
      this.tweens.add({
        targets: bounceTargets,
        y: "+=6",
        duration: 380,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      this.tweens.add({
        targets: badgeTxt,
        scale: 1.06,
        duration: 380,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });

      const hit = this.add
        .rectangle(VIEW.W / 2, badgeY, 220, 36, 0x000000, 0.001)
        .setDepth(10)
        .setInteractive({ useHandCursor: true });
      hit.on("pointerup", () => this.scene.start("NightReport"));
    }

    // Primary CTA: "RAID A KEEP" with subtle pulse when raids remain
    const raidLabel = shotsLeft > 0 ? "RAID A KEEP" : "RAID";
    const raidBtn = button(this, VIEW.W / 2, HUD_Y + 40, raidLabel, () => this.startRaid(), {
      icon: "tex-sword",
      w: 300,
    });
    if (shotsLeft > 0) {
      this.tweens.add({
        targets: raidBtn,
        scale: 1.045,
        duration: 900,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }

    button(this, VIEW.W / 2 - 78, HUD_Y + 96, "EDIT KEEP", () => this.scene.start("KeepEditor", { guided: !store.profile.hasKeep }), {
      w: 142,
      fill: COLORS.parchmentLo,
      size: 15,
    });
    const nr = button(this, VIEW.W / 2 + 78, HUD_Y + 96, unread > 0 ? `REPORT (${unread})` : "REPORT", () => this.scene.start("NightReport"), {
      w: 142,
      fill: unread > 0 ? COLORS.tntRed : COLORS.parchmentLo,
      textColor: unread > 0 ? COLORS.parchment : COLORS.ink,
      size: 15,
    });
    nr.setDepth(5);
    if (unread > 0) {
      this.tweens.add({
        targets: nr,
        scale: 1.06,
        duration: 500,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }
    button(this, VIEW.W / 2, HUD_Y + 150, "LEADERBOARD", () => this.scene.start("Leaderboard"), {
      w: 300,
      h: 40,
      fill: COLORS.woodFrameHi,
      textColor: COLORS.parchment,
      size: 16,
    });
  }

  private async startRaid(): Promise<void> {
    try {
      const target = await api.matchmake();
      store.raidTarget = target.keep;
      this.scene.start("Raid", { keep: target.keep });
    } catch (err) {
      console.error("[Home] matchmake failed:", err);
      toast("No raid targets available. Try again shortly.");
    }
  }
}
