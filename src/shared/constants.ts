/**
 * SIEGE — shared gameplay constants. CONTRACT FILE (spec §3).
 * Server validation and client sim both read these; change here or nowhere.
 */
import type { PieceKind } from "./types";

// Play area (world px, portrait)
export const WORLD_W = 340;
export const WORLD_H = 560;

// Slingshot (spec §3.1)
export const POWER_K = 0.28;
export const MAX_LAUNCH_SPEED = 26; // also the anti-cheat ceiling
export const MAX_STRETCH = 120; // px drag cap
/** attacker launch band: origins must satisfy x in [10..80], y in [WORLD_H-140..WORLD_H-20] */
export const LAUNCH_BAND = { x0: 10, x1: 80, y0: WORLD_H - 140, y1: WORLD_H - 20 };

// Physics tunables (spec §3.2)
export const FLIP_TORQUE = 0.9;
export const FLIPPER_COOLDOWN_MS = 400;
export const TNT_TRIGGER = 8.0;
export const TNT_RADIUS = 90;
export const TNT_FORCE = 0.06;
export const GEM_MAX_HP = 10;
export const PORTCULLIS_CYCLE_MS = 1600;

// Raid shape (spec §3.4, §6.2)
export const PROJECTILES_PER_RAID = 3;
export const DAILY_SHOTS = 5;

// Replay (spec §4)
export const REPLAY_HZ = 20;
export const REPLAY_TICK_MS = 50;
export const MAX_FRAMES = 240; // 12s hard cap
export const MAX_REPLAY_BYTES = 24 * 1024;
export const MAX_STEP_PX = 40; // anti-teleport per-tick displacement ceiling

// Economy (spec §3.2, §6)
export const KEEP_BUDGET_BASE = 100;
export const KEEP_BUDGET_CAP = 160;

export const PIECE_COST: Record<PieceKind, number> = {
  wall: 8,
  bastion: 14,
  pivot: 12,
  flipper: 18,
  tnt: 16,
  decoy: 10,
  bumper: 11,
  portcullis: 20,
};

export const PIECE_HP: Partial<Record<PieceKind, number>> = {
  wall: 3,
  bastion: 6,
};

// Matchmaking / fairness (spec §6)
export const RATING_START = 1200;
export const RATING_BAND = 150; // matchmake within ±band, widen if dry
export const SHIELD_AFTER_BREACHES = 3; // breaches in one day → 24h shield
export const INBOX_MAX = 20;
export const RAID_TOKEN_TTL_S = 600;
