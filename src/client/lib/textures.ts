/**
 * SIEGE — procedural "Tabletop Keep" texture atlas (spec §10) plus optional
 * rich piece art cropped from the freeform product-photo sheet (art-pieces).
 *
 * Procedural bakes always run first (fallback). When `art-pieces` is loaded,
 * applyRichPieceArt() samples fixed ROIs of the sheet into canvas textures
 * that replace the procedural keys so PIECE_TEX / tex-gem / tex-stone stay stable.
 */
import * as Phaser from "phaser";
import { COLORS } from "./palette";
import { PIECE_SHAPE, GEM_RADIUS, PROJECTILE_RADIUS, pieceBounds } from "./pieces";
import { WORLD_W, WORLD_H } from "../../shared/constants";
import type { PieceKind } from "../../shared/types";

type G = Phaser.GameObjects.Graphics;

/** Fraction ROI on pieces-sheet.png (top-left origin, 0..1 of sheet w/h). */
export type SheetRoi = { x: number; y: number; w: number; h: number };

/**
 * Regions of interest on `public/assets/art/pieces-sheet.png` (720×720 freeform
 * tabletop product photo — not a uniform grid). Layout on wood grain:
 *
 *   Row 0: gem crystal | stone projectile | brick wall cube | bastion tower
 *   Row 1: tnt keg     | flipper paddle   | portcullis gate | bumper
 *
 * pivot reuses the flipper paddle. decoy reuses the gem ROI (desaturated so the
 * real gem's glow tell remains unique). wall uses the brick cube stretched to
 * the thin rect shape; bastion uses the crenellated tower.
 */
export const PIECE_SHEET_ROI: Record<PieceKind | "gem" | "stone", SheetRoi> = {
  gem: { x: 0.02, y: 0.08, w: 0.24, h: 0.40 },
  stone: { x: 0.26, y: 0.16, w: 0.22, h: 0.30 },
  wall: { x: 0.46, y: 0.10, w: 0.26, h: 0.38 },
  bastion: { x: 0.70, y: 0.08, w: 0.28, h: 0.42 },
  tnt: { x: 0.02, y: 0.48, w: 0.24, h: 0.36 },
  flipper: { x: 0.26, y: 0.50, w: 0.26, h: 0.32 },
  pivot: { x: 0.26, y: 0.50, w: 0.26, h: 0.32 },
  portcullis: { x: 0.50, y: 0.46, w: 0.24, h: 0.36 },
  bumper: { x: 0.72, y: 0.48, w: 0.26, h: 0.36 },
  decoy: { x: 0.02, y: 0.08, w: 0.24, h: 0.40 },
};

/** mix two 0xRRGGBB colors, t=0 → a, t=1 → b */
function mix(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff,
    ag = (a >> 8) & 0xff,
    ab = a & 0xff;
  const br = (b >> 16) & 0xff,
    bg = (b >> 8) & 0xff,
    bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

function paintNoise(g: G, w: number, h: number, hi: number, lo: number, count: number): void {
  for (let i = 0; i < count; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const r = 1 + Math.random() * 3;
    g.fillStyle(Math.random() > 0.5 ? hi : lo, 0.12 + Math.random() * 0.12);
    g.fillCircle(x, y, r);
  }
}

function bake(scene: Phaser.Scene, key: string, w: number, h: number, draw: (g: G) => void): void {
  if (scene.textures.exists(key)) return;
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  draw(g);
  g.generateTexture(key, Math.ceil(w), Math.ceil(h));
  g.destroy();
}

function hexPoints(cx: number, cy: number, r: number): Phaser.Math.Vector2[] {
  const pts: Phaser.Math.Vector2[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 90);
    pts.push(new Phaser.Math.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
  }
  return pts;
}

function paintedRect(g: G, w: number, h: number, base: number, radius: number): void {
  const hi = mix(base, 0xffffff, 0.28);
  const lo = mix(base, COLORS.ink, 0.4);
  // AO edge
  g.fillStyle(lo, 1);
  g.fillRoundedRect(0, 0, w, h, radius);
  // face
  g.fillStyle(base, 1);
  g.fillRoundedRect(1, 1, w - 2, h - 3, radius);
  // top highlight
  g.fillStyle(hi, 0.5);
  g.fillRoundedRect(2, 2, w - 4, Math.max(2, h * 0.28), Math.max(1, radius - 1));
  paintNoise(g, w, h, hi, lo, Math.round((w * h) / 40));
  // ink outline
  g.lineStyle(1.5, COLORS.ink, 0.85);
  g.strokeRoundedRect(1, 1, w - 2, h - 2, radius);
}

type SheetSource = CanvasImageSource & { width: number; height: number };

function sheetSource(scene: Phaser.Scene, key: string): SheetSource | null {
  if (!scene.textures.exists(key)) return null;
  const img = scene.textures.get(key).getSourceImage() as HTMLImageElement | HTMLCanvasElement | undefined;
  if (!img || !("width" in img) || !(img as HTMLImageElement).width) return null;
  return img as SheetSource;
}

/**
 * Sample a fractional ROI of the loaded sheet into a canvas texture of size outW×outH.
 * Replaces any existing texture under `destKey` (procedural bake first, then rich).
 */
function cropRoiToTexture(
  scene: Phaser.Scene,
  destKey: string,
  src: SheetSource,
  roi: SheetRoi,
  outW: number,
  outH: number,
  post?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
): boolean {
  const sx = Math.floor(roi.x * src.width);
  const sy = Math.floor(roi.y * src.height);
  const sw = Math.max(1, Math.floor(roi.w * src.width));
  const sh = Math.max(1, Math.floor(roi.h * src.height));
  const w = Math.max(1, Math.ceil(outW));
  const h = Math.max(1, Math.ceil(outH));

  if (scene.textures.exists(destKey)) {
    scene.textures.remove(destKey);
  }

  const canvasTex = scene.textures.createCanvas(destKey, w, h);
  if (!canvasTex) return false;
  const ctx = canvasTex.getContext();
  ctx.clearRect(0, 0, w, h);
  // Smooth scale from photo region → piece display size
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  if (post) post(ctx, w, h);
  canvasTex.refresh();
  return true;
}

/**
 * When art-pieces is present, replace procedural piece/gem/stone textures with
 * ROI crops sized to PIECE_SHAPE (and gem/stone radii) so Matter bodies still match.
 */
export function applyRichPieceArt(scene: Phaser.Scene): void {
  const src = sheetSource(scene, "art-pieces");
  if (!src) return;

  const kinds = Object.keys(PIECE_SHAPE) as PieceKind[];
  for (const kind of kinds) {
    const roi = PIECE_SHEET_ROI[kind];
    const b = pieceBounds(kind);
    // TNT fuse padding matches procedural bake height so tray scale stays consistent
    const outH = kind === "tnt" ? b.h + 6 : b.h;
    const post =
      kind === "decoy"
        ? (ctx: CanvasRenderingContext2D, w: number, h: number) => {
            // Mute glow tell: dark wash so real gem stays the bright one (spec §3.2)
            ctx.globalCompositeOperation = "source-atop";
            ctx.fillStyle = "rgba(36, 28, 48, 0.48)";
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = "source-over";
          }
        : undefined;
    cropRoiToTexture(scene, `tex-${kind}`, src, roi, b.w, outH, post);
  }

  // Gem + stone projectile (not PieceKind, but on the same sheet)
  const gd = GEM_RADIUS * 2 + 16;
  cropRoiToTexture(scene, "tex-gem", src, PIECE_SHEET_ROI.gem, gd, gd);
  const sd = PROJECTILE_RADIUS * 2 + 4;
  cropRoiToTexture(scene, "tex-stone", src, PIECE_SHEET_ROI.stone, sd, sd);
}

/** Build the whole atlas. Safe to call from multiple scenes (idempotent). */
export function buildTextures(scene: Phaser.Scene): void {
  // ---- surfaces ----
  bake(scene, "tex-felt", WORLD_W, WORLD_H, (g) => {
    g.fillStyle(COLORS.boardFelt, 1);
    g.fillRect(0, 0, WORLD_W, WORLD_H);
    // vignette
    g.fillStyle(COLORS.boardFeltHi, 0.5);
    g.fillRect(0, 0, WORLD_W, WORLD_H * 0.5);
    paintNoise(g, WORLD_W, WORLD_H, COLORS.boardFeltHi, mix(COLORS.boardFelt, COLORS.ink, 0.5), 1400);
    // stitched border
    g.lineStyle(3, mix(COLORS.boardFelt, COLORS.ink, 0.55), 0.9);
    g.strokeRect(4, 4, WORLD_W - 8, WORLD_H - 8);
  });

  bake(scene, "tex-wood", 390, 200, (g) => {
    g.fillStyle(COLORS.woodFrame, 1);
    g.fillRect(0, 0, 390, 200);
    // plank grain
    for (let i = 0; i < 260; i++) {
      const y = Math.random() * 200;
      g.fillStyle(Math.random() > 0.5 ? COLORS.woodFrameHi : COLORS.woodFrameLo, 0.14);
      g.fillRect(0, y, 390, 1 + Math.random() * 2);
    }
    // plank seams
    g.lineStyle(2, COLORS.woodFrameLo, 0.6);
    for (let x = 60; x < 390; x += 78) g.lineBetween(x, 0, x, 200);
    g.fillStyle(COLORS.woodFrameHi, 0.25);
    g.fillRect(0, 0, 390, 4);
  });

  bake(scene, "tex-parchment", 320, 120, (g) => {
    g.fillStyle(COLORS.parchment, 1);
    g.fillRect(0, 0, 320, 120);
    paintNoise(g, 320, 120, mix(COLORS.parchment, 0xffffff, 0.4), COLORS.parchmentLo, 500);
    g.lineStyle(2, mix(COLORS.parchmentLo, COLORS.ink, 0.3), 0.5);
    g.strokeRect(1, 1, 318, 118);
  });

  // ---- pieces (procedural fallback) ----
  const wall = PIECE_SHAPE.wall;
  bake(scene, "tex-wall", wall.w, wall.h, (g) => paintedRect(g, wall.w, wall.h, COLORS.stoneGrey, 3));

  const bast = PIECE_SHAPE.bastion;
  bake(scene, "tex-bastion", bast.w, bast.w, (g) => {
    paintedRect(g, bast.w, bast.w, mix(COLORS.stoneGrey, COLORS.ink, 0.15), 4);
    // crenellation notches
    g.fillStyle(COLORS.stoneShadow, 0.8);
    g.fillRect(6, 0, 6, 5);
    g.fillRect(bast.w - 12, 0, 6, 5);
  });

  const piv = PIECE_SHAPE.pivot;
  bake(scene, "tex-pivot", piv.w, piv.h, (g) =>
    paintedRect(g, piv.w, piv.h, mix(COLORS.woodFrame, COLORS.flagGold, 0.25), 4)
  );

  const flp = PIECE_SHAPE.flipper;
  bake(scene, "tex-flipper", flp.w, flp.h, (g) => {
    paintedRect(g, flp.w, flp.h, COLORS.flagGold, 5);
    g.fillStyle(mix(COLORS.flagGold, COLORS.ink, 0.4), 0.9);
    g.fillCircle(6, flp.h / 2, 2.5); // hinge dot
  });

  const tnt = PIECE_SHAPE.tnt;
  bake(scene, "tex-tnt", tnt.w, tnt.h + 6, (g) => {
    // keg body
    paintedRect(g, tnt.w, tnt.h, COLORS.tntRed, 5);
    // band
    g.fillStyle(mix(COLORS.tntRed, COLORS.ink, 0.35), 1);
    g.fillRect(0, tnt.h / 2 - 2, tnt.w, 4);
    // fuse
    g.lineStyle(2, COLORS.ink, 0.9);
    g.lineBetween(tnt.w / 2, 2, tnt.w / 2 + 4, -4 + 6);
    g.fillStyle(COLORS.flagGold, 1);
    g.fillCircle(tnt.w / 2 + 5, 2, 2);
  });

  bake(scene, "tex-bumper", PIECE_SHAPE.bumper.r * 2, PIECE_SHAPE.bumper.r * 2, (g) => {
    const r = PIECE_SHAPE.bumper.r;
    g.fillStyle(mix(COLORS.flagGold, COLORS.tntRed, 0.3), 1);
    g.fillCircle(r, r, r);
    g.fillStyle(mix(COLORS.flagGold, 0xffffff, 0.4), 0.8);
    g.fillCircle(r - r * 0.25, r - r * 0.25, r * 0.45);
    g.lineStyle(2, COLORS.ink, 0.85);
    g.strokeCircle(r, r, r - 1);
    g.lineStyle(2, mix(COLORS.tntRed, COLORS.ink, 0.2), 0.9);
    g.strokeCircle(r, r, r * 0.55);
  });

  const port = PIECE_SHAPE.portcullis;
  bake(scene, "tex-portcullis", port.w, port.h, (g) => {
    g.fillStyle(mix(COLORS.woodFrame, COLORS.ink, 0.2), 1);
    g.fillRoundedRect(0, 0, port.w, port.h, 2);
    g.lineStyle(2, COLORS.stoneGrey, 0.9);
    for (let x = 6; x < port.w; x += 10) g.lineBetween(x, 2, x, port.h - 2);
    for (let y = 6; y < port.h; y += 8) g.lineBetween(2, y, port.w - 2, y);
    g.lineStyle(2, COLORS.ink, 0.8);
    g.strokeRoundedRect(1, 1, port.w - 2, port.h - 2, 2);
  });

  // gem (real) — hex with inner glow tell
  const gd = GEM_RADIUS * 2 + 16;
  bake(scene, "tex-gem", gd, gd, (g) => {
    const c = gd / 2;
    g.fillStyle(COLORS.gemGlow, 0.22);
    g.fillCircle(c, c, GEM_RADIUS + 7);
    g.fillStyle(COLORS.gemAmethyst, 1);
    g.fillPoints(hexPoints(c, c, GEM_RADIUS), true);
    g.fillStyle(COLORS.gemGlow, 0.85);
    g.fillPoints(hexPoints(c, c, GEM_RADIUS * 0.5), true); // the glow "tell"
    g.lineStyle(2, mix(COLORS.gemAmethyst, COLORS.ink, 0.4), 0.9);
    g.strokePoints(hexPoints(c, c, GEM_RADIUS), true, true);
  });

  // decoy — same silhouette, NO inner glow (spec §3.2 tell)
  const dd = 18 * 2 + 8;
  bake(scene, "tex-decoy", dd, dd, (g) => {
    const c = dd / 2;
    g.fillStyle(mix(COLORS.gemAmethyst, COLORS.stoneShadow, 0.35), 1);
    g.fillPoints(hexPoints(c, c, 18), true);
    g.lineStyle(2, mix(COLORS.gemAmethyst, COLORS.ink, 0.5), 0.9);
    g.strokePoints(hexPoints(c, c, 18), true, true);
  });

  // projectile stone
  const sd = PROJECTILE_RADIUS * 2 + 4;
  bake(scene, "tex-stone", sd, sd, (g) => {
    const c = sd / 2;
    g.fillStyle(mix(COLORS.stoneGrey, COLORS.ink, 0.25), 1);
    g.fillCircle(c, c, PROJECTILE_RADIUS);
    g.fillStyle(mix(COLORS.stoneGrey, 0xffffff, 0.4), 0.8);
    g.fillCircle(c - 3, c - 3, PROJECTILE_RADIUS * 0.4);
    g.lineStyle(1.5, COLORS.ink, 0.8);
    g.strokeCircle(c, c, PROJECTILE_RADIUS);
  });

  bake(scene, "tex-particle", 8, 8, (g) => {
    g.fillStyle(COLORS.stoneGrey, 1);
    g.fillRect(1, 1, 6, 6);
  });
  bake(scene, "tex-spark", 8, 8, (g) => {
    g.fillStyle(COLORS.gemGlow, 1);
    g.fillCircle(4, 4, 3);
  });

  // AI keep-lord badge: a forged gear, NOT an emoji (spec §4.3, §12)
  bake(scene, "tex-badge-ai", 28, 28, (g) => {
    const c = 14;
    g.fillStyle(mix(COLORS.stoneGrey, COLORS.ink, 0.1), 1);
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI / 4) * i;
      g.fillRect(c + Math.cos(a) * 9 - 2, c + Math.sin(a) * 9 - 2, 4, 4);
    }
    g.fillCircle(c, c, 9);
    g.fillStyle(COLORS.flagGold, 1);
    g.fillCircle(c, c, 5);
    g.fillStyle(COLORS.ink, 1);
    g.fillCircle(c, c, 2);
  });

  // sword icon for CTAs / HUD (no emoji)
  bake(scene, "tex-sword", 22, 22, (g) => {
    g.fillStyle(mix(COLORS.stoneGrey, 0xffffff, 0.35), 1);
    g.fillTriangle(11, 1, 8, 15, 14, 15); // blade
    g.fillStyle(COLORS.flagGold, 1);
    g.fillRect(6, 14, 10, 3); // guard
    g.fillStyle(COLORS.woodFrame, 1);
    g.fillRect(10, 16, 2, 5); // grip
  });

  // shield icon for BUILD / FORTIFY verb (Home)
  bake(scene, "tex-shield", 24, 26, (g) => {
    g.fillStyle(mix(COLORS.woodFrame, COLORS.ink, 0.15), 1);
    g.fillRoundedRect(3, 2, 18, 20, 4);
    g.fillStyle(mix(COLORS.flagGold, 0xffffff, 0.15), 1);
    g.fillTriangle(12, 22, 4, 14, 20, 14);
    g.fillStyle(COLORS.flagGold, 1);
    g.fillRoundedRect(4, 3, 16, 14, 3);
    g.fillStyle(mix(COLORS.parchment, COLORS.flagGold, 0.35), 0.55);
    g.fillRoundedRect(6, 5, 12, 6, 2);
    g.lineStyle(1.5, COLORS.ink, 0.85);
    g.strokeRoundedRect(4, 3, 16, 14, 3);
    g.lineBetween(12, 3, 12, 17);
    g.lineBetween(4, 10, 20, 10);
  });

  // Tutorial finger / hand cue for first slingshot pull (pointing down-back)
  bake(scene, "tex-finger", 48, 56, (g) => {
    // Palm
    g.fillStyle(mix(COLORS.parchment, COLORS.flagGold, 0.2), 1);
    g.fillRoundedRect(10, 22, 24, 26, 8);
    // Index finger extended upward then curling back (drag cue)
    g.fillStyle(mix(COLORS.parchment, 0xffffff, 0.15), 1);
    g.fillRoundedRect(18, 4, 12, 28, 6);
    // Knuckle highlight
    g.fillStyle(0xffffff, 0.35);
    g.fillCircle(24, 14, 3);
    // Outline
    g.lineStyle(2, COLORS.ink, 0.9);
    g.strokeRoundedRect(10, 22, 24, 26, 8);
    g.strokeRoundedRect(18, 4, 12, 28, 6);
    // Small chevron arrows below finger (pull direction)
    g.fillStyle(COLORS.flagGold, 1);
    g.fillTriangle(24, 52, 16, 44, 32, 44);
    g.fillStyle(mix(COLORS.flagGold, COLORS.ink, 0.25), 0.85);
    g.fillTriangle(24, 48, 18, 42, 30, 42);
  });

  // Prefer rich tabletop photo crops when the sheet preloaded successfully
  applyRichPieceArt(scene);
}
