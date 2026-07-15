/**
 * One-off generator for src/server/seed/keeps.json — 50 handcrafted-by-design
 * keep layouts spanning rating 900-1500. Not part of the runtime server
 * bundle; run with tsx to regenerate the data file, then it's committed as
 * static JSON and read by core/seed.ts at ensureSeed() time.
 *
 * "Handcrafted" here means: real archetypes (rock-paper-scissors piece
 * roster per spec §3.2), deterministic seeded placement, budget-legal per
 * PIECE_COST, in-bounds for WORLD_W/WORLD_H, gem placed defensibly behind a
 * screen of blockers rather than dropped in the open.
 *
 * Run: ./node_modules/.bin/tsx tools/gen-seed-keeps.ts
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PIECE_COST, WORLD_H, WORLD_W } from "../src/shared/constants";
import type { Keep, PieceKind, PlacedPiece } from "../src/shared/types";

const __dirname = dirname(fileURLToPath(import.meta.url));

function budgetForRating(rating: number): number {
  const raw = 100 + Math.floor((rating - 1000) / 50) * 4;
  return Math.min(160, Math.max(100, raw));
}

// deterministic PRNG (mulberry32) so regeneration is reproducible
function mulberry32(seed: number) {
  let a = seed;
  return function rand(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Archetype {
  name: string;
  compose(budget: number, rand: () => number): PieceKind[];
}

const ARCHETYPES: Archetype[] = [
  {
    name: "turtle",
    compose: (budget) => {
      const pieces: PieceKind[] = ["wall", "wall", "wall", "wall", "bastion"];
      topUp(pieces, budget, ["wall", "bumper"]);
      return pieces;
    },
  },
  {
    name: "gauntlet",
    compose: (budget) => {
      const pieces: PieceKind[] = ["flipper", "flipper", "wall", "wall", "decoy"];
      topUp(pieces, budget, ["flipper", "wall"]);
      return pieces;
    },
  },
  {
    name: "tnt-trap",
    compose: (budget) => {
      const pieces: PieceKind[] = ["tnt", "tnt", "wall", "wall", "bastion"];
      topUp(pieces, budget, ["wall", "tnt"]);
      return pieces;
    },
  },
  {
    name: "bumper-maze",
    compose: (budget) => {
      const pieces: PieceKind[] = ["bumper", "bumper", "bumper", "wall", "wall"];
      topUp(pieces, budget, ["bumper", "wall"]);
      return pieces;
    },
  },
  {
    name: "portcullis-gate",
    compose: (budget) => {
      const pieces: PieceKind[] = ["portcullis", "bastion", "bastion", "wall"];
      topUp(pieces, budget, ["wall", "bumper"]);
      return pieces;
    },
  },
  {
    name: "pivot-chaos",
    compose: (budget) => {
      const pieces: PieceKind[] = ["pivot", "pivot", "pivot", "wall", "wall"];
      topUp(pieces, budget, ["pivot", "wall"]);
      return pieces;
    },
  },
  {
    name: "decoy-bluff",
    compose: (budget) => {
      const pieces: PieceKind[] = ["decoy", "wall", "wall", "wall", "flipper"];
      topUp(pieces, budget, ["wall", "decoy"]);
      return pieces;
    },
  },
  {
    name: "mixed",
    compose: (budget) => {
      const pieces: PieceKind[] = ["wall", "bastion", "flipper", "tnt", "bumper", "pivot"];
      topUp(pieces, budget, ["wall", "bumper"]);
      return pieces;
    },
  },
];

function cost(pieces: PieceKind[]): number {
  return pieces.reduce((s, k) => s + PIECE_COST[k], 0);
}

/** Fills remaining budget with cheap filler kinds, cycling through `fillers`. */
function topUp(pieces: PieceKind[], budget: number, fillers: PieceKind[]): void {
  let i = 0;
  // leave at least PIECE_COST margin so we never overshoot
  while (cost(pieces) + Math.min(...fillers.map((f) => PIECE_COST[f])) <= budget) {
    const kind = fillers[i % fillers.length]!;
    if (cost(pieces) + PIECE_COST[kind] > budget) {
      i++;
      if (i > fillers.length * 3) break;
      continue;
    }
    pieces.push(kind);
    i++;
    if (pieces.length > 22) break;
  }
}

const PIECE_HALF: Record<PieceKind, { w: number; h: number }> = {
  wall: { w: 30, h: 8 },
  bastion: { w: 20, h: 20 },
  pivot: { w: 35, h: 5 },
  flipper: { w: 32, h: 6 },
  tnt: { w: 13, h: 16 },
  decoy: { w: 18, h: 18 },
  bumper: { w: 20, h: 20 },
  portcullis: { w: 28, h: 10 },
};

const EDGE_PAD = 6;
const GEM_HALF = 22;

function placeLayout(pieces: PieceKind[], seed: number, rand: () => number): { gem: { x: number; y: number }; placed: PlacedPiece[] } {
  const gemX = clamp(WORLD_W / 2 + (rand() - 0.5) * 40, GEM_HALF + EDGE_PAD, WORLD_W - GEM_HALF - EDGE_PAD);
  const gemY = clamp(90 + (rand() - 0.5) * 40, GEM_HALF + EDGE_PAD, 170);

  const rows = Math.max(2, Math.ceil(pieces.length / 4));
  const cols = Math.ceil(pieces.length / rows);
  const rowStartY = 190;
  const rowGap = Math.min(85, (380 - rowStartY) / rows);
  const colGap = (WORLD_W - 2 * EDGE_PAD - 40) / Math.max(1, cols - 1 || 1);

  const placed: PlacedPiece[] = [];
  pieces.forEach((kind, idx) => {
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    const half = PIECE_HALF[kind];
    const jitterX = (rand() - 0.5) * 16;
    const jitterY = (rand() - 0.5) * 12;
    const x = clamp(
      20 + EDGE_PAD + half.w + col * colGap + jitterX,
      EDGE_PAD + half.w,
      WORLD_W - EDGE_PAD - half.w
    );
    const y = clamp(
      rowStartY + row * rowGap + jitterY,
      EDGE_PAD + half.h,
      WORLD_H - EDGE_PAD - half.h
    );
    const angle = kind === "wall" || kind === "portcullis" ? (rand() - 0.5) * 0.15 : rand() * Math.PI * 2 * 0 + (rand() - 0.5) * 0.3;
    placed.push({ kind, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, angle: Math.round(angle * 1000) / 1000 });
  });

  return { gem: { x: Math.round(gemX * 10) / 10, y: Math.round(gemY * 10) / 10 }, placed };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

const KEEP_COUNT = 50;
const RATING_MIN = 900;
const RATING_MAX = 1500;

const keeps: Keep[] = [];
for (let i = 0; i < KEEP_COUNT; i++) {
  const t = i / (KEEP_COUNT - 1);
  const rating = Math.round(RATING_MIN + t * (RATING_MAX - RATING_MIN));
  const budget = budgetForRating(rating);
  const archetype = ARCHETYPES[i % ARCHETYPES.length]!;
  const seed = 10_000 + i * 137;
  const rand = mulberry32(seed);
  const composition = archetype.compose(budget, rand);
  const { gem, placed } = placeLayout(composition, seed, rand);

  const totalCost = cost(composition);
  if (totalCost > budget) {
    throw new Error(`seed keep ${i} (${archetype.name}) over budget: ${totalCost} > ${budget}`);
  }
  for (const p of placed) {
    if (p.x < 0 || p.x > WORLD_W || p.y < 0 || p.y > WORLD_H) {
      throw new Error(`seed keep ${i} piece out of bounds: ${JSON.stringify(p)}`);
    }
  }

  const id = `seed_${String(i + 1).padStart(2, "0")}`;
  const owner = `keepmaster_${String(i + 1).padStart(2, "0")}`;

  keeps.push({
    id,
    owner,
    isAi: true,
    layout: { seed, gem, pieces: placed },
    budget,
    rating,
    shielded: false,
    rookie: false,
  });
}

const outPath = resolve(__dirname, "../src/server/seed/keeps.json");
writeFileSync(outPath, JSON.stringify(keeps, null, 2) + "\n", "utf8");
console.log(`wrote ${keeps.length} seed keeps -> ${outPath}`);
