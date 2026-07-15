/**
 * SIEGE — the trust boundary (spec §5.1 / §7). Server never trusts a
 * client's claimed raid outcome; every replay is re-checked here before
 * loot/ELO are computed. Ghost-siege replays are run through the exact same
 * gate (see tools/test-ghost.ts) since the BINDING RULING requires ghost
 * raids to be physically real, not just player raids.
 *
 * Body-id convention for `frames` (server-owned, since no shared contract
 * pins this down): bodyId 0 = projectile (always sampled, per spec §4.3),
 * bodyId 1 = gem, bodyId (2+i) = layout.pieces[i]. ghostSiege.ts assigns ids
 * this way; the client recorder (owned by another agent) must match it for
 * real-player replays to validate. See core/ghostSiege.ts SimBody ids.
 */
import { unpackFrames } from "../../shared/replayCodec";
import {
  LAUNCH_BAND,
  MAX_FRAMES,
  MAX_LAUNCH_SPEED,
  MAX_STEP_PX,
  PROJECTILES_PER_RAID,
  REPLAY_TICK_MS,
} from "../../shared/constants";
import type { KeepLayout, PackedFrames, Replay, ShotRecord } from "../../shared/types";

export type ValidationResult = { ok: true } | { ok: false; reason: string };

const ok = (): ValidationResult => ({ ok: true });
const fail = (reason: string): ValidationResult => ({ ok: false, reason });

/** direct-hit / blast contact radius used for the terminal-proximity gate */
export const PROXIMITY_RADIUS_PX = 45;

// ---------------------------------------------------------------------------
// Step 2: shot sanity (spec §5.1.2)
// ---------------------------------------------------------------------------

export function validateShots(shots: ShotRecord[]): ValidationResult {
  if (shots.length === 0 || shots.length > PROJECTILES_PER_RAID) return fail("SHOT_COUNT");
  let lastT = -Infinity;
  for (const s of shots) {
    if (s.t < lastT) return fail("SHOT_TIME_ORDER");
    lastT = s.t;
    if (s.ox < LAUNCH_BAND.x0 || s.ox > LAUNCH_BAND.x1 || s.oy < LAUNCH_BAND.y0 || s.oy > LAUNCH_BAND.y1) {
      return fail("SHOT_ORIGIN_OUT_OF_BAND");
    }
    const speed = Math.hypot(s.vx, s.vy);
    if (speed > MAX_LAUNCH_SPEED * 1.05) return fail("SHOT_VELOCITY_CEILING");
  }
  return ok();
}

// ---------------------------------------------------------------------------
// Step 3: trajectory continuity (spec §5.1.3)
// ---------------------------------------------------------------------------

export function validateTrajectory(packed: PackedFrames): ValidationResult {
  let frames;
  try {
    frames = unpackFrames(packed);
  } catch {
    return fail("FRAME_UNPACK_ERROR");
  }
  if (frames.length === 0) return fail("EMPTY_TRAJECTORY");
  if (frames.length > MAX_FRAMES) return fail("FRAME_COUNT_CEILING");

  let lastTick = -Infinity;
  const lastPos = new Map<number, { x: number; y: number; t: number }>();
  // Physical continuity bound is dt-AWARE: a body may legitimately travel
  // maxSpeed * elapsed between two samples. Awake-only sampling (spec §4.2)
  // means a body can go unsampled for several ticks, so an absolute per-sample
  // distance cap is wrong — it rejects fast-but-legal projectiles and multi-
  // tick gaps. The 1.5x factor over launch speed absorbs TNT-blast acceleration
  // (spec §3.2); MAX_STEP_PX is a small constant floor for 0.1px quantization
  // noise on near-stationary bodies.
  const maxSpeedPxPerMs = (MAX_LAUNCH_SPEED * 1.5) / (1000 / 60); // px/ms

  for (const f of frames) {
    const tick = Math.round(f.t / REPLAY_TICK_MS);
    if (tick <= lastTick) return fail("NON_MONOTONIC_TICK");
    lastTick = tick;
    for (const s of f.samples) {
      const prev = lastPos.get(s.bodyId);
      if (prev) {
        const dt = Math.max(f.t - prev.t, REPLAY_TICK_MS);
        const dist = Math.hypot(s.x - prev.x, s.y - prev.y);
        const maxDist = maxSpeedPxPerMs * dt + MAX_STEP_PX;
        if (dist > maxDist) return fail("TELEPORT_DETECTED");
      }
      lastPos.set(s.bodyId, { x: s.x, y: s.y, t: f.t });
    }
  }
  return ok();
}

// ---------------------------------------------------------------------------
// Step 4a: monotonic non-increasing gem HP (spec §5.1.4b)
// ---------------------------------------------------------------------------

export function validateGemHp(gemHp: number[]): ValidationResult {
  if (gemHp.length === 0) return fail("EMPTY_GEM_HP");
  for (let i = 1; i < gemHp.length; i++) {
    const prev = gemHp[i - 1]!;
    const cur = gemHp[i]!;
    if (cur > prev) return fail("GEM_HP_NON_MONOTONIC");
  }
  return ok();
}

// ---------------------------------------------------------------------------
// Step 4b: terminal-proximity gate for claimed breaches (spec §5.1.4a)
// ---------------------------------------------------------------------------

function targetPoints(layout: KeepLayout): { x: number; y: number }[] {
  const pts = [{ x: layout.gem.x, y: layout.gem.y }];
  for (const p of layout.pieces) {
    if (p.kind === "tnt") pts.push({ x: p.x, y: p.y });
  }
  return pts;
}

export function validateTerminalProximity(packed: PackedFrames, layout: KeepLayout): ValidationResult {
  let frames;
  try {
    frames = unpackFrames(packed);
  } catch {
    return fail("FRAME_UNPACK_ERROR");
  }
  const targets = targetPoints(layout);
  for (const f of frames) {
    for (const s of f.samples) {
      for (const t of targets) {
        if (Math.hypot(s.x - t.x, s.y - t.y) <= PROXIMITY_RADIUS_PX) return ok();
      }
    }
  }
  return fail("PROXIMITY_GATE_FAILED");
}

// ---------------------------------------------------------------------------
// Full gate — everything raid-result (and the ghost-siege self-test) runs
// ---------------------------------------------------------------------------

export function validateReplay(replay: Replay, targetLayout: KeepLayout): ValidationResult {
  const shotCheck = validateShots(replay.shots);
  if (!shotCheck.ok) return shotCheck;

  const trajCheck = validateTrajectory(replay.frames);
  if (!trajCheck.ok) return trajCheck;

  const hpCheck = validateGemHp(replay.gemHp);
  if (!hpCheck.ok) return hpCheck;

  if (replay.shots.length !== replay.result.shotsUsed) return fail("SHOTS_USED_MISMATCH");

  const lastHp = replay.gemHp[replay.gemHp.length - 1];
  if (lastHp === undefined) return fail("EMPTY_GEM_HP");
  if (replay.result.gemHpEnd !== lastHp) return fail("GEM_HP_END_MISMATCH");
  if (replay.result.breached !== lastHp <= 0) return fail("BREACH_FLAG_MISMATCH");

  if (replay.result.breached) {
    const proximityCheck = validateTerminalProximity(replay.frames, targetLayout);
    if (!proximityCheck.ok) return proximityCheck;
  }

  return ok();
}
