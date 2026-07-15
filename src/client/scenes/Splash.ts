/**
 * SplashScene (spec §2.2/§1.1): a ~1.5s branded wipe + "tap to start", warms
 * textures, then auto-advances to the routed scene. Skippable by tapping.
 */
import * as Phaser from "phaser";
import { paintBackground, title, label } from "../lib/ui";
import { COLORS, FONT_DISPLAY, css } from "../lib/palette";
import { VIEW } from "../lib/geom";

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
    paintBackground(this);
    title(this, "SIEGE");

    const big = this.add
      .text(VIEW.W / 2, VIEW.H * 0.4, "SIEGE", {
        fontFamily: FONT_DISPLAY,
        fontSize: "64px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setLetterSpacing(4)
      .setAlpha(0);
    big.setShadow(2, 3, css(COLORS.ink), 4, true, true);

    const sword = this.add.image(VIEW.W / 2, VIEW.H * 0.4 + 60, "tex-sword").setScale(1.6).setAlpha(0);
    const hint = label(this, VIEW.W / 2, VIEW.H * 0.72, "tap to start", 16, COLORS.parchment).setAlpha(0);

    this.tweens.add({ targets: big, alpha: 1, y: VIEW.H * 0.38, duration: 500, ease: "Back.out" });
    this.tweens.add({ targets: sword, alpha: 1, duration: 500, delay: 250 });
    this.tweens.add({ targets: hint, alpha: 1, duration: 400, delay: 700, yoyo: true, repeat: -1, hold: 300 });

    this.input.once("pointerdown", () => this.go());
    this.time.delayedCall(1500, () => this.go());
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
