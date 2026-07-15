/**
 * SIEGE — GameStore: in-memory mirror of server state (spec §2.2), hydrated
 * from GET /api/init and refreshed after each network round-trip. Scenes read
 * from here and pass small payloads via scene.start(key, data).
 */
import type { Keep, PlayerProfile, Replay } from "../../shared/types";
import { RATING_START, DAILY_SHOTS } from "../../shared/constants";

export type PendingReplay = { replay: Replay; keep: Keep };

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
}

export const store = new Store();
