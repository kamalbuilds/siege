/**
 * SIEGE — cold-start seed (spec §8.1). 50 handcrafted keeps guarantee the
 * matchmaking pool is never empty and that a zero-population judge raids a
 * real, well-designed keep within the 15s budget (spec §1.1).
 */
import { redis } from "@devvit/web/server";
import type { Keep } from "../../shared/types";
import seedKeeps from "../seed/keeps.json";
import { keepExists, saveKeep, setRating, setUserKeepId } from "./redis";

const SEED_MARKER_KEY = "seed:ensured:v1";

export async function ensureSeed(): Promise<void> {
  const already = await redis.get(SEED_MARKER_KEY);
  if (already === "1") return;

  for (const raw of seedKeeps as Keep[]) {
    const exists = await keepExists(raw.id);
    if (!exists) {
      await saveKeep(raw, Date.now());
      await setUserKeepId(raw.owner, raw.id);
    }
    // idempotent regardless: bots are static, always safe to (re)assert their rating
    await setRating(raw.owner, raw.rating);
  }

  await redis.set(SEED_MARKER_KEY, "1");
}

export function seedKeepIds(): string[] {
  return (seedKeeps as Keep[]).map((k) => k.id);
}

export function seedOwners(): string[] {
  return (seedKeeps as Keep[]).map((k) => k.owner);
}
