/**
 * HomeScene (spec §2.2): the addiction surface. CTA hierarchy, rating trend,
 * big shots-left number, and a soft keep diorama / gem pulse ambient.
 * Not a "main menu" — reached after the first raid or from report / leaderboard.
 * Viral layer: Most Wanted revenge chips + overnight rating delta banner.
 */
import * as Phaser from "phaser";
import { paintBackground, title, label, button, toast, COLORS, css, FONT_BODY, FONT_DISPLAY } from "../lib/ui";
import { VIEW, PLAY, HUD_Y } from "../lib/geom";
import { buildKeepSprites } from "../lib/keep";
import { store, type RevengeTarget } from "../lib/store";
import { api } from "../lib/net";
import { formatUser } from "../lib/viral";

export class Home extends Phaser.Scene {
  constructor() {
    super("Home");
  }

  create(): void {
    paintBackground(this);
    title(this, "SIEGE");
    this.drawHeroStats();
    this.drawNightRatingBanner();
    this.drawMostWanted();
    this.drawButtons();
    this.loadPreview();
    // Snapshot after paint so next session can trend against this one
    store.snapshotRating();
  }

  /** One-shot overnight rating delta banner (after a night of raids). */
  private drawNightRatingBanner(): void {
    const armed = store.consumeNightRatingBanner() || store.profile.unreadRaids > 0;
    if (!armed) return;
    const trend = store.ratingTrend();
    if (trend === 0) return;

    const sign = trend > 0 ? "+" : "";
    const color = trend > 0 ? COLORS.boardFeltHi : COLORS.tntRed;
    // Sit below overnight badge when present, else just under stats band
    const y = store.profile.unreadRaids > 0 ? PLAY.y + 142 : PLAY.y + 100;
    const g = this.add.graphics().setDepth(12);
    g.fillStyle(COLORS.ink, 0.88);
    g.fillRoundedRect(VIEW.W / 2 - 140, y - 18, 280, 36, 10);
    g.lineStyle(2, color, 0.9);
    g.strokeRoundedRect(VIEW.W / 2 - 140, y - 18, 280, 36, 10);

    const txt = this.add
      .text(VIEW.W / 2, y, `OVERNIGHT RATING ${sign}${trend}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "14px",
        color: css(color),
        fontStyle: "bold",
        letterSpacing: 1,
      })
      .setOrigin(0.5)
      .setDepth(13)
      .setAlpha(0)
      .setScale(0.85);

    this.tweens.add({ targets: txt, alpha: 1, scale: 1, duration: 320, ease: "Back.out" });
    this.tweens.add({
      targets: [g, txt],
      alpha: 0,
      delay: 3200,
      duration: 400,
      onComplete: () => {
        g.destroy();
        txt.destroy();
      },
    });
  }

  /**
   * Horizontal Most Wanted chips from night-report revenge cache.
   * Tap → revenge matchmake when keepId known, else band matchmake.
   */
  private drawMostWanted(): void {
    const wanted = store.mostWanted(3);
    if (wanted.length === 0) return;

    const stripY = PLAY.y + (store.profile.unreadRaids > 0 ? 148 : 118);
    this.add
      .text(PLAY.x + 16, stripY - 14, "MOST WANTED", {
        fontFamily: FONT_DISPLAY,
        fontSize: "11px",
        color: css(COLORS.flagGold),
        letterSpacing: 2,
      })
      .setDepth(8);

    const chipW = Math.min(108, (PLAY.w - 24) / wanted.length - 6);
    const totalW = wanted.length * chipW + (wanted.length - 1) * 8;
    let x = VIEW.W / 2 - totalW / 2 + chipW / 2;

    for (const t of wanted) {
      this.drawWantedChip(x, stripY + 18, chipW, t);
      x += chipW + 8;
    }
  }

  private drawWantedChip(x: number, y: number, w: number, t: RevengeTarget): void {
    const h = 52;
    const c = this.add.container(x, y).setDepth(9);
    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.75);
    g.fillRoundedRect(-w / 2, -h / 2, w, h, 8);
    g.lineStyle(1.5, t.breached ? COLORS.tntRed : COLORS.flagGold, 0.9);
    g.strokeRoundedRect(-w / 2, -h / 2, w, h, 8);
    c.add(g);

    const name = formatUser(t.username, t.isAi);
    const short = name.length > 12 ? `${name.slice(0, 11)}…` : name;
    const nameTxt = this.add
      .text(0, -10, short, {
        fontFamily: FONT_BODY,
        fontSize: "11px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
      })
      .setOrigin(0.5);
    c.add(nameTxt);

    const tag = this.add
      .text(0, 10, t.breached ? "THEY BREACHED YOU" : "RAID THEM", {
        fontFamily: FONT_DISPLAY,
        fontSize: "8px",
        color: css(t.breached ? COLORS.tntRed : COLORS.flagGold),
        letterSpacing: 0.5,
      })
      .setOrigin(0.5);
    c.add(tag);

    c.setSize(w, h);
    c.setInteractive(new Phaser.Geom.Rectangle(-w / 2, -h / 2, w, h), Phaser.Geom.Rectangle.Contains);
    c.on("pointerover", () => this.tweens.add({ targets: c, scale: 1.06, duration: 80 }));
    c.on("pointerout", () => this.tweens.add({ targets: c, scale: 1, duration: 80 }));
    c.on("pointerup", () => {
      void this.startRevengeRaid(t);
    });
  }

  private async startRevengeRaid(t: RevengeTarget): Promise<void> {
    if (store.profile.shotsLeft <= 0) {
      toast("No shots left today. Come back tomorrow.");
      return;
    }
    try {
      const target = t.keepId
        ? await api.matchmake({ revengeTargetKeepId: t.keepId })
        : await api.matchmake();
      store.raidTarget = target.keep;
      this.scene.start("Raid", { keep: target.keep, isRevenge: Boolean(t.keepId) });
    } catch (err) {
      console.error("[Home] revenge matchmake failed:", err);
      // Degrade: try plain matchmake if targeted revenge failed
      try {
        const fallback = await api.matchmake();
        store.raidTarget = fallback.keep;
        this.scene.start("Raid", { keep: fallback.keep });
        toast(`Hunting ${formatUser(t.username, t.isAi)}… random target loaded.`);
      } catch (err2) {
        console.error("[Home] fallback matchmake failed:", err2);
        toast("No raid targets available. Try again shortly.");
      }
    }
  }

  /** Big shots-left + rating with trend arrow + stone. */
  private drawHeroStats(): void {
    const p = store.profile;
    const trend = store.ratingTrend();

    // Stats parchment band
    const g = this.add.graphics().setDepth(4);
    g.fillStyle(COLORS.ink, 0.55);
    g.fillRoundedRect(PLAY.x + 8, PLAY.y + 10, PLAY.w - 16, 78, 10);
    g.lineStyle(1.5, COLORS.flagGold, 0.35);
    g.strokeRoundedRect(PLAY.x + 8, PLAY.y + 10, PLAY.w - 16, 78, 10);

    // Rating + trend
    const trendArrow = trend > 0 ? "▲" : trend < 0 ? "▼" : "●";
    const trendColor = trend > 0 ? COLORS.boardFeltHi : trend < 0 ? COLORS.tntRed : COLORS.parchmentLo;
    const ratingLine = this.add
      .text(PLAY.x + 24, PLAY.y + 28, `Rating ${p.rating}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "16px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
      })
      .setDepth(5);
    void ratingLine;

    const arrow = this.add
      .text(PLAY.x + 24 + 118, PLAY.y + 28, trendArrow, {
        fontFamily: FONT_DISPLAY,
        fontSize: "15px",
        color: css(trendColor),
        fontStyle: "bold",
      })
      .setDepth(5);
    if (trend !== 0) {
      this.tweens.add({
        targets: arrow,
        y: PLAY.y + 28 + (trend > 0 ? -3 : 3),
        duration: 480,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }
    if (trend !== 0) {
      this.add
        .text(PLAY.x + 24 + 138, PLAY.y + 30, `${trend > 0 ? "+" : ""}${trend}`, {
          fontFamily: FONT_BODY,
          fontSize: "13px",
          color: css(trendColor),
        })
        .setDepth(5);
    }

    // Rank chip
    if (p.rank > 0) {
      this.add
        .text(PLAY.x + PLAY.w - 24, PLAY.y + 28, `#${p.rank}`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "15px",
          color: css(COLORS.flagGold),
          fontStyle: "bold",
        })
        .setOrigin(1, 0)
        .setDepth(5);
    }

    // Stone
    this.add
      .text(PLAY.x + 24, PLAY.y + 56, `Stone ${p.stone}`, {
        fontFamily: FONT_BODY,
        fontSize: "14px",
        color: css(COLORS.parchmentLo),
      })
      .setDepth(5);

    // BIG shots left — urgency color when low
    const shots = p.shotsLeft;
    const urgency = shots <= 1 ? COLORS.tntRed : shots <= 2 ? COLORS.flagGold : COLORS.parchment;
    const shotsNum = this.add
      .text(PLAY.x + PLAY.w - 24, PLAY.y + 52, `${shots}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "28px",
        color: css(urgency),
        fontStyle: "bold",
      })
      .setOrigin(1, 0.5)
      .setDepth(5);
    this.add
      .text(PLAY.x + PLAY.w - 24 - shotsNum.width - 6, PLAY.y + 54, "shots left", {
        fontFamily: FONT_BODY,
        fontSize: "11px",
        color: css(COLORS.parchmentLo),
      })
      .setOrigin(1, 0.5)
      .setDepth(5);

    if (shots <= 2 && shots > 0) {
      this.tweens.add({
        targets: shotsNum,
        scale: 1.1,
        duration: 400,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    } else if (shots === 0) {
      this.add
        .text(VIEW.W / 2, PLAY.y + 100, "No shots left today — defend & return", {
          fontFamily: FONT_BODY,
          fontSize: "12px",
          color: css(COLORS.tntRed),
        })
        .setOrigin(0.5)
        .setDepth(5);
    }
  }

  private async loadPreview(): Promise<void> {
    try {
      const mine = await api.getMyKeep();
      if (!mine.keep) {
        label(this, VIEW.W / 2, PLAY.y + PLAY.h * 0.52, "No keep yet — build one to defend your gem.", 15, COLORS.parchment)
          .setWordWrapWidth(280)
          .setAlign("center");
        // Ambient gem pulse even without a keep
        this.drawAmbientGem();
        return;
      }
      store.profile.hasKeep = true;
      const sk = buildKeepSprites(this, mine.keep.layout);
      // Soft gem pulse
      this.tweens.add({
        targets: sk.gemGlow,
        alpha: 0.55,
        scale: 1.15,
        duration: 1100,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      // Soft parallax: pieces drift a hair with pointer, gem counter-drifts
      const parallaxLayers: Phaser.GameObjects.GameObject[] = [
        sk.gemSprite,
        sk.gemGlow,
        ...sk.pieces.map((p) => p.sprite),
      ];
      // Cache base positions
      const bases = parallaxLayers.map((obj) => {
        const img = obj as Phaser.GameObjects.Image | Phaser.GameObjects.Arc;
        return { obj: img, x: img.x, y: img.y };
      });
      this.input.on("pointermove", (pointer: Phaser.Input.Pointer) => {
        const dx = (pointer.x - VIEW.W / 2) / VIEW.W;
        const dy = (pointer.y - VIEW.H / 2) / VIEW.H;
        for (let i = 0; i < bases.length; i++) {
          const b = bases[i]!;
          // Gem moves opposite the pieces for a cheap diorama parallax
          const depth = i < 2 ? -6 : 4;
          b.obj.setPosition(b.x + dx * depth, b.y + dy * depth * 0.6);
        }
      });
    } catch (err) {
      console.error("[Home] preview load failed:", err);
      this.drawAmbientGem();
    }
  }

  private drawAmbientGem(): void {
    const cx = VIEW.W / 2;
    const cy = PLAY.y + PLAY.h * 0.48;
    const glow = this.add.circle(cx, cy, 34, COLORS.gemGlow, 0.2).setDepth(3);
    const gem = this.add.image(cx, cy, "tex-gem").setDepth(4).setScale(1.2);
    this.tweens.add({
      targets: glow,
      alpha: 0.45,
      scale: 1.3,
      duration: 1200,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    this.tweens.add({
      targets: gem,
      y: cy - 6,
      duration: 1400,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private drawButtons(): void {
    const unread = store.profile.unreadRaids;
    const shotsLeft = store.profile.shotsLeft;
    const hasKeep = store.profile.hasKeep;

    // Animated "N RAIDS OVERNIGHT" badge when the night report is waiting
    if (unread > 0) {
      const badgeY = PLAY.y + 108;
      const badgeBg = this.add.graphics().setDepth(8);
      badgeBg.fillStyle(COLORS.tntRed, 1);
      badgeBg.fillRoundedRect(VIEW.W / 2 - 118, badgeY - 18, 236, 36, 10);
      badgeBg.lineStyle(2, COLORS.flagGold, 0.9);
      badgeBg.strokeRoundedRect(VIEW.W / 2 - 118, badgeY - 18, 236, 36, 10);

      const badgeTxt = this.add
        .text(VIEW.W / 2, badgeY, `${unread} RAID${unread === 1 ? "" : "S"} OVERNIGHT`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "14px",
          color: css(COLORS.parchment),
          fontStyle: "bold",
        })
        .setOrigin(0.5)
        .setDepth(9);

      this.tweens.add({
        targets: [badgeBg, badgeTxt],
        y: "+=5",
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
        .rectangle(VIEW.W / 2, badgeY, 236, 40, 0x000000, 0.001)
        .setDepth(10)
        .setInteractive({ useHandCursor: true });
      hit.on("pointerup", () => this.scene.start("NightReport"));
    }

    // CTA hierarchy: unread → Night Report is primary; else RAID A KEEP pulses
    const primaryY = HUD_Y + 36;
    const secondaryY = HUD_Y + 94;
    const tertiaryY = HUD_Y + 148;

    if (unread > 0) {
      // PRIMARY: Night Report
      const nr = button(this, VIEW.W / 2, primaryY, `WATCH NIGHT REPORT`, () => this.scene.start("NightReport"), {
        w: 300,
        fill: COLORS.tntRed,
        textColor: COLORS.parchment,
        icon: "tex-sword",
      });
      this.tweens.add({
        targets: nr,
        scale: 1.06,
        duration: 520,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });

      // Secondary: Raid
      const raidLabel = shotsLeft > 0 ? "RAID A KEEP" : "RAID (0 LEFT)";
      button(this, VIEW.W / 2, secondaryY, raidLabel, () => this.startRaid(), {
        w: 300,
        fill: COLORS.flagGold,
        size: 16,
      });
    } else {
      // PRIMARY: RAID A KEEP with pulse when shots remain
      const raidLabel = shotsLeft > 0 ? "RAID A KEEP" : "RAID (0 LEFT)";
      const raidBtn = button(this, VIEW.W / 2, primaryY, raidLabel, () => this.startRaid(), {
        icon: "tex-sword",
        w: 300,
        fill: shotsLeft > 0 ? COLORS.flagGold : COLORS.stoneGrey,
      });
      if (shotsLeft > 0) {
        this.tweens.add({
          targets: raidBtn,
          scale: 1.05,
          duration: 860,
          yoyo: true,
          repeat: -1,
          ease: "Sine.easeInOut",
        });
      }

      // Secondary report (quiet)
      button(this, VIEW.W / 2, secondaryY, "NIGHT REPORT", () => this.scene.start("NightReport"), {
        w: 300,
        fill: COLORS.parchmentLo,
        size: 15,
      });
    }

    // Tertiary row: EDIT + LEADERBOARD
    button(this, VIEW.W / 2 - 78, tertiaryY, "EDIT KEEP", () => this.scene.start("KeepEditor", { guided: !hasKeep }), {
      w: 142,
      h: 40,
      fill: COLORS.parchmentLo,
      size: 14,
    });
    button(this, VIEW.W / 2 + 78, tertiaryY, "RANKS", () => this.scene.start("Leaderboard"), {
      w: 142,
      h: 40,
      fill: COLORS.woodFrameHi,
      textColor: COLORS.parchment,
      size: 14,
    });
  }

  private async startRaid(): Promise<void> {
    if (store.profile.shotsLeft <= 0) {
      toast("No shots left today. Come back tomorrow.");
      return;
    }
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
