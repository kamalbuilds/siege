/**
 * KeepEditorScene (spec §1.1/§2.2): drag pieces from a budget tray onto the
 * felt around your gem, rotate/delete, watch the budget meter, then PUT /keep.
 * Guided first-build pre-fills a suggested layout you can accept or modify.
 */
import * as Phaser from "phaser";
import type { KeepLayout, PieceKind } from "../../shared/types";
import { PIECE_COST, KEEP_BUDGET_BASE } from "../../shared/constants";
import { PIECE_TEX, PIECE_LABEL } from "../lib/pieces";
import { toScreen, toLocal, PLAY, VIEW, HUD_Y } from "../lib/geom";
import { paintBackground, title, label, button, toast, COLORS, css, FONT_BODY } from "../lib/ui";
import { layoutCost, suggestedLayout, clampToPlay, randomSeed, MIN_PIECES, TRAY_ORDER } from "../lib/layouts";
import { store } from "../lib/store";
import { api } from "../lib/net";

type EditData = { guided?: boolean };
type Placed = { kind: PieceKind; sprite: Phaser.GameObjects.Image; angle: number };
type Drag = { placed: Placed; isNew: boolean };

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

  constructor() {
    super("KeepEditor");
  }

  init(data: EditData): void {
    this.guided = data?.guided ?? false;
    this.placed = [];
    this.drag = null;
    this.draggingGem = false;
    this.selected = null;
  }

  create(): void {
    paintBackground(this);
    title(this, "BUILD KEEP");
    this.meterText = label(this, VIEW.W / 2, PLAY.y + 24, "", 15, COLORS.parchment);
    this.buildTray();
    this.input.on("pointermove", this.onMove, this);
    this.input.on("pointerup", this.onUp, this);
    this.loadInitial();

    button(this, VIEW.W / 2, HUD_Y + 110, "PUBLISH", () => this.publish(), { icon: "tex-sword", w: 220 });
    button(this, VIEW.W / 2, HUD_Y + 162, "HOME", () => this.scene.start("Home"), {
      w: 160,
      h: 34,
      fill: COLORS.parchmentLo,
      size: 14,
    });
  }

  private async loadInitial(): Promise<void> {
    let layout: KeepLayout;
    if (this.guided) {
      layout = suggestedLayout();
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
      toast("Suggested layout - drag to modify, then Publish.");
    }
  }

  // ---------- gem ----------

  private buildGem(lx: number, ly: number): void {
    const s = toScreen(lx, ly);
    this.gemGlow = this.add.circle(s.x, s.y, 29, COLORS.gemGlow, 0.22).setDepth(9);
    this.gemSprite = this.add.image(s.x, s.y, "tex-gem").setDepth(10);
    this.gemSprite.setInteractive({ useHandCursor: true });
    this.gemSprite.on("pointerdown", () => {
      this.draggingGem = true;
      this.select(null);
    });
  }

  // ---------- tray ----------

  private buildTray(): void {
    const n = TRAY_ORDER.length;
    const gap = (VIEW.W - 24) / n;
    TRAY_ORDER.forEach((kind, i) => {
      const x = 12 + gap * (i + 0.5);
      const y = HUD_Y + 34;
      const ico = this.add.image(x, y, PIECE_TEX[kind]).setDepth(6);
      const maxDim = Math.max(ico.width, ico.height);
      if (maxDim > 34) ico.setScale(34 / maxDim);
      ico.setInteractive({ useHandCursor: true });
      ico.on("pointerdown", (pointer: Phaser.Input.Pointer) => this.spawnFromTray(kind, pointer));
      this.add
        .text(x, y + 22, `${PIECE_COST[kind]}`, { fontFamily: FONT_BODY, fontSize: "11px", color: css(COLORS.parchment) })
        .setOrigin(0.5)
        .setDepth(6);
    });
  }

  private spawnFromTray(kind: PieceKind, pointer: Phaser.Input.Pointer): void {
    if (this.currentCost() + PIECE_COST[kind] > this.budget) {
      toast(`Not enough Stone for ${PIECE_LABEL[kind]}.`);
      return;
    }
    const placed = this.addPlaced(kind, { x: pointer.x, y: Math.min(pointer.y, PLAY.y + PLAY.h - 20) }, 0);
    this.drag = { placed, isNew: true };
    this.select(placed);
    this.refreshMeter();
  }

  // ---------- placed pieces ----------

  private addPlaced(kind: PieceKind, screen: { x: number; y: number }, angle: number): Placed {
    const clampedLocal = clampToPlay(toLocal(screen.x, screen.y).x, toLocal(screen.x, screen.y).y);
    const s = toScreen(clampedLocal.x, clampedLocal.y);
    const sprite = this.add.image(s.x, s.y, PIECE_TEX[kind]).setDepth(11).setRotation(angle);
    sprite.setInteractive({ useHandCursor: true });
    const placed: Placed = { kind, sprite, angle };
    sprite.on("pointerdown", () => {
      this.drag = { placed, isNew: false };
      this.select(placed);
    });
    this.placed.push(placed);
    return placed;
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
    const l = clampToPlay(toLocal(pointer.x, pointer.y).x, toLocal(pointer.x, pointer.y).y);
    const s = toScreen(l.x, l.y);
    this.drag.placed.sprite.setPosition(s.x, s.y);
    this.positionControls();
  }

  private onUp(): void {
    this.draggingGem = false;
    if (this.drag) {
      this.positionControls();
      this.drag = null;
    }
  }

  // ---------- selection controls ----------

  private select(placed: Placed | null): void {
    this.selected = placed;
    this.controls?.destroy();
    this.controls = undefined;
    if (!placed) return;
    const c = this.add.container(0, 0).setDepth(30);
    const rl = button(this, 0, 0, "<", () => this.rotate(-1), { w: 34, h: 30, size: 16, fill: COLORS.parchmentLo });
    const del = button(this, 0, 0, "X", () => this.remove(), { w: 34, h: 30, size: 15, fill: COLORS.tntRed, textColor: COLORS.parchment });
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
      return;
    }
    if (layoutCost(layout.pieces) > this.budget) {
      toast("Over budget - remove a piece.");
      return;
    }
    try {
      const resp = await api.putKeep(layout);
      store.profile.hasKeep = true;
      this.budget = resp.keep.budget;
      toast("Keep published! Others can raid it now.");
      this.scene.start("Home");
    } catch (err) {
      console.error("[KeepEditor] publish failed:", err);
      toast("Could not publish keep. Try again.");
    }
  }
}
