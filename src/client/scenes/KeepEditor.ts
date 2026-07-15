/**
 * KeepEditorScene (spec §1.1/§2.2): drag pieces from a budget tray onto the
 * felt around your gem, rotate/delete, watch the budget meter, then PUT /keep.
 * Delight: cost chips, ghost preview, snap, shake on invalid, green flash on
 * publish. Guided first-build highlights 3 recommended pieces.
 */
import * as Phaser from "phaser";
import type { KeepLayout, PieceKind } from "../../shared/types";
import { PIECE_COST, KEEP_BUDGET_BASE } from "../../shared/constants";
import { PIECE_TEX, PIECE_LABEL, GEM_TEX, GEM_RADIUS, pieceBounds } from "../lib/pieces";
import { toScreen, toLocal, PLAY, VIEW, HUD_Y } from "../lib/geom";
import { paintBackground, title, label, button, toast, COLORS, css, FONT_BODY, FONT_DISPLAY } from "../lib/ui";
import { layoutCost, suggestedLayout, clampToPlay, randomSeed, MIN_PIECES, TRAY_ORDER } from "../lib/layouts";
import { store } from "../lib/store";
import { api } from "../lib/net";
import { markMission } from "../../shared/rewards";

type EditData = { guided?: boolean };
type Placed = { kind: PieceKind; sprite: Phaser.GameObjects.Image; angle: number };
type Drag = { placed: Placed; isNew: boolean; ghost?: Phaser.GameObjects.Image };

/** First-build: highlight these three cheap, useful pieces. */
const GUIDED_RECOMMENDED: PieceKind[] = ["wall", "bumper", "bastion"];

export class KeepEditor extends Phaser.Scene {
  private guided = false;
  private budget = KEEP_BUDGET_BASE;
  private seed = randomSeed();
  private placed: Placed[] = [];
  private gemSprite!: Phaser.GameObjects.Image;
  private gemGlow!: Phaser.GameObjects.Arc;
  private drag: Drag | null = null;
  private draggingGem = false;
  private selected: Placed | null = null;
  private controls: Phaser.GameObjects.Container | undefined;
  private meterText!: Phaser.GameObjects.Text;
  private guideBanner: Phaser.GameObjects.Text | undefined;
  private trayHighlights: Phaser.GameObjects.Graphics[] = [];
  private trayIcons: Map<PieceKind, Phaser.GameObjects.Image> = new Map();
  private publishBtn: Phaser.GameObjects.Container | undefined;
  private flashGfx: Phaser.GameObjects.Graphics | undefined;

  constructor() {
    super("KeepEditor");
  }

  init(data: EditData): void {
    this.guided = data?.guided ?? false;
    this.placed = [];
    this.drag = null;
    this.draggingGem = false;
    this.selected = null;
    this.trayHighlights = [];
    this.trayIcons = new Map();
    this.publishBtn = undefined;
    this.guideBanner = undefined;
    this.flashGfx = undefined;
  }

  create(): void {
    paintBackground(this);
    title(this, this.guided ? "FIRST KEEP" : "BUILD KEEP");
    this.meterText = label(this, VIEW.W / 2, PLAY.y + 22, "", 15, COLORS.parchment);
    this.buildTray();
    this.input.on("pointermove", this.onMove, this);
    this.input.on("pointerup", this.onUp, this);
    this.loadInitial();

    this.publishBtn = button(this, VIEW.W / 2, HUD_Y + 110, "PUBLISH", () => this.publish(), {
      icon: "tex-sword",
      w: 220,
    });
    button(this, VIEW.W / 2, HUD_Y + 162, "HOME", () => this.scene.start("Home"), {
      w: 160,
      h: 34,
      fill: COLORS.parchmentLo,
      size: 14,
    });

    if (this.guided) {
      this.guideBanner = this.add
        .text(VIEW.W / 2, PLAY.y + 48, "PLACE 3 PIECES TO GO LIVE", {
          fontFamily: FONT_DISPLAY,
          fontSize: "14px",
          color: css(COLORS.flagGold),
          fontStyle: "bold",
          letterSpacing: 1,
        })
        .setOrigin(0.5)
        .setDepth(20);
      this.tweens.add({
        targets: this.guideBanner,
        alpha: 0.55,
        duration: 600,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      this.highlightRecommended();
    }
  }

  private async loadInitial(): Promise<void> {
    let layout: KeepLayout;
    if (this.guided) {
      // Guided: start EMPTY so the player places the 3 recommended pieces.
      // Suggested layout is still available as a soft "fill" if they want it later.
      layout = { seed: randomSeed(), gem: { x: 170, y: 320 }, pieces: [] };
    } else {
      try {
        const mine = await api.getMyKeep();
        if (mine.keep) {
          layout = mine.keep.layout;
          this.budget = mine.keep.budget;
        } else {
          layout = suggestedLayout();
        }
      } catch (err) {
        console.error("[KeepEditor] load failed:", err);
        layout = suggestedLayout();
      }
    }
    this.seed = layout.seed;
    this.buildGem(layout.gem.x, layout.gem.y);
    for (const p of layout.pieces) this.addPlaced(p.kind, toScreen(p.x, p.y), p.angle);
    this.refreshMeter();
    if (this.guided) {
      toast("Tap the glowing pieces. Place 3 to go live.");
    }
  }

  // ---------- gem ----------

  private buildGem(lx: number, ly: number): void {
    const s = toScreen(lx, ly);
    this.gemGlow = this.add.circle(s.x, s.y, 29, COLORS.gemGlow, 0.22).setDepth(9);
    const gemDim = GEM_RADIUS * 2 + 16;
    this.gemSprite = this.add.image(s.x, s.y, GEM_TEX).setDepth(10).setDisplaySize(gemDim, gemDim);
    this.gemSprite.setInteractive({ useHandCursor: true });
    this.gemSprite.on("pointerdown", () => {
      this.draggingGem = true;
      this.select(null);
    });
    this.tweens.add({
      targets: this.gemGlow,
      alpha: 0.4,
      scale: 1.12,
      duration: 1000,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  // ---------- tray ----------

  private buildTray(): void {
    const n = TRAY_ORDER.length;
    const gap = (VIEW.W - 16) / n;
    // Tray wood plank behind icons
    const plank = this.add.graphics().setDepth(5);
    plank.fillStyle(COLORS.woodFrameLo, 0.85);
    plank.fillRoundedRect(6, HUD_Y + 6, VIEW.W - 12, 58, 10);
    plank.lineStyle(1.5, COLORS.woodFrameHi, 0.6);
    plank.strokeRoundedRect(6, HUD_Y + 6, VIEW.W - 12, 58, 10);

    TRAY_ORDER.forEach((kind, i) => {
      const x = 8 + gap * (i + 0.5);
      const y = HUD_Y + 28;

      // Cost chip under icon
      const chip = this.add.graphics().setDepth(6);
      chip.fillStyle(COLORS.ink, 0.7);
      chip.fillRoundedRect(x - 14, y + 14, 28, 14, 4);
      this.add
        .text(x, y + 21, `${PIECE_COST[kind]}`, {
          fontFamily: FONT_BODY,
          fontSize: "11px",
          color: css(COLORS.flagGold),
          fontStyle: "bold",
        })
        .setOrigin(0.5)
        .setDepth(7);

      const b = pieceBounds(kind);
      const ico = this.add.image(x, y, PIECE_TEX[kind]).setDepth(7).setDisplaySize(b.w, b.h);
      const maxDim = Math.max(b.w, b.h);
      if (maxDim > 30) ico.setScale(30 / maxDim);
      ico.setInteractive({ useHandCursor: true });
      ico.on("pointerdown", (pointer: Phaser.Input.Pointer) => this.spawnFromTray(kind, pointer));
      ico.on("pointerover", () => {
        this.tweens.add({ targets: ico, scale: ico.scaleX * 1.12, duration: 80 });
      });
      ico.on("pointerout", () => {
        const max = Math.max(b.w, b.h);
        const base = max > 30 ? 30 / max : 1;
        this.tweens.add({ targets: ico, scale: base, duration: 80 });
      });
      this.trayIcons.set(kind, ico);
    });
  }

  private highlightRecommended(): void {
    for (const kind of GUIDED_RECOMMENDED) {
      const ico = this.trayIcons.get(kind);
      if (!ico) continue;
      const ring = this.add.graphics().setDepth(6);
      ring.lineStyle(2.5, COLORS.flagGold, 0.95);
      ring.strokeCircle(ico.x, ico.y, 20);
      this.trayHighlights.push(ring);
      this.tweens.add({
        targets: ring,
        alpha: 0.35,
        duration: 480,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      this.tweens.add({
        targets: ico,
        scale: ico.scaleX * 1.15,
        duration: 480,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }
  }

  private clearTrayHighlights(): void {
    for (const h of this.trayHighlights) h.destroy();
    this.trayHighlights = [];
    // Reset icon scales
    for (const [kind, ico] of this.trayIcons) {
      const b = pieceBounds(kind);
      const max = Math.max(b.w, b.h);
      ico.setScale(max > 30 ? 30 / max : 1);
      this.tweens.killTweensOf(ico);
    }
  }

  private spawnFromTray(kind: PieceKind, pointer: Phaser.Input.Pointer): void {
    if (this.currentCost() + PIECE_COST[kind] > this.budget) {
      toast(`Not enough Stone for ${PIECE_LABEL[kind]}.`);
      this.shakeTrayIcon(kind);
      return;
    }
    const placed = this.addPlaced(kind, { x: pointer.x, y: Math.min(pointer.y, PLAY.y + PLAY.h - 20) }, 0);
    // Ghost preview sibling at lower alpha while dragging
    const b = pieceBounds(kind);
    const ghost = this.add
      .image(placed.sprite.x, placed.sprite.y, PIECE_TEX[kind])
      .setDepth(12)
      .setAlpha(0.4)
      .setTint(COLORS.flagGold)
      .setRotation(placed.angle)
      .setDisplaySize(b.w, b.h);
    ghost.setScale(placed.sprite.scaleX * 1.08);
    this.drag = { placed, isNew: true, ghost };
    this.select(placed);
    this.refreshMeter();
  }

  private shakeTrayIcon(kind: PieceKind): void {
    const ico = this.trayIcons.get(kind);
    if (!ico) return;
    const baseX = ico.x;
    this.tweens.add({
      targets: ico,
      x: baseX + 5,
      duration: 45,
      yoyo: true,
      repeat: 4,
      onComplete: () => ico.setX(baseX),
    });
  }

  // ---------- placed pieces ----------

  private addPlaced(kind: PieceKind, screen: { x: number; y: number }, angle: number): Placed {
    const clampedLocal = clampToPlay(toLocal(screen.x, screen.y).x, toLocal(screen.x, screen.y).y);
    const s = toScreen(clampedLocal.x, clampedLocal.y);
    const b = pieceBounds(kind);
    const sprite = this.add
      .image(s.x, s.y, PIECE_TEX[kind])
      .setDepth(11)
      .setRotation(angle)
      .setDisplaySize(b.w, b.h);
    sprite.setInteractive({ useHandCursor: true });
    const placed: Placed = { kind, sprite, angle };
    sprite.on("pointerdown", () => {
      // Ghost for re-drag
      const ghost = this.add
        .image(sprite.x, sprite.y, PIECE_TEX[kind])
        .setDepth(12)
        .setAlpha(0.35)
        .setTint(COLORS.flagGold)
        .setRotation(angle)
        .setDisplaySize(b.w, b.h);
      ghost.setScale(sprite.scaleX * 1.08);
      this.drag = { placed, isNew: false, ghost };
      this.select(placed);
    });
    this.placed.push(placed);
    this.onPlacedCountChanged();
    return placed;
  }

  private onPlacedCountChanged(): void {
    if (!this.guided) return;
    const n = this.placed.length;
    if (this.guideBanner) {
      if (n >= MIN_PIECES) {
        this.guideBanner.setText("READY — HIT PUBLISH");
        this.guideBanner.setColor(css(COLORS.boardFeltHi));
        this.clearTrayHighlights();
        // Pulse publish
        if (this.publishBtn) {
          this.tweens.add({
            targets: this.publishBtn,
            scale: 1.08,
            duration: 420,
            yoyo: true,
            repeat: -1,
            ease: "Sine.easeInOut",
          });
        }
      } else {
        this.guideBanner.setText(`PLACE ${MIN_PIECES - n} MORE TO GO LIVE`);
      }
    }
  }

  private onMove(pointer: Phaser.Input.Pointer): void {
    if (this.draggingGem) {
      const l = clampToPlay(toLocal(pointer.x, pointer.y).x, toLocal(pointer.x, pointer.y).y);
      const s = toScreen(l.x, l.y);
      this.gemSprite.setPosition(s.x, s.y);
      this.gemGlow.setPosition(s.x, s.y);
      return;
    }
    if (!this.drag) return;
    // Snap-ish: clamp to play, ghost trails slightly behind for depth
    const l = clampToPlay(toLocal(pointer.x, pointer.y).x, toLocal(pointer.x, pointer.y).y);
    const s = toScreen(l.x, l.y);
    this.drag.placed.sprite.setPosition(s.x, s.y);
    if (this.drag.ghost) {
      // Ghost sits at snapped cell-ish position (rounded to 4px grid)
      const gx = Math.round(s.x / 4) * 4;
      const gy = Math.round(s.y / 4) * 4;
      this.drag.ghost.setPosition(gx, gy);
      this.drag.ghost.setRotation(this.drag.placed.angle);
    }
    this.positionControls();
  }

  private onUp(): void {
    this.draggingGem = false;
    if (this.drag) {
      // Snap piece to ghost grid if present
      if (this.drag.ghost) {
        const gx = this.drag.ghost.x;
        const gy = this.drag.ghost.y;
        // Validate inside play
        const local = toLocal(gx, gy);
        if (local.x < 0 || local.y < 0 || local.x > PLAY.w || local.y > PLAY.h) {
          this.shakeSprite(this.drag.placed.sprite);
          // Bounce back to clamped
          const c = clampToPlay(local.x, local.y);
          const s = toScreen(c.x, c.y);
          this.drag.placed.sprite.setPosition(s.x, s.y);
        } else {
          this.drag.placed.sprite.setPosition(gx, gy);
          // Soft green flash on valid drop
          this.flashAt(gx, gy, COLORS.boardFeltHi);
        }
        this.drag.ghost.destroy();
      }
      this.positionControls();
      this.drag = null;
    }
  }

  private shakeSprite(sprite: Phaser.GameObjects.Image): void {
    const baseX = sprite.x;
    this.tweens.add({
      targets: sprite,
      x: baseX + 6,
      duration: 40,
      yoyo: true,
      repeat: 5,
      onComplete: () => sprite.setX(baseX),
    });
    this.cameras.main.shake(120, 0.006);
  }

  private flashAt(x: number, y: number, color: number): void {
    this.flashGfx?.destroy();
    const g = this.add.graphics().setDepth(25);
    g.fillStyle(color, 0.45);
    g.fillCircle(x, y, 22);
    this.flashGfx = g;
    this.tweens.add({
      targets: g,
      alpha: 0,
      scale: 1.6,
      duration: 280,
      onComplete: () => {
        g.destroy();
        if (this.flashGfx === g) this.flashGfx = undefined;
      },
    });
  }

  private flashScreen(color: number): void {
    const g = this.add.graphics().setDepth(40).setAlpha(0);
    g.fillStyle(color, 0.4);
    g.fillRect(0, 0, VIEW.W, VIEW.H);
    this.tweens.add({
      targets: g,
      alpha: 1,
      duration: 90,
      yoyo: true,
      hold: 80,
      onComplete: () => g.destroy(),
    });
  }

  // ---------- selection controls ----------

  private select(placed: Placed | null): void {
    this.selected = placed;
    this.controls?.destroy();
    this.controls = undefined;
    if (!placed) return;
    const c = this.add.container(0, 0).setDepth(30);
    const rl = button(this, 0, 0, "<", () => this.rotate(-1), { w: 34, h: 30, size: 16, fill: COLORS.parchmentLo });
    const del = button(this, 0, 0, "X", () => this.remove(), {
      w: 34,
      h: 30,
      size: 15,
      fill: COLORS.tntRed,
      textColor: COLORS.parchment,
    });
    const rr = button(this, 0, 0, ">", () => this.rotate(1), { w: 34, h: 30, size: 16, fill: COLORS.parchmentLo });
    rl.setX(-42);
    rr.setX(42);
    c.add([rl, del, rr]);
    this.controls = c;
    this.positionControls();
  }

  private positionControls(): void {
    if (!this.controls || !this.selected) return;
    const s = this.selected.sprite;
    const y = Math.max(PLAY.y + 26, s.y - 34);
    this.controls.setPosition(s.x, y);
  }

  private rotate(dir: number): void {
    if (!this.selected) return;
    this.selected.angle += (dir * Math.PI) / 12;
    this.selected.sprite.setRotation(this.selected.angle);
  }

  private remove(): void {
    if (!this.selected) return;
    const target = this.selected;
    target.sprite.destroy();
    this.placed = this.placed.filter((p) => p !== target);
    this.select(null);
    this.refreshMeter();
    this.onPlacedCountChanged();
  }

  // ---------- budget & publish ----------

  private currentCost(): number {
    return this.placed.reduce((sum, p) => sum + PIECE_COST[p.kind], 0);
  }

  private refreshMeter(): void {
    const cost = this.currentCost();
    const over = cost > this.budget;
    this.meterText.setText(`Stone  ${cost} / ${this.budget}`);
    this.meterText.setColor(css(over ? COLORS.tntRed : COLORS.parchment));
  }

  private toLayout(): KeepLayout {
    const gemLocal = toLocal(this.gemSprite.x, this.gemSprite.y);
    return {
      seed: this.seed,
      gem: { x: gemLocal.x, y: gemLocal.y },
      pieces: this.placed.map((p) => {
        const l = toLocal(p.sprite.x, p.sprite.y);
        return { kind: p.kind, x: l.x, y: l.y, angle: p.angle };
      }),
    };
  }

  private async publish(): Promise<void> {
    const layout = this.toLayout();
    if (layout.pieces.length < MIN_PIECES) {
      toast(`Place at least ${MIN_PIECES} pieces to defend your gem.`);
      // Shake the guide banner / publish
      if (this.guideBanner) this.shakeText(this.guideBanner);
      if (this.publishBtn) {
        const baseX = this.publishBtn.x;
        this.tweens.add({
          targets: this.publishBtn,
          x: baseX + 6,
          duration: 40,
          yoyo: true,
          repeat: 4,
          onComplete: () => this.publishBtn?.setX(baseX),
        });
      }
      this.cameras.main.shake(140, 0.008);
      return;
    }
    if (layoutCost(layout.pieces) > this.budget) {
      toast("Over budget — remove a piece.");
      this.cameras.main.shake(140, 0.008);
      return;
    }
    try {
      const resp = await api.putKeep(layout);
      store.profile.hasKeep = true;
      this.budget = resp.keep.budget;
      markMission("fortify");
      // Green flash victory + fortify mission clear
      this.flashScreen(COLORS.boardFeltHi);
      toast("Keep published! Fortify mission cleared.");
      this.time.delayedCall(380, () => this.scene.start("Home"));
    } catch (err) {
      console.error("[KeepEditor] publish failed:", err);
      toast("Could not publish keep. Try again.");
      this.cameras.main.shake(160, 0.01);
    }
  }

  private shakeText(t: Phaser.GameObjects.Text): void {
    const baseX = t.x;
    this.tweens.add({
      targets: t,
      x: baseX + 5,
      duration: 40,
      yoyo: true,
      repeat: 4,
      onComplete: () => t.setX(baseX),
    });
  }
}
