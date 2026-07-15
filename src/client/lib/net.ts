/**
 * SIEGE — client API layer. Talks to the Hono server (spec §5) over /api/*.
 * All shapes reuse the frozen shared domain types. Where spec §5 lists an
 * endpoint but not its JSON envelope field names, a `CONTRACT-GAP` comment
 * marks the closest spec-consistent shape chosen here.
 */
import type {
  Keep,
  KeepLayout,
  PlayerProfile,
  Replay,
  InboxEntry,
  RaidResultSummary,
  ShotRecord,
  PackedFrames,
} from "../../shared/types";

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      detail = "";
    }
    throw new Error(`${path} → HTTP ${res.status} ${detail}`.trim());
  }
  return (await res.json()) as T;
}

// CONTRACT-GAP: spec §9.1 says game.html receives initData (profile + pending
// flags) but §5 lists no explicit bootstrap route. Using GET /api/init.
export type BootstrapResponse = {
  profile: PlayerProfile;
  nightReportPending: boolean;
  crest?: import("../../shared/crest").SnooCrest;
};

export type KeepResponse = { keep: Keep | null };
export type TargetKeepResponse = { keep: Keep };

// CONTRACT-GAP: PUT /api/keep body shape unspecified; sending { layout }.
export type PutKeepBody = { layout: KeepLayout };

// CONTRACT-GAP: raid-start req/resp field names unspecified in §5.
export type RaidStartResponse = { raidToken: string; shotsLeft: number };

// CONTRACT-GAP: raid-result body/resp field names unspecified in §5. We submit
// the full Replay (attacker is overwritten server-side) plus the raidToken;
// server recomputes loot/rating and returns the authoritative summary.
export type RaidResultBody = {
  raidToken: string;
  keepId: string;
  seed: number;
  shots: ShotRecord[];
  frames: PackedFrames;
  gemHp: number[];
  result: RaidResultSummary;
};
export type RaidResultResponse = {
  result: RaidResultSummary;
  ratingDelta: number;
  profile: PlayerProfile;
};

// CONTRACT-GAP: night-report envelope unspecified; bundling entries + the
// replays keyed by id + summary counts (§5 says it returns unread replays).
export type NightReportResponse = {
  entries: InboxEntry[];
  replays: Record<string, Replay>;
  raids: number;
  breaches: number;
};

// CONTRACT-GAP: leaderboard envelope unspecified in §5.
export type LeaderboardRow = { username: string; rating: number; rank: number };
export type LeaderboardResponse = { top: LeaderboardRow[]; me: LeaderboardRow | null };

export const api = {
  init(): Promise<BootstrapResponse> {
    return jsonFetch<BootstrapResponse>("/api/init");
  },
  /** Post brag/challenge text as a comment on the host post (feed-native). */
  share(text: string): Promise<{ ok: true; commentId: string }> {
    return jsonFetch<{ ok: true; commentId: string }>("/api/share", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  },
  getMyKeep(): Promise<KeepResponse> {
    return jsonFetch<KeepResponse>("/api/keep");
  },
  putKeep(layout: KeepLayout): Promise<TargetKeepResponse> {
    const body: PutKeepBody = { layout };
    return jsonFetch<TargetKeepResponse>("/api/keep", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },
  getKeep(id: string): Promise<TargetKeepResponse> {
    return jsonFetch<TargetKeepResponse>(`/api/keep/${encodeURIComponent(id)}`);
  },
  /**
   * Matchmake a raid target. Optional revengeTargetKeepId uses the server
   * revenge exception (spec §6.5). Degrades to band matchmake when omitted.
   */
  matchmake(opts?: {
    revengeTargetKeepId?: string;
    challengeUsername?: string;
  }): Promise<
    TargetKeepResponse & {
      revenge?: boolean;
      friendChallenge?: boolean;
      crest?: import("../../shared/crest").SnooCrest;
    }
  > {
    const body: { revengeTargetKeepId?: string; challengeUsername?: string } = {};
    if (opts?.revengeTargetKeepId != null && opts.revengeTargetKeepId !== "") {
      body.revengeTargetKeepId = opts.revengeTargetKeepId;
    }
    if (opts?.challengeUsername != null && opts.challengeUsername !== "") {
      body.challengeUsername = opts.challengeUsername;
    }
    return jsonFetch<
      TargetKeepResponse & {
        revenge?: boolean;
        friendChallenge?: boolean;
        crest?: import("../../shared/crest").SnooCrest;
      }
    >("/api/matchmake", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  // CONTRACT-GAP: revenge target passed via optional { targetKeepId } (spec
  // §6.5 revenge exception); server ignores it for normal matchmaking.
  raidStart(targetKeepId: string): Promise<RaidStartResponse> {
    return jsonFetch<RaidStartResponse>("/api/raid-start", {
      method: "POST",
      body: JSON.stringify({ targetKeepId }),
    });
  },
  raidResult(body: RaidResultBody): Promise<RaidResultResponse> {
    return jsonFetch<RaidResultResponse>("/api/raid-result", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  nightReport(): Promise<NightReportResponse> {
    return jsonFetch<NightReportResponse>("/api/night-report");
  },
  leaderboard(): Promise<LeaderboardResponse> {
    return jsonFetch<LeaderboardResponse>("/api/leaderboard");
  },
};
