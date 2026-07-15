/**
 * SIEGE — ghost-siege self-test (mandatory verification for the BINDING
 * RULING implementation). Loads 3 seed keeps, runs runGhostRaid on each,
 * and asserts:
 *   1. the packed replay round-trips through unpackFrames without error
 *   2. packedSize(replay.frames) <= MAX_REPLAY_BYTES (24KB)
 *   3. the replay passes the exact §5.1 server validation gate
 *
 * Run: ./node_modules/.bin/tsx tools/test-ghost.ts
 */
import seedKeeps from "../src/server/seed/keeps.json";
import type { Keep } from "../src/shared/types";
import { unpackFrames, packedSize } from "../src/shared/replayCodec";
import { MAX_REPLAY_BYTES } from "../src/shared/constants";
import { runGhostRaid } from "../src/server/core/ghostSiege";
import { validateReplay } from "../src/server/core/validation";

const keeps = seedKeeps as Keep[];
const sample = [keeps[0]!, keeps[Math.floor(keeps.length / 2)]!, keeps[keeps.length - 1]!];

let failures = 0;

for (const keep of sample) {
  console.log(`\n=== ${keep.id} (owner=${keep.owner}, rating=${keep.rating}, pieces=${keep.layout.pieces.length}) ===`);

  const start = performance.now();
  const replay = runGhostRaid(keep, "keepmaster_ghost_test");
  const elapsedMs = performance.now() - start;

  console.log(`  sim time: ${elapsedMs.toFixed(1)}ms`);
  console.log(`  result: breached=${replay.result.breached} gemHpEnd=${replay.result.gemHpEnd} shotsUsed=${replay.result.shotsUsed} loot=${replay.result.loot} durationMs=${replay.result.durationMs}`);

  // 1. round-trip through unpackFrames
  let roundTripOk = false;
  try {
    const frames = unpackFrames(replay.frames);
    roundTripOk = Array.isArray(frames);
    console.log(`  unpackFrames: OK (${frames.length} frame ticks, ${frames.reduce((n, f) => n + f.samples.length, 0)} samples)`);
  } catch (err) {
    console.error(`  unpackFrames: FAILED — ${(err as Error).message}`);
  }
  if (!roundTripOk) failures++;

  // 2. size budget
  const size = packedSize(replay.frames);
  const sizeOk = size <= MAX_REPLAY_BYTES;
  console.log(`  packedSize: ${size} bytes (limit ${MAX_REPLAY_BYTES}) — ${sizeOk ? "OK" : "FAILED"}`);
  if (!sizeOk) failures++;

  // 3. gemHp alignment with frames (both are per-recorded-tick, must match length)
  const gemHpAligned = replay.gemHp.length === unpackFramesLengthSafe(replay);
  console.log(`  gemHp length: ${replay.gemHp.length} (frames: ${unpackFramesLengthSafe(replay)}) — ${gemHpAligned ? "OK" : "FAILED"}`);
  if (!gemHpAligned) failures++;

  // 4. full §5.1 validation gate
  const validation = validateReplay(replay, keep.layout);
  console.log(`  validateReplay: ${validation.ok ? "PASS" : `FAIL (${validation.reason})`}`);
  if (!validation.ok) failures++;
}

console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);

function unpackFramesLengthSafe(replay: { frames: Parameters<typeof unpackFrames>[0] }): number {
  try {
    return unpackFrames(replay.frames).length;
  } catch {
    return -1;
  }
}
