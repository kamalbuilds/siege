/**
 * SIEGE — piece geometry + texture keys (spec §3.2 roster).
 * Sizes are exactly as specified so bodies, sprites and editor tray agree.
 */
import type { PieceKind } from "../../shared/types";

export type PieceShape =
  | { form: "rect"; w: number; h: number }
  | { form: "square"; w: number }
  | { form: "circle"; r: number }
  | { form: "hex"; r: number };

/** exact px sizes from spec §3.2. `as const` keeps both the literal `form`
 * discriminant (for narrowing) and per-key concrete dims (for direct access). */
export const PIECE_SHAPE = {
  wall: { form: "rect", w: 60, h: 16 },
  bastion: { form: "square", w: 40 },
  pivot: { form: "rect", w: 70, h: 10 },
  flipper: { form: "rect", w: 64, h: 12 },
  tnt: { form: "rect", w: 26, h: 32 },
  decoy: { form: "hex", r: 18 },
  bumper: { form: "circle", r: 20 },
  portcullis: { form: "rect", w: 56, h: 20 },
} as const satisfies Record<PieceKind, PieceShape>;

export const GEM_RADIUS = 22; // spec §2.3 hexagon r=22
export const PROJECTILE_RADIUS = 10; // spec §2.3

/**
 * Texture keys per kind. Procedural bakes always create these keys; when
 * art-pieces loads, textures.ts crops sheet ROIs into the same keys so callers
 * never branch. Display with pieceBounds() + setDisplaySize so bodies match.
 */
export const PIECE_TEX: Record<PieceKind, string> = {
  wall: "tex-wall",
  bastion: "tex-bastion",
  pivot: "tex-pivot",
  flipper: "tex-flipper",
  tnt: "tex-tnt",
  decoy: "tex-decoy",
  bumper: "tex-bumper",
  portcullis: "tex-portcullis",
};

/** Shared keys for non-PieceKind board objects (also rich-replaced when sheet present). */
export const GEM_TEX = "tex-gem";
export const STONE_TEX = "tex-stone";

export const PIECE_LABEL: Record<PieceKind, string> = {
  wall: "Stone Wall",
  bastion: "Bastion",
  pivot: "Pivot Arm",
  flipper: "Flipper",
  tnt: "TNT Keg",
  decoy: "Decoy Gem",
  bumper: "Bumper",
  portcullis: "Portcullis",
};

/** bounding box (w,h) used for editor hit-area & tray icons */
export function pieceBounds(kind: PieceKind): { w: number; h: number } {
  const s = PIECE_SHAPE[kind];
  switch (s.form) {
    case "rect":
      return { w: s.w, h: s.h };
    case "square":
      return { w: s.w, h: s.w };
    case "circle":
    case "hex":
      return { w: s.r * 2, h: s.r * 2 };
  }
}
