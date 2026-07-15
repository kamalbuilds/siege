/**
 * SIEGE — Redis schema layer (spec §8). Devvit Redis supports hashes, sorted
 * sets, and key-value ONLY — no sAdd/sCard. Sets are emulated with
 * hSet+hLen/hKeys/hDel throughout this file, exactly as spec'd.
 *
 * Key prefixes ({u}=username, {k}=keep id, {d}=UTC date YYYYMMDD) match
 * spec §8 verbatim. This module owns every read/write of those keys; no
 * other server file should touch redis directly.
 */
import { redis } from "@devvit/web/server";
import type { ZMember } from "@devvit/redis";
import type { InboxEntry, Keep, KeepLayout, Replay } from "../../shared/types";
import { INBOX_MAX, RATING_START } from "../../shared/constants";

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export function todayUtc(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function yesterdayUtc(now = new Date()): string {
  const prev = new Date(now.getTime() - 24 * 3600 * 1000);
  return todayUtc(prev);
}

// ---------------------------------------------------------------------------
// Key builders (spec §8)
// ---------------------------------------------------------------------------

export const RATING_ZKEY = "rating:z";

export const keepKey = (k: string): string => `keep:${k}`;
export const userKeepIdKey = (u: string): string => `user:keepId:${u}`;
export const shotsKey = (d: string, u: string): string => `shots:${d}:${u}`;
export const raidedKey = (d: string, u: string): string => `raided:${d}:${u}`;
export const raidTokenKey = (token: string): string => `raidtok:${token}`;
export const replayKey = (replayId: string): string => `replay:${replayId}`;
export const inboxKey = (u: string): string => `inbox:${u}`;
export const inboxUnreadKey = (u: string): string => `inbox:unread:${u}`;
export const shieldKey = (d: string, k: string): string => `shield:${d}:${k}`;
export const historyKey = (u: string): string => `history:${u}`;
export const defenseBreachField = (d: string): string => `defenseBreachCount:${d}`;
export const putKeepRateKey = (d: string, u: string): string => `putkeep:${d}:${u}`;

// ---------------------------------------------------------------------------
// Keeps
// ---------------------------------------------------------------------------

function encodeLayout(layout: KeepLayout): string {
  return Buffer.from(JSON.stringify(layout), "utf8").toString("base64");
}

function decodeLayout(b64: string): KeepLayout {
  return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as KeepLayout;
}

export interface KeepMeta {
  createdAt: number;
}

function decodeKeep(id: string, h: Record<string, string>): Keep {
  return {
    id,
    owner: h.owner ?? "",
    isAi: h.isAi === "1",
    layout: decodeLayout(h.layout ?? ""),
    budget: Number(h.budget ?? "100"),
    rating: Number(h.rating ?? RATING_START),
    shielded: h.shield === "1",
    rookie: h.rookie === "1",
  };
}

export async function getKeepRaw(id: string): Promise<Record<string, string> | undefined> {
  const h = await redis.hGetAll(keepKey(id));
  if (!h || Object.keys(h).length === 0) return undefined;
  return h;
}

export async function getKeep(id: string): Promise<Keep | undefined> {
  const h = await getKeepRaw(id);
  if (!h) return undefined;
  return decodeKeep(id, h);
}

export async function getKeepMeta(id: string): Promise<KeepMeta | undefined> {
  const h = await getKeepRaw(id);
  if (!h) return undefined;
  return { createdAt: Number(h.createdAt ?? "0") };
}

export async function saveKeep(keep: Keep, createdAt?: number): Promise<void> {
  const fields: Record<string, string> = {
    owner: keep.owner,
    isAi: keep.isAi ? "1" : "0",
    seed: String(keep.layout.seed),
    layout: encodeLayout(keep.layout),
    budget: String(keep.budget),
    rating: String(keep.rating),
    rookie: keep.rookie ? "1" : "0",
    shield: keep.shielded ? "1" : "0",
  };
  if (createdAt !== undefined) fields.createdAt = String(createdAt);
  await redis.hSet(keepKey(keep.id), fields);
}

export async function keepExists(id: string): Promise<boolean> {
  return (await redis.exists(keepKey(id))) > 0;
}

export async function getUserKeepId(u: string): Promise<string | undefined> {
  return redis.get(userKeepIdKey(u));
}

export async function setUserKeepId(u: string, keepId: string): Promise<void> {
  await redis.set(userKeepIdKey(u), keepId);
}

// ---------------------------------------------------------------------------
// Ratings (leaderboard)
// ---------------------------------------------------------------------------

export async function getRating(u: string): Promise<number> {
  const s = await redis.zScore(RATING_ZKEY, u);
  return s ?? RATING_START;
}

/** Spendable Stone wallet (accumulated raid loot, spec §6.3). */
const stoneKey = (u: string) => `stone:${u}`;
export async function getStone(u: string): Promise<number> {
  const v = await redis.get(stoneKey(u));
  return v ? parseInt(v, 10) || 0 : 0;
}
export async function incrStone(u: string, by: number): Promise<number> {
  return redis.incrBy(stoneKey(u), by);
}

export async function setRating(u: string, rating: number): Promise<void> {
  const member: ZMember = { member: u, score: rating };
  await redis.zAdd(RATING_ZKEY, member);
}

/** Keeps a player's own keep's cached `rating` field in sync with rating:z. */
export async function syncPlayerRating(u: string, rating: number): Promise<void> {
  await setRating(u, rating);
  const keepId = await getUserKeepId(u);
  if (keepId) await redis.hSet(keepKey(keepId), { rating: String(rating) });
}

/** 1-based descending rank (1 = highest rating). */
export async function rankOf(u: string): Promise<number> {
  const card = await redis.zCard(RATING_ZKEY);
  const ascRank = await redis.zRank(RATING_ZKEY, u);
  if (ascRank === undefined) return card + 1;
  return card - ascRank;
}

export async function topN(n: number): Promise<{ member: string; score: number }[]> {
  return redis.zRange(RATING_ZKEY, 0, n - 1, { by: "rank", reverse: true });
}

/** All rating:z members ascending by score (used for band queries and cron sweeps). */
export async function ratingBand(
  rating: number,
  band: number
): Promise<{ member: string; score: number }[]> {
  return redis.zRange(RATING_ZKEY, rating - band, rating + band, { by: "score" });
}

export async function allRatedMembers(): Promise<{ member: string; score: number }[]> {
  return redis.zRange(RATING_ZKEY, 0, -1, { by: "rank" });
}

// ---------------------------------------------------------------------------
// Daily shot allowance (spec §6.2)
// ---------------------------------------------------------------------------

const SHOTS_TTL_S = 48 * 3600;

export async function getShotsRemaining(u: string, dailyShots: number, d = todayUtc()): Promise<number> {
  const key = shotsKey(d, u);
  const existing = await redis.get(key);
  if (existing !== undefined) return parseInt(existing, 10);
  await redis.set(key, String(dailyShots), { nx: true, expiration: new Date(Date.now() + SHOTS_TTL_S * 1000) });
  const v = await redis.get(key);
  return v !== undefined ? parseInt(v, 10) : dailyShots;
}

/** Atomically reserves one shot. Returns {ok:false} and refunds if none remained. */
export async function reserveShot(
  u: string,
  dailyShots: number,
  d = todayUtc()
): Promise<{ ok: boolean; remaining: number }> {
  await getShotsRemaining(u, dailyShots, d); // ensure key initialized
  const key = shotsKey(d, u);
  const remaining = await redis.incrBy(key, -1);
  if (remaining < 0) {
    await redis.incrBy(key, 1);
    return { ok: false, remaining: remaining + 1 };
  }
  return { ok: true, remaining };
}

// ---------------------------------------------------------------------------
// Raided-today dedupe (set emulation via hash, spec §6.5 / §8)
// ---------------------------------------------------------------------------

export async function hasRaidedToday(u: string, keepId: string, d = todayUtc()): Promise<boolean> {
  const v = await redis.hGet(raidedKey(d, u), keepId);
  return v !== undefined;
}

export async function markRaidedToday(u: string, keepId: string, d = todayUtc()): Promise<void> {
  await redis.hSet(raidedKey(d, u), { [keepId]: "1" });
}

export async function raidedTodayKeepIds(u: string, d = todayUtc()): Promise<string[]> {
  return redis.hKeys(raidedKey(d, u));
}

// ---------------------------------------------------------------------------
// PUT /keep rate limit (spec §7: 20/day)
// ---------------------------------------------------------------------------

export async function incrPutKeepCount(u: string, d = todayUtc()): Promise<number> {
  const key = putKeepRateKey(d, u);
  const existing = await redis.get(key);
  if (existing === undefined) {
    await redis.set(key, "0", { nx: true, expiration: new Date(Date.now() + SHOTS_TTL_S * 1000) });
  }
  return redis.incrBy(key, 1);
}

// ---------------------------------------------------------------------------
// Shields (spec §6.5)
// ---------------------------------------------------------------------------

const SHIELD_TTL_S = 24 * 3600;

export async function isShielded(keepId: string, d = todayUtc()): Promise<boolean> {
  const v = await redis.get(shieldKey(d, keepId));
  return v === "1";
}

export async function setShield(keepId: string, d = todayUtc()): Promise<void> {
  await redis.set(shieldKey(d, keepId), "1", { expiration: new Date(Date.now() + SHIELD_TTL_S * 1000) });
  await redis.hSet(keepKey(keepId), { shield: "1" });
}

export async function clearShield(keepId: string, d = todayUtc()): Promise<void> {
  await redis.del(shieldKey(d, keepId));
  await redis.hSet(keepKey(keepId), { shield: "0" });
}

export async function clearStaleShield(keepId: string, staleDate: string): Promise<void> {
  await redis.del(shieldKey(staleDate, keepId));
}

/** Increments today's breach counter for a keep; auto-shields at the threshold. Returns new count. */
export async function recordBreach(keepId: string, threshold: number, d = todayUtc()): Promise<number> {
  const n = await redis.hIncrBy(keepKey(keepId), defenseBreachField(d), 1);
  if (n >= threshold) await setShield(keepId, d);
  return n;
}

// ---------------------------------------------------------------------------
// Raid tokens (in-flight, spec §5.1 / §7 idempotency)
// ---------------------------------------------------------------------------

export interface RaidResultSummaryLite {
  breached: boolean;
  gemHpEnd: number;
  shotsUsed: number;
  loot: number;
  durationMs: number;
  ratingDelta: number;
}

export interface RaidTokenRecord {
  attacker: string;
  target: string;
  exp: number;
  resolved?: RaidResultSummaryLite;
}

const RESOLVED_TOKEN_TTL_S = 7 * 24 * 3600;

export async function createRaidToken(
  attacker: string,
  target: string,
  ttlSeconds: number
): Promise<string> {
  const token = globalThis.crypto.randomUUID();
  const exp = Date.now() + ttlSeconds * 1000;
  const rec: RaidTokenRecord = { attacker, target, exp };
  await redis.set(raidTokenKey(token), JSON.stringify(rec), {
    expiration: new Date(exp),
  });
  return token;
}

export async function getRaidToken(token: string): Promise<RaidTokenRecord | undefined> {
  const raw = await redis.get(raidTokenKey(token));
  if (!raw) return undefined;
  return JSON.parse(raw) as RaidTokenRecord;
}

export async function resolveRaidToken(
  token: string,
  rec: RaidTokenRecord,
  summary: RaidResultSummaryLite
): Promise<void> {
  const resolved: RaidTokenRecord = { ...rec, resolved: summary };
  await redis.set(raidTokenKey(token), JSON.stringify(resolved), {
    expiration: new Date(Date.now() + RESOLVED_TOKEN_TTL_S * 1000),
  });
}

// ---------------------------------------------------------------------------
// Replays
// ---------------------------------------------------------------------------

const REPLAY_TTL_S = 7 * 24 * 3600;

export async function saveReplay(replayId: string, replay: Replay): Promise<void> {
  await redis.set(replayKey(replayId), JSON.stringify(replay), {
    expiration: new Date(Date.now() + REPLAY_TTL_S * 1000),
  });
}

export async function getReplay(replayId: string): Promise<Replay | undefined> {
  const raw = await redis.get(replayKey(replayId));
  if (!raw) return undefined;
  return JSON.parse(raw) as Replay;
}

// ---------------------------------------------------------------------------
// Night-report inbox (set emulation via hash, spec §8)
// ---------------------------------------------------------------------------

export async function addToInbox(u: string, entry: InboxEntry): Promise<void> {
  await redis.hSet(inboxKey(u), { [entry.replayId]: JSON.stringify(entry) });
  await redis.incrBy(inboxUnreadKey(u), 1);
  await evictInboxOverflow(u);
}

async function evictInboxOverflow(u: string): Promise<void> {
  const len = await redis.hLen(inboxKey(u));
  if (len <= INBOX_MAX) return;
  const all = await redis.hGetAll(inboxKey(u));
  const entries = Object.entries(all).map(([field, raw]) => ({
    field,
    entry: JSON.parse(raw) as InboxEntry,
  }));
  entries.sort((a, b) => a.entry.ts - b.entry.ts);
  const overflow = len - INBOX_MAX;
  const readFirst = entries.filter((x) => x.entry.read);
  const pool = readFirst.length >= overflow ? readFirst : entries;
  const toDelete = pool.slice(0, overflow).map((x) => x.field);
  if (toDelete.length > 0) await redis.hDel(inboxKey(u), toDelete);
}

export async function getUnreadCount(u: string): Promise<number> {
  const v = await redis.get(inboxUnreadKey(u));
  return v ? parseInt(v, 10) : 0;
}

export async function getInboxEntries(u: string): Promise<InboxEntry[]> {
  const all = await redis.hGetAll(inboxKey(u));
  return Object.values(all)
    .map((raw) => JSON.parse(raw) as InboxEntry)
    .sort((a, b) => b.ts - a.ts);
}

/** Marks every currently-unread entry as read and zeroes the unread counter. */
export async function markInboxRead(u: string, entries: InboxEntry[]): Promise<void> {
  const updates: Record<string, string> = {};
  for (const e of entries) {
    if (!e.read) {
      updates[e.replayId] = JSON.stringify({ ...e, read: true });
    }
  }
  if (Object.keys(updates).length > 0) await redis.hSet(inboxKey(u), updates);
  await redis.set(inboxUnreadKey(u), "0");
}

// ---------------------------------------------------------------------------
// Raid history (spec §8)
// ---------------------------------------------------------------------------

export async function addHistory(u: string, replayId: string, ts: number): Promise<void> {
  const member: ZMember = { member: replayId, score: ts };
  await redis.zAdd(historyKey(u), member);
}
