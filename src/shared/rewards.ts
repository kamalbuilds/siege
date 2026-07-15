/**
 * SIEGE reward math: stars, renown points, daily mission tiers.
 * Pure functions so Home and Raid highlight never disagree.
 */

export type SiegeMissionId = "scout" | "breach" | "fortify" | "revenge";

export interface SiegeMission {
  id: SiegeMissionId;
  label: string;
  blurb: string;
}

export const SIEGE_MISSIONS: readonly SiegeMission[] = [
  { id: "scout", label: "SCOUT RAID", blurb: "Finish one raid (any keep)" },
  { id: "breach", label: "BREACH", blurb: "Crack a gem open" },
  { id: "fortify", label: "FORTIFY", blurb: "Place your keep (3 pieces)" },
  { id: "revenge", label: "REVENGE", blurb: "Raid a friend or revenge target" },
] as const;

export function raidStars(opts: {
  breached: boolean;
  gemHpEnd: number;
  gemMaxHp: number;
  shotsUsed: number;
}): number {
  if (opts.breached) {
    // 3 stars for 1-shot breach, 2 for normal, still 2 if messy
    if (opts.shotsUsed <= 1) return 3;
    if (opts.shotsUsed <= 2) return 3;
    return 2;
  }
  const dmg = Math.max(0, opts.gemMaxHp - opts.gemHpEnd);
  if (dmg >= opts.gemMaxHp * 0.5) return 2;
  if (dmg > 0) return 1;
  return 0;
}

export function raidPoints(opts: {
  breached: boolean;
  gemHpEnd: number;
  gemMaxHp: number;
  loot: number;
  ratingDelta: number;
  stars: number;
}): number {
  const dmg = Math.max(0, opts.gemMaxHp - opts.gemHpEnd);
  const dmgPts = Math.round((dmg / Math.max(1, opts.gemMaxHp)) * 200);
  const breachBonus = opts.breached ? 250 : 0;
  const starBonus = opts.stars * 50;
  const lootPts = Math.max(0, opts.loot) * 8;
  const ratingPts = Math.max(0, opts.ratingDelta) * 4;
  return dmgPts + breachBonus + starBonus + lootPts + ratingPts;
}

export function starGlyphs(stars: number): string {
  const s = Math.max(0, Math.min(3, Math.round(stars)));
  return "★".repeat(s) + "☆".repeat(3 - s);
}

export function coachingTip(opts: { breached: boolean; gemHpEnd: number; gemMaxHp: number }): string {
  if (opts.breached) return "Gem down. Fortify your keep or dare a friend.";
  const dmg = opts.gemMaxHp - opts.gemHpEnd;
  if (dmg <= 0) return "Aim higher. Pull longer, release when the arc kisses the gem.";
  if (dmg < opts.gemMaxHp * 0.5) return "You chipped it. Next raid: aim for TNT chains under the gem.";
  return "Almost breached. One cleaner shot on the support column.";
}

const MISSION_KEY = "siege:missionsToday";

function dayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export type MissionProgress = Record<SiegeMissionId, boolean>;

type Kv = { getItem(k: string): string | null; setItem(k: string, v: string): void };

function storage(): Kv | null {
  try {
    const g = globalThis as unknown as { localStorage?: Kv };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadMissionProgress(): MissionProgress {
  const empty: MissionProgress = { scout: false, breach: false, fortify: false, revenge: false };
  try {
    const raw = storage()?.getItem(MISSION_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as { day?: string; done?: Partial<MissionProgress> };
    if (parsed.day !== dayKey()) return empty;
    return { ...empty, ...(parsed.done ?? {}) };
  } catch {
    return empty;
  }
}

export function markMission(id: SiegeMissionId): MissionProgress {
  const cur = loadMissionProgress();
  cur[id] = true;
  try {
    storage()?.setItem(MISSION_KEY, JSON.stringify({ day: dayKey(), done: cur }));
  } catch {
    /* ignore */
  }
  return cur;
}
