/**
 * SIEGE — the 8 spec §5 endpoints. All scoring/loot math is
 * server-authoritative (spec §5.1, §6, §7). Devvit injects the calling
 * username via context; we never trust a client-sent identity.
 */
import { Hono } from "hono";
import type { Context as HonoContext } from "hono";
import { randomUUID } from "node:crypto";
import { context, reddit } from "@devvit/web/server";
import type { Keep, KeepLayout, PlayerProfile, Replay } from "../../shared/types";
import { DAILY_SHOTS, PROJECTILES_PER_RAID, RAID_TOKEN_TTL_S, RATING_BAND } from "../../shared/constants";
import { budgetForRating, isComplete, layoutCost, validateLayout } from "../core/economy";
import { validateReplay } from "../core/validation";
import { settleRaid } from "../core/settle";
import { ensureSeed, seedKeepIds } from "../core/seed";
import { runGhostRaid } from "../core/ghostSiege";
import {
  createRaidToken,
  getInboxEntries,
  getKeep,
  getRaidToken,
  getRating,
  getReplay,
  getShotsRemaining,
  getStone,
  getUnreadCount,
  getUserKeepId,
  hasRaidedToday,
  incrPutKeepCount,
  isShielded,
  markInboxRead,
  markRaidedToday,
  rankOf,
  ratingBand,
  reserveShot,
  resolveRaidToken,
  saveKeep,
  setUserKeepId,
  topN,
} from "../core/redis";
import { loadSnooCrest } from "../core/crest";
import { friendChallengeLine } from "../../shared/crest";

export const api = new Hono();

const PUT_KEEP_DAILY_LIMIT = 20;
const PUT_KEEP_MAX_BYTES = 8 * 1024;
const RAID_RESULT_MAX_BYTES = 24 * 1024 + 2048; // §4.2 24KB replay + JSON/token overhead

type RejectReason = string;

function reject(c: HonoContext, reason: RejectReason, status: 422 | 400 | 401 | 404 = 422) {
  return c.json({ ok: false, reason }, status);
}

async function requireUsername(): Promise<string | undefined> {
  if (context.username) return context.username;
  try {
    const u = await reddit.getCurrentUsername();
    return u ?? undefined;
  } catch {
    return undefined;
  }
}

function newKeepId(): string {
  return `k_${randomUUID()}`;
}

/** Assemble the caller's live PlayerProfile (spec §; matches client net.ts). */
async function buildProfile(username: string): Promise<PlayerProfile> {
  const keepId = await getUserKeepId(username);
  const [keep, rating, rank, shotsLeft, unreadRaids, stone, inbox] = await Promise.all([
    keepId ? getKeep(keepId) : Promise.resolve(undefined),
    getRating(username),
    rankOf(username),
    getShotsRemaining(username, DAILY_SHOTS),
    getUnreadCount(username),
    getStone(username),
    getInboxEntries(username),
  ]);
  const lastRaiders = inbox
    .filter((e) => !e.read)
    .slice(0, 3)
    .map((e) => ({
      attacker: e.attacker,
      attackerIsAi: e.attackerIsAi,
      breached: e.breached,
    }));
  return {
    username,
    rating,
    rank,
    stone,
    shotsLeft,
    hasKeep: !!keep,
    unreadRaids,
    ...(lastRaiders.length > 0 ? { lastRaiders } : {}),
  };
}

// ---------------------------------------------------------------------------
// GET /api/init — bootstrap for game.html + splash.html (client net.ts)
// ---------------------------------------------------------------------------

api.get("/init", async (c) => {
  await ensureSeed();
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);
  const [profile, crest] = await Promise.all([buildProfile(username), loadSnooCrest(username)]);
  profile.crest = crest;
  return c.json({ profile, nightReportPending: profile.unreadRaids > 0, crest });
});

// ---------------------------------------------------------------------------
// POST /api/share — post raid brag to the feed comment (Wreckage pattern)
// ---------------------------------------------------------------------------

api.post("/share", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);
  if (!context.postId) return reject(c, "NO_POST_CONTEXT", 400);

  let body: { text?: string };
  try {
    body = (await c.req.json()) as { text?: string };
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const text = (body.text ?? "").trim().slice(0, 900);
  if (!text) return reject(c, "MISSING_TEXT", 400);

  try {
    const comment = await reddit.submitComment({ id: context.postId, text });
    return c.json({ ok: true as const, commentId: comment.id });
  } catch (err) {
    console.error("[share] submitComment failed:", err);
    return reject(c, "SHARE_FAILED", 422);
  }
});

// ---------------------------------------------------------------------------
// POST /api/challenge — clipboard payload to dare a friend to raid you / each other
// ---------------------------------------------------------------------------

api.post("/challenge", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);
  let body: { targetUsername?: string };
  try {
    body = (await c.req.json()) as { targetUsername?: string };
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const target = (body.targetUsername ?? "").trim().replace(/^u\//i, "");
  if (!target || !/^[A-Za-z0-9_-]{2,32}$/.test(target)) return reject(c, "BAD_USERNAME", 400);
  if (target.toLowerCase() === username.toLowerCase()) return reject(c, "SELF_CHALLENGE", 400);

  const [me, them, myKeepId, theirKeepId] = await Promise.all([
    loadSnooCrest(username),
    loadSnooCrest(target),
    getUserKeepId(username),
    getUserKeepId(target),
  ]);
  const text = friendChallengeLine({
    game: "SIEGE",
    challenger: username,
    target,
    hook: theirKeepId
      ? `I dare you to crack my keep. Your keep is already marked. ${me.renownLabel} vs ${them.renownLabel}.`
      : `Build a keep in SIEGE so I can raid you. ${me.renownLabel} here. Your walls won't last.`,
  });

  // Feed-native share when opened from a post (Wreckage pattern). Clipboard is fallback.
  let commentId: string | null = null;
  if (context.postId) {
    try {
      const comment = await reddit.submitComment({ id: context.postId, text });
      commentId = comment.id;
    } catch (err) {
      console.error("[challenge] submitComment failed:", err);
    }
  }

  return c.json({
    ok: true as const,
    me,
    them,
    text,
    myHasKeep: !!myKeepId,
    theirHasKeep: !!theirKeepId,
    commentId,
  });
});

// ---------------------------------------------------------------------------
// GET /api/keep — caller's own keep + profile bootstrap
// ---------------------------------------------------------------------------

api.get("/keep", async (c) => {
  await ensureSeed();
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  const keepId = await getUserKeepId(username);
  const keep = keepId ? await getKeep(keepId) : undefined;
  const profile = await buildProfile(username);

  return c.json({ keep: keep ?? null, profile });
});

// ---------------------------------------------------------------------------
// PUT /api/keep — create/replace caller's keep layout
// ---------------------------------------------------------------------------

api.put("/keep", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  const raw = await c.req.text();
  if (raw.length > PUT_KEEP_MAX_BYTES) return reject(c, "PAYLOAD_TOO_LARGE");

  let body: { layout?: KeepLayout };
  try {
    body = JSON.parse(raw) as { layout?: KeepLayout };
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const layout = body.layout;
  if (!layout || !layout.gem || !Array.isArray(layout.pieces)) return reject(c, "MISSING_LAYOUT", 400);

  const putCount = await incrPutKeepCount(username);
  if (putCount > PUT_KEEP_DAILY_LIMIT) return reject(c, "RATE_LIMITED");

  const rating = await getRating(username);
  const budget = budgetForRating(rating);
  const check = validateLayout(layout, budget);
  if (!check.ok) return reject(c, check.reason);

  const existingId = await getUserKeepId(username);
  const existing = existingId ? await getKeep(existingId) : undefined;

  const keepId = existing?.id ?? newKeepId();
  const keep: Keep = {
    id: keepId,
    owner: username,
    isAi: false,
    layout,
    budget,
    rating,
    shielded: existing?.shielded ?? false,
    rookie: existing?.rookie ?? true,
  };

  await saveKeep(keep, existing ? undefined : Date.now());
  if (!existing) {
    await setUserKeepId(username, keepId);
    // Magic: first keep instantly earns a real ghost Night Report (demo-ready Hook).
    void welcomeGhostRaid(keep).catch((err) =>
      console.error("[api] welcome ghost raid failed:", err)
    );
  }

  return c.json({ keep, cost: layoutCost(layout), budget });
});

/** One AI ghost siege against a brand-new keep so overnight drama exists immediately. */
async function welcomeGhostRaid(keep: Keep): Promise<void> {
  await ensureSeed();
  const seeds = seedKeepIds();
  if (seeds.length === 0) return;
  const aiKeepId = seeds[Math.floor(Math.random() * seeds.length)]!;
  const aiKeep = await getKeep(aiKeepId);
  if (!aiKeep) return;
  const replay = runGhostRaid(keep, aiKeep.owner);
  const check = validateReplay(replay, keep.layout);
  if (!check.ok) {
    console.error("[api] welcome ghost invalid:", check.reason);
    return;
  }
  await settleRaid(replay, keep);
}

// ---------------------------------------------------------------------------
// GET /api/keep/:id — fetch a target keep for raiding
// ---------------------------------------------------------------------------

api.get("/keep/:id", async (c) => {
  const id = c.req.param("id");
  const keep = await getKeep(id);
  if (!keep) return reject(c, "KEEP_NOT_FOUND", 404);
  return c.json({ keep });
});

// ---------------------------------------------------------------------------
// POST /api/matchmake — one raid target in caller's rating band (spec §6.1)
// ---------------------------------------------------------------------------

api.post("/matchmake", async (c) => {
  await ensureSeed();
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  let body: { revengeTargetKeepId?: string; challengeUsername?: string } = {};
  try {
    body = (await c.req.json()) as { revengeTargetKeepId?: string; challengeUsername?: string };
  } catch {
    // no body is fine, this endpoint has no required fields
  }

  // Friend challenge: raid a specific u/username's keep when they have one.
  if (body.challengeUsername) {
    const targetName = body.challengeUsername.trim().replace(/^u\//i, "");
    if (!targetName || !/^[A-Za-z0-9_-]{2,32}$/.test(targetName)) {
      return reject(c, "BAD_USERNAME", 400);
    }
    if (targetName.toLowerCase() === username.toLowerCase()) return reject(c, "SELF_RAID");
    const keepId = await getUserKeepId(targetName);
    if (!keepId) return reject(c, "FRIEND_NO_KEEP", 404);
    const target = await getKeep(keepId);
    if (!target) return reject(c, "KEEP_NOT_FOUND", 404);
    if (await hasRaidedToday(username, target.id)) return reject(c, "ALREADY_RAIDED_TODAY");
    if (await isShielded(keepId)) return reject(c, "TARGET_SHIELDED");
    const crest = await loadSnooCrest(targetName);
    return c.json({ keep: target, revenge: false, friendChallenge: true, crest });
  }

  // Revenge exception (spec §6.5.5): always raidable, still no-repeat, still costs a shot.
  if (body.revengeTargetKeepId) {
    const target = await getKeep(body.revengeTargetKeepId);
    if (!target) return reject(c, "KEEP_NOT_FOUND", 404);
    if (target.owner === username) return reject(c, "SELF_RAID");
    if (await hasRaidedToday(username, target.id)) return reject(c, "ALREADY_RAIDED_TODAY");
    return c.json({ keep: target, revenge: true });
  }

  const rating = await getRating(username);
  const ownKeepId = await getUserKeepId(username);

  const tryBand = async (band: number, global: boolean) => {
    const candidates = global ? await topN(500) : await ratingBand(rating, band);
    const resolved: Keep[] = [];
    for (const cand of candidates) {
      if (cand.member === username) continue;
      const candKeepId = await getUserKeepId(cand.member);
      if (!candKeepId) continue;
      if (candKeepId === ownKeepId) continue;
      if (await hasRaidedToday(username, candKeepId)) continue;
      if (await isShielded(candKeepId)) continue;
      const candKeep = await getKeep(candKeepId);
      if (!candKeep) continue;
      if (!isComplete(candKeep.layout)) continue;
      resolved.push(candKeep);
    }
    return resolved;
  };

  let pool = await tryBand(RATING_BAND, false);
  if (pool.length < 3) pool = await tryBand(RATING_BAND * 2, false);
  if (pool.length < 1) pool = await tryBand(0, true);
  if (pool.length === 0) return reject(c, "NO_CANDIDATES");

  const pick = pool[Math.floor(Math.random() * pool.length)]!;
  return c.json({ keep: pick, revenge: false });
});

// ---------------------------------------------------------------------------
// POST /api/raid-start — reserve a raid slot, lock target for today
// ---------------------------------------------------------------------------

api.post("/raid-start", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  let body: { targetKeepId?: string };
  try {
    body = (await c.req.json()) as { targetKeepId?: string };
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const targetKeepId = body.targetKeepId;
  if (!targetKeepId) return reject(c, "MISSING_TARGET", 400);

  const target = await getKeep(targetKeepId);
  if (!target) return reject(c, "KEEP_NOT_FOUND", 404);
  if (target.owner === username) return reject(c, "SELF_RAID");
  if (await hasRaidedToday(username, targetKeepId)) return reject(c, "ALREADY_RAIDED_TODAY");
  if (await isShielded(targetKeepId)) return reject(c, "TARGET_SHIELDED");

  const reservation = await reserveShot(username, DAILY_SHOTS);
  if (!reservation.ok) return reject(c, "NO_SHOTS_LEFT");

  await markRaidedToday(username, targetKeepId);
  const raidToken = await createRaidToken(username, targetKeepId, RAID_TOKEN_TTL_S);

  return c.json({
    raidToken,
    target,
    shotsLeft: reservation.remaining,
    projectiles: PROJECTILES_PER_RAID,
  });
});

// ---------------------------------------------------------------------------
// POST /api/raid-result — the trust boundary (spec §5.1)
// ---------------------------------------------------------------------------

api.post("/raid-result", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  const raw = await c.req.text();
  if (raw.length > RAID_RESULT_MAX_BYTES) return reject(c, "PAYLOAD_TOO_LARGE");

  // Client sends a FLAT body (client net.ts RaidResultBody). The Replay is
  // ASSEMBLED SERVER-SIDE: layout, attacker, attackerIsAi are injected from
  // trusted state, never accepted from the client (spec §5.1 trust boundary).
  let body: {
    raidToken?: string;
    keepId?: string;
    seed?: number;
    shots?: Replay["shots"];
    frames?: Replay["frames"];
    gemHp?: number[];
    result?: Replay["result"];
  };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return reject(c, "BAD_JSON", 400);
  }
  const { raidToken, keepId, seed, shots, frames, gemHp, result } = body;
  if (!raidToken || !keepId || seed === undefined || !shots || !frames || !gemHp || !result) {
    return reject(c, "MISSING_FIELDS", 400);
  }

  // 1. token check (spec §5.1.1)
  const tokenRec = await getRaidToken(raidToken);
  if (!tokenRec) return reject(c, "TOKEN_INVALID");
  if (tokenRec.exp < Date.now()) return reject(c, "TOKEN_EXPIRED");
  if (tokenRec.attacker !== username) return reject(c, "TOKEN_MISMATCH");

  // Idempotency (spec §7): replaying the same token is a no-op, not a double-count.
  if (tokenRec.resolved) {
    const profile = await buildProfile(username);
    return c.json({ result: tokenRec.resolved, ratingDelta: tokenRec.resolved.ratingDelta, profile, idempotent: true });
  }

  if (keepId !== tokenRec.target) return reject(c, "TARGET_MISMATCH");

  const targetKeep = await getKeep(tokenRec.target);
  if (!targetKeep) return reject(c, "TARGET_GONE");

  // Assemble the authoritative Replay: layout snapshotted from the target keep
  // at validation time (not client-supplied), attacker = authenticated caller.
  const replay: Replay = {
    v: 1,
    keepId,
    attacker: username,
    attackerIsAi: false,
    seed,
    layout: targetKeep.layout,
    shots,
    frames,
    gemHp,
    result,
  };

  // 2-4. shot sanity, trajectory continuity, monotonic HP, proximity gate
  const validation = validateReplay(replay, targetKeep.layout);
  if (!validation.ok) return reject(c, validation.reason);

  // 5-6. server-authoritative loot/ELO, persistence (settle.ts)
  const outcome = await settleRaid(replay, targetKeep);

  const summary = {
    breached: replay.result.breached,
    gemHpEnd: replay.result.gemHpEnd,
    shotsUsed: replay.result.shotsUsed,
    loot: outcome.loot,
    durationMs: replay.result.durationMs,
    ratingDelta: outcome.ratingDelta,
  };
  await resolveRaidToken(raidToken, tokenRec, summary);

  const profile = await buildProfile(username);
  return c.json({ result: summary, ratingDelta: outcome.ratingDelta, profile });
});

// ---------------------------------------------------------------------------
// GET /api/night-report — unread replays on caller's keep, marks batch read
// ---------------------------------------------------------------------------

api.get("/night-report", async (c) => {
  const username = await requireUsername();
  if (!username) return reject(c, "UNAUTHENTICATED", 401);

  const allEntries = await getInboxEntries(username);
  const unread = allEntries.filter((e) => !e.read);

  // Client net.ts NightReportResponse: { entries, replays keyed by id, raids, breaches }
  const replays: Record<string, Replay> = {};
  await Promise.all(
    unread.map(async (e) => {
      const r = await getReplay(e.replayId);
      if (r) replays[e.replayId] = r;
    })
  );

  await markInboxRead(username, allEntries);

  // Only surface entries whose replay actually resolved, so the client never
  // renders a night-report row with no clip behind it.
  const entries = unread.filter((e) => replays[e.replayId] !== undefined);

  return c.json({
    entries,
    replays,
    raids: entries.length,
    breaches: entries.filter((e) => e.breached).length,
  });
});

// ---------------------------------------------------------------------------
// GET /api/leaderboard — top-N + caller's rank (spec §5)
// ---------------------------------------------------------------------------

api.get("/leaderboard", async (c) => {
  const username = await requireUsername();
  const nParam = c.req.query("n");
  const n = Math.min(100, Math.max(1, nParam ? parseInt(nParam, 10) || 50 : 50));

  const top = await topN(n);
  const entries = top.map((t, i) => ({ username: t.member, rating: t.score, rank: i + 1 }));

  if (!username) return c.json({ top: entries, me: null });

  const me = { username, rating: await getRating(username), rank: await rankOf(username) };
  return c.json({ top: entries, me });
});
