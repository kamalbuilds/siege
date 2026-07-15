/**
 * SIEGE — server-authoritative economy (spec §6.3 loot, §6.4 ELO/budget).
 * Pure functions only; no I/O. Formulas are typed verbatim from the spec.
 */
import type { KeepLayout, PieceKind } from "../../shared/types";
import { KEEP_BUDGET_BASE, KEEP_BUDGET_CAP, PIECE_COST, WORLD_H, WORLD_W } from "../../shared/constants";

// ---------------------------------------------------------------------------
// Loot (spec §6.3)
// ---------------------------------------------------------------------------

export const LOOT_BASE = 20;
export const LOOT_CAP = 60;

export function computeLoot(breached: boolean, targetRating: number, shotsUsed: number): number {
  if (breached) {
    const difficultyBonus = Math.round(targetRating / 40);
    const efficiencyBonus = (3 - shotsUsed) * 6;
    return Math.min(LOOT_BASE + difficultyBonus + efficiencyBonus, LOOT_CAP);
  }
  return Math.min(Math.floor(LOOT_BASE * 0.15), LOOT_CAP);
}

// ---------------------------------------------------------------------------
// ELO (spec §6.4, zero-sum)
// ---------------------------------------------------------------------------

export const ELO_K = 24;
export const RATING_FLOOR = 100;

export function eloDelta(attackerRating: number, defenderRating: number, breached: boolean): number {
  const expectedAttacker = 1 / (1 + Math.pow(10, (defenderRating - attackerRating) / 400));
  const score = breached ? 1 : 0;
  return Math.round(ELO_K * (score - expectedAttacker));
}

export interface EloResult {
  attackerRating: number;
  defenderRating: number;
  delta: number;
}

export function applyElo(attackerRating: number, defenderRating: number, breached: boolean): EloResult {
  const delta = eloDelta(attackerRating, defenderRating, breached);
  return {
    attackerRating: Math.max(RATING_FLOOR, attackerRating + delta),
    defenderRating: Math.max(RATING_FLOOR, defenderRating - delta),
    delta,
  };
}

export function budgetForRating(rating: number): number {
  const raw = KEEP_BUDGET_BASE + Math.floor((rating - 1000) / 50) * 4;
  return Math.min(KEEP_BUDGET_CAP, Math.max(KEEP_BUDGET_BASE, raw));
}

// ---------------------------------------------------------------------------
// Layout legality (spec §3.2, §5.1 PUT /keep validation)
// ---------------------------------------------------------------------------

/** Matches the guided-first-build minimum (spec §1.1: "drag 3 pieces min"). */
export const MIN_PIECES = 3;
export const MAX_PIECES = 40;

/** half-extent padding so no piece can be authored hanging off the play rect */
const EDGE_PAD = 4;

export function layoutCost(layout: KeepLayout): number {
  return layout.pieces.reduce((sum, p) => sum + (PIECE_COST[p.kind] ?? 0), 0);
}

export type LayoutValidation = { ok: true } | { ok: false; reason: string };

const VALID_KINDS = new Set<PieceKind>([
  "wall",
  "bastion",
  "pivot",
  "flipper",
  "tnt",
  "decoy",
  "bumper",
  "portcullis",
]);

function inBounds(x: number, y: number): boolean {
  return x >= EDGE_PAD && x <= WORLD_W - EDGE_PAD && y >= EDGE_PAD && y <= WORLD_H - EDGE_PAD;
}

export function validateLayout(layout: KeepLayout, budget: number): LayoutValidation {
  if (!Number.isFinite(layout.seed)) return fail("LAYOUT_BAD_SEED");
  if (!inBounds(layout.gem.x, layout.gem.y)) return fail("GEM_OUT_OF_BOUNDS");
  if (layout.pieces.length > MAX_PIECES) return fail("TOO_MANY_PIECES");
  for (const p of layout.pieces) {
    if (!VALID_KINDS.has(p.kind)) return fail("ILLEGAL_PIECE_KIND");
    if (!inBounds(p.x, p.y)) return fail("PIECE_OUT_OF_BOUNDS");
    if (!Number.isFinite(p.angle)) return fail("PIECE_BAD_ANGLE");
  }
  const cost = layoutCost(layout);
  if (cost > budget) return fail("OVER_BUDGET");
  return { ok: true };
}

export function isComplete(layout: KeepLayout): boolean {
  return layout.pieces.length >= MIN_PIECES;
}

function fail(reason: string): LayoutValidation {
  return { ok: false, reason };
}
