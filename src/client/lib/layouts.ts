/**
 * SIEGE — client-side layout helpers: the guided first-build suggestion
 * (spec §1.1) and budget/validity math shared by the editor.
 */
import type { KeepLayout, PlacedPiece, PieceKind } from "../../shared/types";
import { PIECE_COST, WORLD_W, WORLD_H } from "../../shared/constants";

export const MIN_PIECES = 3; // spec §1.1 "drag 3 pieces min"

export function layoutCost(pieces: PlacedPiece[]): number {
  return pieces.reduce((sum, p) => sum + PIECE_COST[p.kind], 0);
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 90000) + 1000;
}

/** A solid, within-budget suggested keep the player can accept or modify. */
export function suggestedLayout(): KeepLayout {
  const gem = { x: WORLD_W / 2, y: WORLD_H * 0.58 };
  const pieces: PlacedPiece[] = [
    { kind: "wall", x: gem.x - 46, y: gem.y, angle: Math.PI / 2 }, // left guard
    { kind: "wall", x: gem.x + 46, y: gem.y, angle: Math.PI / 2 }, // right guard
    { kind: "flipper", x: gem.x, y: gem.y - 60, angle: 0 }, // deflect top approach
    { kind: "bumper", x: gem.x - 70, y: gem.y - 130, angle: 0 },
    { kind: "bastion", x: gem.x, y: gem.y + 40, angle: 0 },
    { kind: "pivot", x: gem.x + 72, y: gem.y - 120, angle: Math.PI / 4 },
  ];
  return { seed: randomSeed(), gem, pieces };
}

/** Clamp a placement to inside the play-area with a small margin. */
export function clampToPlay(x: number, y: number, margin = 24): { x: number; y: number } {
  return {
    x: Math.min(WORLD_W - margin, Math.max(margin, x)),
    y: Math.min(WORLD_H - margin, Math.max(margin, y)),
  };
}

export const TRAY_ORDER: PieceKind[] = [
  "wall",
  "bastion",
  "pivot",
  "flipper",
  "tnt",
  "decoy",
  "bumper",
  "portcullis",
];
