/**
 * SIEGE — GameStore: in-memory mirror of server state (spec §2.2), hydrated
 * from GET /api/init and refreshed after each network round-trip. Scenes read
 * from here and pass small payloads via scene.start(key, data).
 */
import type { Keep, PlayerProfile, Replay } from "../../shared/types";
import { RATING_START, DAILY_SHOTS } from "../../shared/constants";

export type PendingReplay = { replay: Replay; keep: Keep };

/** Revenge chip on Home "Most Wanted" strip (from night report / local cache). */
export type RevengeTarget = {
  username: string;
  isAi: boolean;
  /** present when inbox/settlement provided attacker keep id */
  keepId?: string;
  breached: boolean;
  ts: number;
};

/** Last completed raid recap for Home power-fantasy chip. */
export type LastRaidRecap = {
  breached: boolean;
  defender: string;
  defenderIsAi: boolean;
  ratingDelta: number;
  loot: number;
  shotsUsed: number;
  ts: number;
};

const RATING_SNAPSHOT_KEY = "siege:lastSessionRating";
const REVENGE_TARGETS_KEY = "siege:revengeTargets";
const NIGHT_BANNER_KEY = "siege:showNightRatingBanner";
const LAST_RAID_KEY = "siege:lastRaidRecap";

function readLastSessionRating(): number | null {
  try {
    const raw = localStorage.getItem(RATING_SNAPSHOT_KEY);
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeLastSessionRating(rating: number): void {
  try {
    localStorage.setItem(RATING_SNAPSHOT_KEY, String(rating));
  } catch {
    /* private mode / blocked storage — trend arrow just stays flat */
  }
}

function readRevengeTargets(): RevengeTarget[] {
  try {
    const raw = localStorage.getItem(REVENGE_TARGETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RevengeTarget[];
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function writeRevengeTargets(targets: RevengeTarget[]): void {
  try {
    localStorage.setItem(REVENGE_TARGETS_KEY, JSON.stringify(targets.slice(0, 8)));
  } catch {
    /* ignore */
  }
}

function readNightBannerFlag(): boolean {
  try {
    return localStorage.getItem(NIGHT_BANNER_KEY) === "1";
  } catch {
    return false;
  }
}

function writeNightBannerFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(NIGHT_BANNER_KEY, "1");
    else localStorage.removeItem(NIGHT_BANNER_KEY);
  } catch {
    /* ignore */
  }
}

function readLastRaidRecap(): LastRaidRecap | null {
  try {
    const raw = localStorage.getItem(LAST_RAID_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastRaidRecap;
    if (!parsed || typeof parsed.defender !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLastRaidRecap(recap: LastRaidRecap): void {
  try {
    localStorage.setItem(LAST_RAID_KEY, JSON.stringify(recap));
  } catch {
    /* ignore */
  }
}

class Store {
  profile: PlayerProfile = {
    username: "you",
    rating: RATING_START,
    rank: 0,
    stone: 0,
    shotsLeft: DAILY_SHOTS,
    hasKeep: false,
    unreadRaids: 0,
  };
  nightReportPending = false;
  /** Rating observed at the end of the previous app session (for Home trend arrow). */
  lastSessionRating: number | null = readLastSessionRating();
  /** the keep currently being raided (target) */
  raidTarget: Keep | null = null;
  /** token reserved from /api/raid-start for the in-flight raid */
  raidToken: string | null = null;
  /** replay + its keep to hand to ReplayScene without a re-fetch */
  pendingReplay: PendingReplay | null = null;
  /** true after the very first raid completes (soft-gate to editor, spec §1.1) */
  firstRaidDone = false;
  /** Up to a few revenge chips for Home Most Wanted strip. */
  revengeTargets: RevengeTarget[] = readRevengeTargets();
  /** One-shot overnight rating delta banner on Home. */
  showNightRatingBanner = readNightBannerFlag();
  /** Last raid you finished (Home "LAST RAID" chip + rating ghost). */
  lastRaid: LastRaidRecap | null = readLastRaidRecap();

  setProfile(p: PlayerProfile): void {
    this.profile = p;
  }

  /** Call after a real raid settles so Home can flash the highlight. */
  setLastRaid(recap: LastRaidRecap): void {
    this.lastRaid = recap;
    writeLastRaidRecap(recap);
  }

  /**
   * Persist current rating so the next cold open can show a trend arrow.
   * Call when leaving addiction surfaces (Home mount already compared the prior value).
   */
  snapshotRating(): void {
    writeLastSessionRating(this.profile.rating);
  }

  /** Signed delta vs last session. 0 when no prior snapshot. */
  ratingTrend(): number {
    if (this.lastSessionRating == null) return 0;
    return this.profile.rating - this.lastSessionRating;
  }

  /** Call from Boot when overnight raids are waiting. */
  armNightRatingBanner(): void {
    this.showNightRatingBanner = true;
    writeNightBannerFlag(true);
  }

  /** Home consumes the banner once after paint. */
  consumeNightRatingBanner(): boolean {
    if (!this.showNightRatingBanner) return false;
    this.showNightRatingBanner = false;
    writeNightBannerFlag(false);
    return true;
  }

  /**
   * Merge night-report attackers into the Most Wanted strip.
   * Prefer breached entries; keep newest first; max 3 unique usernames.
   */
  mergeRevengeFromInbox(
    entries: Array<{
      attacker: string;
      attackerIsAi: boolean;
      breached: boolean;
      ts: number;
      attackerKeepId?: string;
    }>
  ): void {
    const byName = new Map<string, RevengeTarget>();
    for (const t of this.revengeTargets) byName.set(t.username, t);
    for (const e of entries) {
      if (!e.attacker) continue;
      const prev = byName.get(e.attacker);
      const keepId = e.attackerKeepId ?? prev?.keepId;
      const next: RevengeTarget = {
        username: e.attacker,
        isAi: e.attackerIsAi,
        breached: e.breached || Boolean(prev?.breached),
        ts: Math.max(e.ts, prev?.ts ?? 0),
        ...(keepId ? { keepId } : {}),
      };
      byName.set(e.attacker, next);
    }
    const merged = [...byName.values()].sort((a, b) => {
      if (a.breached !== b.breached) return a.breached ? -1 : 1;
      return b.ts - a.ts;
    });
    this.revengeTargets = merged.slice(0, 6);
    writeRevengeTargets(this.revengeTargets);
  }

  /** Most Wanted chips: up to 3, breached first. */
  mostWanted(limit = 3): RevengeTarget[] {
    return this.revengeTargets
      .slice()
      .sort((a, b) => {
        if (a.breached !== b.breached) return a.breached ? -1 : 1;
        return b.ts - a.ts;
      })
      .slice(0, limit);
  }
}

export const store = new Store();
