/**
 * SIEGE — daily cron (spec §9.2 + the BINDING RULING in §9.3). Runs 1-3
 * real headless matter-js ghost sieges (core/ghostSiege.ts) against every
 * active player's CURRENT layout, so a zero-population judge still gets a
 * genuine, physically-true "you were raided overnight" Night Report.
 */
import { Hono } from "hono";
import { ensureSeed, seedKeepIds } from "../core/seed";
import { runGhostRaid } from "../core/ghostSiege";
import { validateReplay } from "../core/validation";
import { settleRaid } from "../core/settle";
import { allRatedMembers, clearStaleShield, getKeep, getUserKeepId, yesterdayUtc } from "../core/redis";

export const scheduler = new Hono();

const MIN_GHOST_RAIDS = 1;
const MAX_GHOST_RAIDS = 3;

scheduler.post("/daily", async (c) => {
  await ensureSeed();

  const yesterday = yesterdayUtc();
  const seedIds = seedKeepIds();

  const members = await allRatedMembers();
  let playersConsidered = 0;
  let sieged = 0;
  let skippedInvalid = 0;

  for (const m of members) {
    const keepId = await getUserKeepId(m.member);
    if (!keepId) continue;

    // dated shield keys mostly self-expire (TTL 24h) but clearing yesterday's
    // explicitly means a keep is immediately re-eligible rather than waiting
    // out a stale TTL window (spec §9.2 "clear expired shield keys").
    await clearStaleShield(keepId, yesterday);

    const keep = await getKeep(keepId);
    if (!keep || keep.isAi) continue; // ghost sieges only ever target real players
    if (keep.layout.pieces.length === 0) continue;
    playersConsidered++;

    const raidCount = MIN_GHOST_RAIDS + Math.floor(Math.random() * (MAX_GHOST_RAIDS - MIN_GHOST_RAIDS + 1));
    const attackerKeepIds = pickRandomDistinct(seedIds, raidCount);

    for (const aiKeepId of attackerKeepIds) {
      const aiKeep = await getKeep(aiKeepId);
      if (!aiKeep) continue;

      const replay = runGhostRaid(keep, aiKeep.owner);
      // Even AI raids go through the exact §5.1 gate — a ghost siege that
      // can't pass its own trust boundary is a bug, not a special case.
      const check = validateReplay(replay, keep.layout);
      if (!check.ok) {
        console.error(`[scheduler] ghost siege failed validation (${check.reason}) keep=${keep.id} ai=${aiKeep.owner}`);
        skippedInvalid++;
        continue;
      }

      await settleRaid(replay, keep);
      sieged++;
    }
  }

  return c.json({ ok: true, playersConsidered, sieged, skippedInvalid });
});

function pickRandomDistinct<T>(arr: T[], n: number): T[] {
  const pool = [...arr];
  const out: T[] = [];
  for (let i = 0; i < n && pool.length > 0; i++) {
    const idx = Math.floor(Math.random() * pool.length);
    const [picked] = pool.splice(idx, 1);
    if (picked !== undefined) out.push(picked);
  }
  return out;
}
