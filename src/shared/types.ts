/**
 * SIEGE — shared domain types. CONTRACT FILE: server and client both import
 * from here; neither side may redefine these shapes. Spec: specs/SIEGE-SPEC.md
 */

// ---------- Pieces ----------

export const PIECE_KINDS = [
  "wall", // Stone Wall     8  static rect 60x16, HP 3
  "bastion", // Bastion Block 14  static square 40x40, HP 6
  "pivot", // Pivot Arm     12  revolute bar 70x10
  "flipper", // Flipper       18  revolute + torque impulse, 400ms cooldown
  "tnt", // TNT Keg       16  dynamic explosive 26x32
  "decoy", // Decoy Gem     10  static fake gem, hex r=18
  "bumper", // Bumper        11  static circle r=20, restitution 1.4
  "portcullis", // Portcullis    20  kinematic, 1.6s cycle, phase from keep seed
] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

export interface PlacedPiece {
  kind: PieceKind;
  /** center position in world px (play area 340x560, origin top-left) */
  x: number;
  y: number;
  /** rotation in radians */
  angle: number;
}

export interface KeepLayout {
  /** seeded phase/RNG-free reproduction of kinematic elements */
  seed: number;
  /** gem center; exactly one real gem per keep, placed by owner */
  gem: { x: number; y: number };
  pieces: PlacedPiece[];
}

export interface Keep {
  id: string;
  owner: string; // username ("keepmaster_NN" for seed/AI keeps)
  isAi: boolean; // true → show the AI keep-lord badge
  layout: KeepLayout;
  budget: number; // Stone budget this keep was built under
  rating: number;
  shielded: boolean;
  rookie: boolean;
}

// ---------- Replay (spec §4) ----------

export interface ShotRecord {
  /** ms since raid start */
  t: number;
  /** launch origin, world px */
  ox: number;
  oy: number;
  /** launch velocity, world units/step */
  vx: number;
  vy: number;
}

/**
 * Column-packed trajectory stream. All arrays are base64-encoded Int16Array
 * buffers of equal logical layout; see shared/replayCodec.ts.
 * Quantization: x,y = px*10; angle = rad*100; ticks = ms/50 (20Hz).
 */
export interface PackedFrames {
  /** per-sample body id */
  ids: string;
  xs: string;
  ys: string;
  as: string;
  /** per-tick: tick index (monotonic) */
  ticks: string;
  /** per-tick: number of body samples in that tick */
  counts: string;
}

export interface RaidResultSummary {
  breached: boolean;
  gemHpEnd: number;
  shotsUsed: number;
  loot: number;
  durationMs: number;
}

export interface Replay {
  v: 1;
  keepId: string;
  attacker: string;
  attackerIsAi: boolean;
  seed: number;
  /**
   * Snapshot of the keep layout AT RAID TIME. Replays MUST render against
   * this, never the keep's current layout — a patched keep would otherwise
   * show physically false trajectories (see spec §4.3 / binding ruling).
   */
  layout: KeepLayout;
  shots: ShotRecord[];
  frames: PackedFrames;
  /** 20Hz gem HP checkpoints for the replay HP bar; must be monotonic non-increasing */
  gemHp: number[];
  result: RaidResultSummary;
}

// ---------- Night report ----------

export interface InboxEntry {
  replayId: string;
  attacker: string;
  attackerIsAi: boolean;
  breached: boolean;
  loot: number;
  ts: number;
  read: boolean;
  /**
   * Optional keep id of the attacker for revenge matchmake.
   * Older inbox rows and degraded clients may omit this.
   */
  attackerKeepId?: string;
}

// ---------- Player ----------

export interface PlayerProfile {
  username: string;
  rating: number;
  rank: number; // 1-based leaderboard rank
  stone: number; // spendable loot currency
  shotsLeft: number; // today's remaining raid shots
  hasKeep: boolean;
  unreadRaids: number;
  /** Live Reddit identity when loaded on init. */
  crest?: import("./crest").SnooCrest;
  /** Latest unread attackers for feed drama (u/names + breach). */
  lastRaiders?: Array<{
    attacker: string;
    attackerIsAi: boolean;
    breached: boolean;
  }>;
}
