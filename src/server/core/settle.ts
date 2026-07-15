/**
 * SIEGE — shared raid-settlement path. Used by both `/api/raid-result`
 * (real player raids, after §5.1 validation) and the daily ghost-siege
 * scheduler (AI raids, spec §9.3), so loot/ELO/inbox/shield bookkeeping is
 * identical and idempotent regardless of who's attacking.
 */
import { randomUUID } from "node:crypto";
import type { InboxEntry, Keep, Replay } from "../../shared/types";
import { SHIELD_AFTER_BREACHES } from "../../shared/constants";
import { applyElo, computeLoot } from "./economy";
import {
  addHistory,
  addToInbox,
  getRating,
  getUserKeepId,
  incrStone,
  recordBreach,
  saveKeep,
  saveReplay,
  syncPlayerRating,
} from "./redis";

export interface SettleOutcome {
  replayId: string;
  loot: number;
  ratingDelta: number;
  attackerRating: number;
  defenderRating: number;
}

/**
 * Persists a validated replay: server-authoritative loot + ELO (spec
 * §6.3/§6.4), replay storage, defender inbox delivery, raid history, and
 * the breach-shield counter (spec §6.5). Never trusts `replay.result.loot`
 * from the caller — it's recomputed here.
 */
export async function settleRaid(replay: Replay, targetKeep: Keep): Promise<SettleOutcome> {
  const loot = computeLoot(replay.result.breached, targetKeep.rating, replay.result.shotsUsed);

  const attackerRatingBefore = await getRating(replay.attacker);
  const defenderRatingBefore = targetKeep.rating;

  // Tutorial / cold-open soft landing: failed raids on AI keeps never burn rating.
  // Winning vs AI still pays full ELO so a clean breach feels real.
  // Human-vs-human always uses full zero-sum ELO (the multiplayer stake).
  const practiceAiFail =
    !replay.attackerIsAi && targetKeep.isAi && !replay.result.breached;
  const elo = practiceAiFail
    ? {
        attackerRating: attackerRatingBefore,
        defenderRating: defenderRatingBefore,
        delta: 0,
      }
    : applyElo(attackerRatingBefore, defenderRatingBefore, replay.result.breached);

  if (!practiceAiFail) {
    await syncPlayerRating(replay.attacker, elo.attackerRating);
    await syncPlayerRating(targetKeep.owner, elo.defenderRating);
  }

  // Credit attacker's Stone wallet with the loot (spec §6.3). Ghost/AI raids
  // attack players and never claim loot for themselves, so this is a no-op for
  // AI attackers only when loot is 0; a breaching AI still awards the human
  // nothing here because the AI is the attacker — defender loss is rating-only.
  if (loot > 0) await incrStone(replay.attacker, loot);

  const updatedTargetKeep: Keep = { ...targetKeep, rating: elo.defenderRating };
  await saveKeep(updatedTargetKeep);

  const replayId = `r_${randomUUID()}`;
  const finalReplay: Replay = { ...replay, result: { ...replay.result, loot } };
  await saveReplay(replayId, finalReplay);

  const ts = Date.now();
  // Best-effort revenge target: AI seed keeps and human keeps both map owner → keep id.
  const attackerKeepId = await getUserKeepId(replay.attacker);
  const entry: InboxEntry = {
    replayId,
    attacker: replay.attacker,
    attackerIsAi: replay.attackerIsAi,
    breached: replay.result.breached,
    loot,
    ts,
    read: false,
    ...(attackerKeepId ? { attackerKeepId } : {}),
  };
  await addToInbox(targetKeep.owner, entry);
  await addHistory(targetKeep.owner, replayId, ts);
  await addHistory(replay.attacker, replayId, ts);

  if (replay.result.breached) {
    await recordBreach(targetKeep.id, SHIELD_AFTER_BREACHES);
  }

  return {
    replayId,
    loot,
    ratingDelta: elo.delta,
    attackerRating: elo.attackerRating,
    defenderRating: elo.defenderRating,
  };
}
