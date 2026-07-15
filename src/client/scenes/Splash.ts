/**
 * SplashScene (spec §2.2/§1.1): branded wipe + animated mini-keep identity,
 * "TAP TO RAID" / overnight raid hook copy, then auto-advance. Skippable.
 */
import * as Phaser from "phaser";
import { paintBackground, title, COLORS, css, FONT_DISPLAY, FONT_BODY } from "../lib/ui";
import { VIEW } from "../lib/geom";
import { store } from "../lib/store";
import { sfx } from "../lib/sfx";

export type SplashData = { nextKey: string; nextData?: object };

export class Splash extends Phaser.Scene {
  private advanced = false;
  private next: SplashData = { nextKey: "Home" };

  constructor() {
    super("Splash");
  }

  init(data: SplashData): void {
    if (data && data.nextKey) this.next = data;
  }

  create(): void {
    // Dimmed rich bg sits behind the brand mark and mini-keep
    paintBackground(this);
    if (this.textures.exists("art-bg")) {
      const dim = this.add.graphics().setDepth(-15);
      dim.fillStyle(0x120e0c, 0.22);
      dim.fillRect(0, 0, VIEW.W, VIEW.H);
    }
    title(this, "SIEGE");
    sfx.unlock();

    // Logo mark at top when loaded; gold wordmark fallback otherwise
    let brand: Phaser.GameObjects.GameObject;
    if (this.textures.exists("art-logo")) {
      const logo = this.add
        .image(VIEW.W / 2, VIEW.H * 0.18, "art-logo")
        .setOrigin(0.5)
        .setDisplaySize(168, 168)
        .setAlpha(0)
        .setDepth(6);
      brand = logo;
    } else {
      const big = this.add
        .text(VIEW.W / 2, VIEW.H * 0.22, "SIEGE", {
          fontFamily: FONT_DISPLAY,
          fontSize: "56px",
          color: css(COLORS.flagGold),
          fontStyle: "bold",
        })
        .setOrigin(0.5)
        .setLetterSpacing(4)
        .setAlpha(0);
      big.setShadow(2, 3, css(COLORS.ink), 4, true, true);
      brand = big;
    }

    this.drawMiniKeep();

    const hook = this.hookCopy();
    const hookTxt = this.add
      .text(VIEW.W / 2, VIEW.H * 0.62, hook.line, {
        fontFamily: FONT_BODY,
        fontSize: "16px",
        color: css(COLORS.parchment),
        align: "center",
        wordWrap: { width: 300 },
      })
      .setOrigin(0.5)
      .setAlpha(0)
      .setDepth(5);

    const cta = this.add
      .text(VIEW.W / 2, VIEW.H * 0.72, hook.cta, {
        fontFamily: FONT_DISPLAY,
        fontSize: "26px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 4,
      })
      .setOrigin(0.5)
      .setAlpha(0)
      .setDepth(5);

    const sword = this.add.image(VIEW.W / 2, VIEW.H * 0.52, "tex-sword").setScale(1.4).setAlpha(0).setDepth(4);

    this.tweens.add({
      targets: brand,
      alpha: 1,
      y: this.textures.exists("art-logo") ? VIEW.H * 0.17 : VIEW.H * 0.2,
      duration: 480,
      ease: "Back.out",
    });
    this.tweens.add({ targets: sword, alpha: 0.85, duration: 400, delay: 200 });
    this.tweens.add({ targets: hookTxt, alpha: 1, duration: 350, delay: 450 });
    this.tweens.add({
      targets: cta,
      alpha: 1,
      scale: { from: 0.9, to: 1 },
      duration: 400,
      delay: 600,
      ease: "Back.out",
    });
    this.tweens.add({
      targets: cta,
      scale: 1.06,
      duration: 700,
      yoyo: true,
      repeat: -1,
      delay: 1000,
      ease: "Sine.easeInOut",
    });

    this.input.once("pointerdown", () => {
      sfx.unlock();
      sfx.click();
      this.go();
    });
    // Short auto-advance only (critics hated 1.6s brand tax). Tap still wins.
    this.time.delayedCall(500, () => this.go());
  }

  private hookCopy(): { line: string; cta: string } {
    const unread = store.profile?.unreadRaids ?? 0;
    const shots = store.profile?.shotsLeft ?? 0;
    const salt = (store.profile?.username?.length ?? 0) + unread + Math.floor(Date.now() / 60_000);

    if (this.next.nextKey === "NightReport" || unread > 0) {
      const hooks = [
        unread > 0 ? `${unread} RAIDS OVERNIGHT. Your gem is trembling.` : "Overnight siege footage ready.",
        unread > 0 ? `${unread} raiders knocked. Watch who breached you.` : "While you were gone…",
        unread > 0 ? `Night Report: ${unread} siege${unread === 1 ? "" : "s"}. Revenge is waiting.` : "Your walls have stories.",
      ];
      return {
        line: hooks[salt % hooks.length]!,
        cta: "TAP TO WATCH",
      };
    }
    if (this.next.nextKey === "Raid") {
      const hooks = [
        "A seed keep waits undefended. One thumb. Three shots.",
        "Their gem is glowing. Three stones. Make it count.",
        "Cold open: slingshot armed. Crack a keep.",
      ];
      return {
        line: hooks[salt % hooks.length]!,
        cta: "TAP TO RAID",
      };
    }
    const held = [
      `Your keep held. ${shots} raid${shots === 1 ? "" : "s"} left. Go hunting.`,
      "Build traps. Raid keeps. Come back for the Night Report.",
      "Walls quiet. Someone's gem is waiting.",
    ];
    return {
      line: held[salt % held.length]!,
      cta: "TAP TO CONTINUE",
    };
  }

  /** Animated mini-keep silhouette with pulsing gem for feed-card identity. */
  private drawMiniKeep(): void {
    const cx = VIEW.W / 2;
    const baseY = VIEW.H * 0.42;
    const g = this.add.graphics().setDepth(3);

    // felt disc behind keep
    g.fillStyle(COLORS.boardFelt, 1);
    g.fillCircle(cx, baseY + 18, 72);
    g.lineStyle(3, COLORS.ink, 0.5);
    g.strokeCircle(cx, baseY + 18, 72);

    // walls
    g.fillStyle(COLORS.stoneGrey, 1);
    g.lineStyle(2, COLORS.ink, 0.85);
    g.fillRect(cx - 48, baseY - 8, 96, 36);
    g.strokeRect(cx - 48, baseY - 8, 96, 36);
    g.fillRect(cx - 58, baseY - 22, 16, 50);
    g.strokeRect(cx - 58, baseY - 22, 16, 50);
    g.fillRect(cx + 42, baseY - 22, 16, 50);
    g.strokeRect(cx + 42, baseY - 22, 16, 50);
    g.fillRect(cx - 8, baseY - 36, 16, 64);
    g.strokeRect(cx - 8, baseY - 36, 16, 64);

    // battlements
    g.fillStyle(COLORS.stoneShadow, 1);
    for (const ox of [-58, -46, 42, 54]) {
      g.fillRect(cx + ox, baseY - 28, 6, 8);
    }

    // flag (graphics triangle, flaps via scaleX)
    const flag = this.add.graphics().setDepth(4);
    flag.fillStyle(COLORS.flagGold, 1);
    flag.fillTriangle(cx + 2, baseY - 58, cx + 20, baseY - 48, cx + 2, baseY - 38);
    flag.lineStyle(1.5, COLORS.ink, 0.9);
    flag.strokeTriangle(cx + 2, baseY - 58, cx + 20, baseY - 48, cx + 2, baseY - 38);
    this.tweens.add({
      targets: flag,
      scaleX: { from: 1, to: 0.78 },
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

    // gem body + glow (pulse)
    const glow = this.add.image(cx, baseY + 6, "tex-gem").setDepth(5).setScale(1.35).setAlpha(0.35);
    const gem = this.add.image(cx, baseY + 6, "tex-gem").setDepth(6).setScale(0.95);
    this.tweens.add({
      targets: glow,
      scale: { from: 1.2, to: 1.7 },
      alpha: { from: 0.25, to: 0.55 },
      duration: 850,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    this.tweens.add({
      targets: gem,
      scale: { from: 0.92, to: 1.05 },
      duration: 850,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

    // soft float of gem + glow (keep walls stay planted)
    this.tweens.add({
      targets: [gem, glow],
      y: "-=6",
      duration: 1400,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

    // rim highlight on felt
    const rim = this.add.graphics().setDepth(2);
    rim.lineStyle(2, COLORS.boardFeltHi, 0.5);
    rim.strokeCircle(cx, baseY + 18, 76);
    this.tweens.add({
      targets: rim,
      alpha: { from: 0.35, to: 0.85 },
      duration: 1100,
      yoyo: true,
      repeat: -1,
    });
  }

  private go(): void {
    if (this.advanced) return;
    this.advanced = true;
    this.cameras.main.fadeOut(180, 43, 34, 51);
    this.cameras.main.once("camerafadeoutcomplete", () => {
      this.scene.start(this.next.nextKey, this.next.nextData);
    });
  }
}
