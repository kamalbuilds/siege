/**
 * SIEGE — shared UI kit in the "Tabletop Keep" style (spec §10.3). Wood frame,
 * parchment title strip, felt play-area, gold CTAs, Cinzel/Fredoka type.
 * All portrait-first inside 390x844, never scrolls.
 */
import * as Phaser from "phaser";
import { showToast } from "@devvit/web/client";
import { COLORS, css, FONT_DISPLAY, FONT_BODY } from "./palette";
import { VIEW, PLAY, TITLE_STRIP_H, HUD_Y } from "./geom";
import { sfx } from "./sfx";

export function toast(msg: string): void {
  try {
    showToast(msg);
  } catch {
    console.error("[ui] toast failed:", msg);
  }
}

/** Paints the three bands + wood frame. Call first in every scene's create(). */
export function paintBackground(scene: Phaser.Scene): void {
  if (scene.textures.exists("art-bg")) {
    // Cover-style rich tabletop photo; vignette keeps felt/frame readable
    const bg = scene.add.image(VIEW.W / 2, VIEW.H / 2, "art-bg");
    const tw = bg.width || VIEW.W;
    const th = bg.height || VIEW.H;
    const cover = Math.max(VIEW.W / tw, VIEW.H / th);
    bg.setScale(cover).setDepth(-20);
    const vig = scene.add.graphics().setDepth(-19);
    vig.fillStyle(0x1a1210, 0.42);
    vig.fillRect(0, 0, VIEW.W, VIEW.H);
    // Soft edge darken so wood frame still reads as a tabletop border
    vig.fillStyle(0x0d0806, 0.28);
    vig.fillRect(0, 0, VIEW.W, 48);
    vig.fillRect(0, VIEW.H - 56, VIEW.W, 56);
    vig.fillRect(0, 0, 18, VIEW.H);
    vig.fillRect(VIEW.W - 18, 0, 18, VIEW.H);
  } else {
    // wood everywhere (fills side margins & frame)
    const wood = scene.add.image(VIEW.W / 2, VIEW.H / 2, "tex-wood");
    wood.setDisplaySize(VIEW.W, VIEW.H);
  }
  // felt play-area (gameplay surface stays legible over photo or procedural wood)
  const felt = scene.add.image(PLAY.x + PLAY.w / 2, PLAY.y + PLAY.h / 2, "tex-felt");
  felt.setDisplaySize(PLAY.w, PLAY.h);
  // inner frame shadow around felt
  const fg = scene.add.graphics();
  fg.lineStyle(4, COLORS.woodFrameLo, 0.9);
  fg.strokeRect(PLAY.x - 2, PLAY.y - 2, PLAY.w + 4, PLAY.h + 4);
  fg.lineStyle(2, COLORS.woodFrameHi, 0.6);
  fg.strokeRect(PLAY.x - 5, PLAY.y - 5, PLAY.w + 10, PLAY.h + 10);
  // parchment title strip
  const par = scene.add.image(VIEW.W / 2, TITLE_STRIP_H / 2, "tex-parchment");
  par.setDisplaySize(VIEW.W - 12, TITLE_STRIP_H - 8);
  // HUD highlight seam
  const hg = scene.add.graphics();
  hg.fillStyle(COLORS.woodFrameHi, 0.4);
  hg.fillRect(0, HUD_Y, VIEW.W, 3);
}

export function title(scene: Phaser.Scene, text: string): Phaser.GameObjects.Text {
  return scene.add
    .text(VIEW.W / 2, TITLE_STRIP_H / 2, text, {
      fontFamily: FONT_DISPLAY,
      fontSize: "30px",
      color: css(COLORS.ink),
      fontStyle: "bold",
    })
    .setOrigin(0.5)
    .setLetterSpacing(2);
}

export function label(
  scene: Phaser.Scene,
  x: number,
  y: number,
  text: string,
  size = 15,
  color: number = COLORS.ink
): Phaser.GameObjects.Text {
  return scene.add
    .text(x, y, text, { fontFamily: FONT_BODY, fontSize: `${size}px`, color: css(color) })
    .setOrigin(0.5);
}

export type ButtonOpts = {
  w?: number;
  h?: number;
  fill?: number;
  textColor?: number;
  icon?: string;
  size?: number;
  /** One-line power-fantasy subtitle under the verb (King of Thieves style). */
  subtitle?: string;
  subtitleColor?: number;
};

/** Gold/wood CTA button. Returns the container; wires pointer + hover + press. */
export function button(
  scene: Phaser.Scene,
  x: number,
  y: number,
  text: string,
  onClick: () => void,
  opts: ButtonOpts = {}
): Phaser.GameObjects.Container {
  const w = opts.w ?? 200;
  const h = opts.h ?? 48;
  const fill = opts.fill ?? COLORS.flagGold;
  const hasSub = Boolean(opts.subtitle);
  const c = scene.add.container(x, y);
  const g = scene.add.graphics();
  g.fillStyle(COLORS.woodFrameLo, 1);
  g.fillRoundedRect(-w / 2, -h / 2 + 2, w, h, 10);
  g.fillStyle(fill, 1);
  g.fillRoundedRect(-w / 2, -h / 2, w, h - 2, 10);
  g.fillStyle(0xffffff, 0.22);
  g.fillRoundedRect(-w / 2 + 3, -h / 2 + 3, w - 6, h * 0.34, 8);
  g.lineStyle(2, COLORS.ink, 0.7);
  g.strokeRoundedRect(-w / 2, -h / 2, w, h - 2, 10);
  c.add(g);

  let tx = 0;
  const iconY = hasSub ? -8 : 0;
  if (opts.icon) {
    const ico = scene.add.image(-w / 2 + 26, iconY, opts.icon).setScale(hasSub ? 1.15 : 1);
    c.add(ico);
    tx = 14;
  }
  const titleY = hasSub ? -9 : 0;
  const t = scene.add
    .text(tx, titleY, text, {
      fontFamily: FONT_DISPLAY,
      fontSize: `${opts.size ?? 19}px`,
      color: css(opts.textColor ?? COLORS.ink),
      fontStyle: "bold",
    })
    .setOrigin(0.5);
  c.add(t);

  if (opts.subtitle) {
    const sub = scene.add
      .text(tx, 12, opts.subtitle, {
        fontFamily: FONT_BODY,
        fontSize: "12px",
        color: css(opts.subtitleColor ?? COLORS.ink),
      })
      .setOrigin(0.5)
      .setAlpha(0.78);
    c.add(sub);
  }

  // Min 44px one-thumb targets (mobile). Use pointerup so Devvit webview
  // scroll/drag does not swallow the action (BUILD YOUR KEEP was dead).
  const hitH = Math.max(h, 48);
  const hitW = Math.max(w, 48);
  c.setSize(hitW, hitH);
  c.setInteractive(
    new Phaser.Geom.Rectangle(-hitW / 2, -hitH / 2, hitW, hitH),
    Phaser.Geom.Rectangle.Contains
  );
  if (c.input) c.input.cursor = "pointer";
  c.on("pointerover", () => scene.tweens.add({ targets: c, scale: 1.05, duration: 90 }));
  c.on("pointerout", () => scene.tweens.add({ targets: c, scale: 1, duration: 90 }));
  let armed = false;
  c.on("pointerdown", () => {
    armed = true;
    sfx.unlock();
    sfx.click();
    scene.tweens.add({ targets: c, scale: 0.94, duration: 60 });
  });
  c.on("pointerup", () => {
    scene.tweens.add({ targets: c, scale: 1, duration: 60 });
    if (!armed) return;
    armed = false;
    onClick();
  });
  c.on("pointerupoutside", () => {
    armed = false;
    scene.tweens.add({ targets: c, scale: 1, duration: 60 });
  });
  return c;
}

/** A gem-HP bar (spec §3.4/§4.3). update(hp,max) redraws the fill. */
export class HpBar {
  private readonly g: Phaser.GameObjects.Graphics;
  private readonly txt: Phaser.GameObjects.Text;
  private readonly w = 150;
  private readonly h = 12;
  constructor(
    scene: Phaser.Scene,
    private readonly x: number,
    private readonly y: number
  ) {
    this.g = scene.add.graphics();
    this.txt = scene.add
      .text(x, y - 14, "GEM", { fontFamily: FONT_BODY, fontSize: "12px", color: css(COLORS.parchment) })
      .setOrigin(0.5);
    this.update(1, 1);
  }
  update(hp: number, max: number): void {
    const frac = max > 0 ? Phaser.Math.Clamp(hp / max, 0, 1) : 0;
    const g = this.g;
    g.clear();
    g.fillStyle(COLORS.ink, 0.6);
    g.fillRoundedRect(this.x - this.w / 2 - 2, this.y - 2, this.w + 4, this.h + 4, 4);
    g.fillStyle(COLORS.stoneShadow, 1);
    g.fillRoundedRect(this.x - this.w / 2, this.y, this.w, this.h, 3);
    const col = frac > 0.5 ? COLORS.gemAmethyst : frac > 0.2 ? COLORS.flagGold : COLORS.tntRed;
    g.fillStyle(col, 1);
    g.fillRoundedRect(this.x - this.w / 2, this.y, Math.max(2, this.w * frac), this.h, 3);
    this.txt.setText(`GEM ${Math.max(0, Math.ceil(hp))}/${max}`);
  }
  setVisible(v: boolean): void {
    this.g.setVisible(v);
    this.txt.setVisible(v);
  }
  destroy(): void {
    this.g.destroy();
    this.txt.destroy();
  }
}

/** Small pill showing "u/name" plus an AI keep-lord gear badge when needed. */
export function attackerBadge(
  scene: Phaser.Scene,
  x: number,
  y: number,
  name: string,
  isAi: boolean
): Phaser.GameObjects.Container {
  const c = scene.add.container(x, y);
  const t = scene.add
    .text(0, 0, isAi ? name : `u/${name}`, {
      fontFamily: FONT_BODY,
      fontSize: "14px",
      color: css(COLORS.parchment),
    })
    .setOrigin(0, 0.5);
  c.add(t);
  if (isAi) {
    const badge = scene.add.image(-16, 0, "tex-badge-ai").setDisplaySize(18, 18);
    c.add(badge);
    const tag = scene.add
      .text(t.width + 6, 0, "AI KEEP-LORD", {
        fontFamily: FONT_BODY,
        fontSize: "10px",
        color: css(COLORS.flagGold),
      })
      .setOrigin(0, 0.5);
    c.add(tag);
  }
  return c;
}

export { COLORS, css, FONT_DISPLAY, FONT_BODY };
