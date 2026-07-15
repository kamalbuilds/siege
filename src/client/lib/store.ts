/**
 * SIEGE — GameStore: in-memory mirror of server state (spec §2.2), hydrated
 * from GET /api/init and refreshed after each network round-trip. Scenes read
 * from here and pass small payloads via scene.start(key, data).
 */
import type { Keep, PlayerProfile, Replay } from "../../shared/types";
import { RATING_START, DAILY_SHOTS } from "../../shared/constants";

export type PendingReplay = { replay: Replay; keep: Keep };

const RATING_SNAPSHOT_KEY = "siege:lastSessionRating";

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

  setProfile(p: PlayerProfile): void {
    this.profile = p;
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
}

export const store = new Store();
