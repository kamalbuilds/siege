/**
 * SIEGE — ghost siege (spec §9.3 BINDING RULING). Pre-recorded clips are
 * forbidden: this runs a REAL headless matter-js simulation, server-side,
 * against the target player's ACTUAL current keep layout. The AI aimer
 * samples ~12 candidate launch vectors per shot, scores each full physics
 * run by resulting gem damage, keeps the best, and records the winning
 * run into the standard §4 replay format (packed via shared/replayCodec).
 *
 * Body-id convention (see core/validation.ts header): 0 = projectile
 * (always sampled), 1 = gem (never sampled in `frames` since it's static;
 * tracked instead via the parallel `gemHp` checkpoint array), 2+i =
 * layout.pieces[i].
 */
import Matter from "matter-js";
import type { Keep, KeepLayout, PieceKind, PlacedPiece, Replay, ShotRecord } from "../../shared/types";
import { packFrames, packedSize, type Frame, type FrameSample } from "../../shared/replayCodec";
import {
  FLIPPER_COOLDOWN_MS,
  FLIP_TORQUE,
  GEM_MAX_HP,
  LAUNCH_BAND,
  MAX_LAUNCH_SPEED,
  MAX_REPLAY_BYTES,
  PIECE_HP,
  PORTCULLIS_CYCLE_MS,
  PROJECTILES_PER_RAID,
  REPLAY_TICK_MS,
  TNT_FORCE,
  TNT_RADIUS,
  TNT_TRIGGER,
  WORLD_H,
  WORLD_W,
} from "../../shared/constants";
import { computeLoot } from "./economy";

// ---------------------------------------------------------------------------
// Tunables (implementation-owned; the spec gives effects, not exact matter-js
// numbers, so these are calibrated to land in the illustrative ranges of
// spec §3.4 — e.g. "direct stone hit ~ impulse 3-6 -> 4-9 dmg").
// ---------------------------------------------------------------------------

const FIXED_DT_MS = 1000 / 60; // headless fixed timestep, per BINDING RULING
const PER_SHOT_MAX_MS = 3500; // hard per-shot sim budget; keeps total under MAX_FRAMES
const SETTLE_EPS = 0.05; // matter speed units below which a body counts as "at rest"
const SETTLE_STEPS = 8; // consecutive settled steps before ending a shot early
const OUT_OF_BOUNDS_MARGIN = 80; // px beyond the play rect before we abandon a shot
const CANDIDATE_ANGLE_OFFSETS = [-0.28, -0.12, 0.05, 0.22];
const CANDIDATE_SPEED_FRACS = [0.75, 0.9, 1.0];

// MAX_LAUNCH_SPEED (shared/constants) and MAX_STEP_PX (the §5.1.3 anti-teleport
// ceiling) are both expressed in the replay's own "per-tick" units, i.e. per
// REPLAY_TICK_MS (20Hz), not per raw 60fps physics frame — 26 world units over
// a single 16.67ms Matter.Engine.update step would imply ~78px of motion per
// 50ms recorded sample, blowing past MAX_STEP_PX=40 for entirely legitimate
// full-power shots. We run Matter at its native 60fps fixed timestep (per the
// BINDING RULING) but scale the *initial launch velocity* down by this ratio
// so the resulting real motion lands at the intended per-recorded-tick scale;
// gravity/collisions then evolve naturally from there.
const MATTER_VELOCITY_SCALE = FIXED_DT_MS / REPLAY_TICK_MS;
// Post-collision effects (flipper kicks, TNT blasts, high-restitution bumpers)
// can spike a body's velocity for a step or two. Clamp every dynamic body's
// speed after each physics step so no legitimate in-sim event can push a
// per-recorded-tick displacement past MAX_STEP_PX (spec §5.1.3) — this is a
// simulation-stability choice, not a gameplay nerf; 1.4x max launch speed
// still reads as a satisfying "bat away" or "explosive launch".
const SAFE_MAX_MATTER_SPEED = MAX_LAUNCH_SPEED * MATTER_VELOCITY_SCALE * 1.4;
const IMPULSE_SCALE = 1.0; // matter approach-speed (post MATTER_VELOCITY_SCALE) -> spec's "impulse"
const CHIP_IMPULSE_THRESHOLD = 1.0; // min scaled impulse to chip a wall/bastion
const TNT_BLAST_PIECE_DAMAGE = 4; // flat hp knocked off a piece caught in a blast (factor-gated)
const TNT_CHAIN_FACTOR_GATE = 0.3;
const TNT_PIECE_FACTOR_GATE = 0.5;
const FLIPPER_KICK = 6; // scaled proportionally to MATTER_VELOCITY_SCALE, see spawnProjectile

const PROJECTILE_ID = 0;
const GEM_ID = 1;

type SimKind = PieceKind | "gem" | "projectile";

interface SimBody {
  id: number;
  kind: SimKind;
  body: Matter.Body;
  hp?: number;
  removed?: boolean;
  triggered?: boolean;
  cooldownUntil?: number;
  phaseOffset?: number;
  basePos?: { x: number; y: number };
}

interface SimState {
  engine: Matter.Engine;
  world: Matter.World;
  bodies: SimBody[]; // gem + all pieces (never includes the transient projectile)
  byMatterId: Map<number, SimBody>;
  gemHp: number;
  activeProjectile?: SimBody;
  lastRecordedTick: number;
  lastSample: Map<number, { x: number; y: number; angle: number }>;
  nowMs: number;
}

// ---------------------------------------------------------------------------
// World construction
// ---------------------------------------------------------------------------

function buildPieceBody(p: PlacedPiece): Matter.Body {
  switch (p.kind) {
    case "wall":
      return Matter.Bodies.rectangle(p.x, p.y, 60, 16, { isStatic: true, angle: p.angle });
    case "bastion":
      return Matter.Bodies.rectangle(p.x, p.y, 40, 40, { isStatic: true, angle: p.angle });
    case "pivot":
      return Matter.Bodies.rectangle(p.x, p.y, 70, 10, {
        isStatic: false,
        angle: p.angle,
        density: 0.01,
        frictionAir: 0.02,
      });
    case "flipper":
      return Matter.Bodies.rectangle(p.x, p.y, 64, 12, {
        isStatic: false,
        angle: p.angle,
        density: 0.012,
        frictionAir: 0.01,
      });
    case "tnt":
      return Matter.Bodies.rectangle(p.x, p.y, 26, 32, {
        isStatic: false,
        angle: p.angle,
        density: 0.02,
        restitution: 0.1,
        friction: 0.6,
      });
    case "decoy":
      return Matter.Bodies.polygon(p.x, p.y, 6, 18, { isStatic: true, angle: p.angle });
    case "bumper":
      return Matter.Bodies.circle(p.x, p.y, 20, { isStatic: true, restitution: 1.4, angle: p.angle });
    case "portcullis":
      return Matter.Bodies.rectangle(p.x, p.y, 56, 20, { isStatic: true, angle: p.angle });
  }
}

function buildWorld(layout: KeepLayout): SimState {
  const engine = Matter.Engine.create({ gravity: { x: 0, y: 1.1 } });
  engine.enableSleeping = false;
  const world = engine.world;

  // Arena scaffolding so unsupported dynamic pieces (e.g. a floating TNT keg)
  // settle instead of falling forever — not part of the recorded roster.
  const floor = Matter.Bodies.rectangle(WORLD_W / 2, WORLD_H + 30, WORLD_W + 200, 40, { isStatic: true });
  const left = Matter.Bodies.rectangle(-30, WORLD_H / 2, 40, WORLD_H + 400, { isStatic: true });
  const right = Matter.Bodies.rectangle(WORLD_W + 30, WORLD_H / 2, 40, WORLD_H + 400, { isStatic: true });
  Matter.Composite.add(world, [floor, left, right]);

  const bodies: SimBody[] = [];
  const byMatterId = new Map<number, SimBody>();

  layout.pieces.forEach((p, i) => {
    const body = buildPieceBody(p);
    const id = 2 + i;
    const simBody: SimBody = { id, kind: p.kind, body, basePos: { x: p.x, y: p.y } };
    if (p.kind === "wall") simBody.hp = PIECE_HP.wall ?? 3;
    if (p.kind === "bastion") simBody.hp = PIECE_HP.bastion ?? 6;
    if (p.kind === "portcullis") {
      simBody.phaseOffset = (layout.seed * 37 + i * 911) % PORTCULLIS_CYCLE_MS;
    }
    bodies.push(simBody);
    byMatterId.set(body.id, simBody);
    Matter.Composite.add(world, body);

    if (p.kind === "pivot" || p.kind === "flipper") {
      const pin = Matter.Constraint.create({
        pointA: { x: 0, y: 0 },
        bodyA: body,
        pointB: { x: p.x, y: p.y },
        length: 0,
        stiffness: 1,
      });
      Matter.Composite.add(world, pin);
    }
  });

  const gemBody = Matter.Bodies.polygon(layout.gem.x, layout.gem.y, 6, 22, { isStatic: true });
  const gemSim: SimBody = { id: GEM_ID, kind: "gem", body: gemBody };
  bodies.push(gemSim);
  byMatterId.set(gemBody.id, gemSim);
  Matter.Composite.add(world, gemBody);

  const sim: SimState = {
    engine,
    world,
    bodies,
    byMatterId,
    gemHp: GEM_MAX_HP,
    lastRecordedTick: -1,
    lastSample: new Map(),
    nowMs: 0,
  };

  Matter.Events.on(engine, "collisionStart", (event: Matter.IEventCollision<Matter.Engine>) => {
    handleCollision(event, sim);
  });

  return sim;
}

function spawnProjectile(sim: SimState, shot: ShotRecord): SimBody {
  const body = Matter.Bodies.circle(shot.ox, shot.oy, 10, {
    density: 0.02,
    restitution: 0.35,
    friction: 0.4,
  });
  Matter.Body.setVelocity(body, {
    x: shot.vx * MATTER_VELOCITY_SCALE,
    y: shot.vy * MATTER_VELOCITY_SCALE,
  });
  const proj: SimBody = { id: PROJECTILE_ID, kind: "projectile", body };
  sim.byMatterId.set(body.id, proj);
  sim.activeProjectile = proj;
  Matter.Composite.add(sim.world, body);
  return proj;
}

function removeProjectile(sim: SimState, proj: SimBody): void {
  Matter.Composite.remove(sim.world, proj.body);
  sim.byMatterId.delete(proj.body.id);
  sim.activeProjectile = undefined;
}

function removePiece(sim: SimState, piece: SimBody): void {
  if (piece.removed) return;
  piece.removed = true;
  Matter.Composite.remove(sim.world, piece.body);
  sim.byMatterId.delete(piece.body.id);
}

// ---------------------------------------------------------------------------
// Kinematics — portcullis oscillation, phase-seeded (spec §3.2 / §3.3)
// ---------------------------------------------------------------------------

function updateKinematics(sim: SimState, absoluteMs: number): void {
  for (const b of sim.bodies) {
    if (b.kind !== "portcullis" || b.removed || !b.basePos) continue;
    const phase = ((absoluteMs + (b.phaseOffset ?? 0)) % PORTCULLIS_CYCLE_MS + PORTCULLIS_CYCLE_MS) % PORTCULLIS_CYCLE_MS;
    const open = phase >= PORTCULLIS_CYCLE_MS / 2;
    const targetY = b.basePos.y + (open ? -46 : 0);
    Matter.Body.setPosition(b.body, { x: b.basePos.x, y: targetY });
  }
}

// ---------------------------------------------------------------------------
// Collision resolution (spec §3.2 piece effects, §3.4 gem damage)
// ---------------------------------------------------------------------------

function clampDamage(impulse: number): number {
  return Math.max(0, Math.min(10, Math.floor(impulse * 1.5)));
}

function approxImpulse(a: Matter.Body, b: Matter.Body, normal: Matter.Vector): number {
  const rvx = a.velocity.x - b.velocity.x;
  const rvy = a.velocity.y - b.velocity.y;
  const approach = Math.abs(rvx * normal.x + rvy * normal.y);
  return approach * IMPULSE_SCALE;
}

function flipperKick(sim: SimState, flipper: SimBody, proj: SimBody): void {
  const cooldownUntil = flipper.cooldownUntil ?? -Infinity;
  if (sim.nowMs < cooldownUntil) return;
  flipper.cooldownUntil = sim.nowMs + FLIPPER_COOLDOWN_MS;

  const dx = proj.body.position.x - flipper.body.position.x;
  const dy = proj.body.position.y - flipper.body.position.y;
  const d = Math.hypot(dx, dy) || 1;
  const nx = dx / d;
  const ny = dy / d;
  Matter.Body.setVelocity(proj.body, {
    x: proj.body.velocity.x + nx * FLIPPER_KICK * FLIP_TORQUE,
    y: proj.body.velocity.y + ny * FLIPPER_KICK * FLIP_TORQUE - 4,
  });
  const spinDir = dx >= 0 ? 1 : -1;
  Matter.Body.setAngularVelocity(flipper.body, spinDir * 6);
}

function detonate(sim: SimState, tnt: SimBody): void {
  if (tnt.triggered || tnt.removed) return;
  tnt.triggered = true;

  for (const other of sim.bodies) {
    if (other === tnt || other.removed) continue;
    const dx = other.body.position.x - tnt.body.position.x;
    const dy = other.body.position.y - tnt.body.position.y;
    const dist = Math.hypot(dx, dy);
    if (dist > TNT_RADIUS) continue;
    const factor = 1 - dist / TNT_RADIUS;

    if (!other.body.isStatic) {
      const nx = dist > 0 ? dx / dist : 0;
      const ny = dist > 0 ? dy / dist : -1;
      Matter.Body.applyForce(other.body, other.body.position, {
        x: nx * TNT_FORCE * factor * other.body.mass,
        y: ny * TNT_FORCE * factor * other.body.mass,
      });
    }

    if (other.kind === "gem") {
      const dmg = clampDamage(10 * factor);
      sim.gemHp = Math.max(0, sim.gemHp - dmg);
    } else if (other.kind === "tnt" && factor > TNT_CHAIN_FACTOR_GATE) {
      detonate(sim, other);
    } else if ((other.kind === "wall" || other.kind === "bastion") && factor > TNT_PIECE_FACTOR_GATE) {
      other.hp = (other.hp ?? 1) - TNT_BLAST_PIECE_DAMAGE;
      if (other.hp <= 0) removePiece(sim, other);
    }
  }
}

function handleProjectileContact(sim: SimState, proj: SimBody, other: SimBody, impulse: number): void {
  switch (other.kind) {
    case "gem": {
      sim.gemHp = Math.max(0, sim.gemHp - clampDamage(impulse));
      break;
    }
    case "wall":
    case "bastion": {
      if (impulse < CHIP_IMPULSE_THRESHOLD) break;
      other.hp = (other.hp ?? 1) - 1;
      if (other.hp <= 0) removePiece(sim, other);
      break;
    }
    case "flipper":
      flipperKick(sim, other, proj);
      break;
    case "tnt":
      if (impulse >= TNT_TRIGGER) detonate(sim, other);
      break;
    case "decoy": // breaking a decoy does nothing, per spec §3.2
    case "bumper": // restitution alone handles the deflection
    case "pivot": // free physical rotation only, no scripted effect
    case "portcullis":
    default:
      break;
  }
}

function handleCollision(event: Matter.IEventCollision<Matter.Engine>, sim: SimState): void {
  for (const pair of event.pairs) {
    const a = sim.byMatterId.get(pair.bodyA.id);
    const b = sim.byMatterId.get(pair.bodyB.id);
    if (!a || !b) continue;
    const proj = a.kind === "projectile" ? a : b.kind === "projectile" ? b : undefined;
    const other = a.kind === "projectile" ? b : b.kind === "projectile" ? a : undefined;
    if (!proj || !other) continue;
    const impulse = approxImpulse(proj.body, other.body, pair.collision.normal);
    handleProjectileContact(sim, proj, other, impulse);
  }
}

// ---------------------------------------------------------------------------
// Frame recording (spec §4.1/§4.2 — awake-only, quantized later by packFrames)
// ---------------------------------------------------------------------------

function recordFrameIfDue(sim: SimState, frames: Frame[], gemHpTrack: number[], absoluteMs: number): void {
  const tick = Math.floor(absoluteMs / REPLAY_TICK_MS);
  if (tick <= sim.lastRecordedTick) return;

  const samples: FrameSample[] = [];
  if (sim.activeProjectile) {
    samples.push({
      bodyId: PROJECTILE_ID,
      x: sim.activeProjectile.body.position.x,
      y: sim.activeProjectile.body.position.y,
      angle: sim.activeProjectile.body.angle,
    });
  }
  for (const b of sim.bodies) {
    if (b.body.isStatic || b.removed) continue;
    const cur = { x: b.body.position.x, y: b.body.position.y, angle: b.body.angle };
    const prev = sim.lastSample.get(b.id);
    if (!prev || Math.hypot(cur.x - prev.x, cur.y - prev.y) >= 0.1 || Math.abs(cur.angle - prev.angle) >= 0.01) {
      samples.push({ bodyId: b.id, ...cur });
      sim.lastSample.set(b.id, cur);
    }
  }

  if (samples.length === 0) return;
  frames.push({ t: tick * REPLAY_TICK_MS, samples });
  gemHpTrack.push(sim.gemHp);
  sim.lastRecordedTick = tick;
}

function clampSpeeds(sim: SimState, proj: SimBody): void {
  clampBodySpeed(proj.body);
  for (const b of sim.bodies) {
    if (!b.body.isStatic && !b.removed) clampBodySpeed(b.body);
  }
}

function clampBodySpeed(body: Matter.Body): void {
  if (body.speed <= SAFE_MAX_MATTER_SPEED || body.speed === 0) return;
  const scale = SAFE_MAX_MATTER_SPEED / body.speed;
  Matter.Body.setVelocity(body, { x: body.velocity.x * scale, y: body.velocity.y * scale });
}

// ---------------------------------------------------------------------------
// Per-shot stepping loop
// ---------------------------------------------------------------------------

function runUntilSettled(
  sim: SimState,
  proj: SimBody,
  cumulativeMsAtStart: number,
  frames: Frame[],
  gemHpTrack: number[]
): { endMs: number } {
  let localMs = 0;
  let settledSteps = 0;

  while (localMs < PER_SHOT_MAX_MS) {
    const absoluteMs = cumulativeMsAtStart + localMs;
    sim.nowMs = absoluteMs;
    updateKinematics(sim, absoluteMs);
    Matter.Engine.update(sim.engine, FIXED_DT_MS);
    localMs += FIXED_DT_MS;
    clampSpeeds(sim, proj);

    const pos = proj.body.position;
    if (
      pos.x < -OUT_OF_BOUNDS_MARGIN ||
      pos.x > WORLD_W + OUT_OF_BOUNDS_MARGIN ||
      pos.y > WORLD_H + OUT_OF_BOUNDS_MARGIN
    ) {
      break;
    }

    recordFrameIfDue(sim, frames, gemHpTrack, cumulativeMsAtStart + localMs);

    if (sim.gemHp <= 0) break;

    let maxSpeed = proj.body.speed;
    for (const b of sim.bodies) {
      if (!b.body.isStatic && !b.removed && b.body.speed > maxSpeed) maxSpeed = b.body.speed;
    }
    if (maxSpeed < SETTLE_EPS) {
      settledSteps++;
      if (settledSteps >= SETTLE_STEPS) break;
    } else {
      settledSteps = 0;
    }
  }

  return { endMs: cumulativeMsAtStart + localMs };
}

interface SequenceResult {
  frames: Frame[];
  gemHpTrack: number[];
  finalGemHp: number;
  breached: boolean;
  endedAtMs: number;
}

function simulateShotSequence(layout: KeepLayout, shots: ShotRecord[]): SequenceResult {
  const sim = buildWorld(layout);
  const frames: Frame[] = [];
  const gemHpTrack: number[] = [];
  let cumulativeMs = 0;
  let breached = false;

  for (const shot of shots) {
    if (breached) break;
    const proj = spawnProjectile(sim, shot);
    const { endMs } = runUntilSettled(sim, proj, cumulativeMs, frames, gemHpTrack);
    cumulativeMs = endMs;
    removeProjectile(sim, proj);
    if (sim.gemHp <= 0) breached = true;
  }

  return { frames, gemHpTrack, finalGemHp: sim.gemHp, breached, endedAtMs: cumulativeMs };
}

// ---------------------------------------------------------------------------
// AI aiming — ~12 candidate launch vectors per shot, best-of scored by
// resulting gem damage from a full sim run (spec §9.3 BINDING RULING)
// ---------------------------------------------------------------------------

function generateCandidateVelocities(
  originX: number,
  originY: number,
  gem: { x: number; y: number }
): { vx: number; vy: number }[] {
  const dx = gem.x - originX;
  const dy = gem.y - originY;
  const baseAngle = Math.atan2(dy, dx);
  const out: { vx: number; vy: number }[] = [];
  for (const angleOffset of CANDIDATE_ANGLE_OFFSETS) {
    for (const speedFrac of CANDIDATE_SPEED_FRACS) {
      const angle = baseAngle + angleOffset - 0.55; // upward arc bias, not a flat beeline
      const speed = MAX_LAUNCH_SPEED * speedFrac;
      out.push({ vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed });
    }
  }
  return out;
}

function downsample(frames: Frame[], gemHp: number[]): { frames: Frame[]; gemHp: number[] } {
  const outFrames: Frame[] = [];
  const outHp: number[] = [];
  for (let i = 0; i < frames.length; i += 2) {
    const f = frames[i];
    const hp = gemHp[i];
    if (f) outFrames.push(f);
    if (hp !== undefined) outHp.push(hp);
  }
  return { frames: outFrames, gemHp: outHp };
}

/**
 * Runs a full headless matter-js raid for one AI attacker against `keep`'s
 * ACTUAL current layout and returns a standard, validated §4 Replay. Pure
 * and deterministic given (keep, aiName): no wall-clock or RNG dependence.
 */
export function runGhostRaid(keep: Keep, aiName: string): Replay {
  const layout = keep.layout;
  const originX = (LAUNCH_BAND.x0 + LAUNCH_BAND.x1) / 2;
  const originY = LAUNCH_BAND.y1;

  let committed: ShotRecord[] = [];
  let best: SequenceResult | undefined;

  for (let shotIndex = 0; shotIndex < PROJECTILES_PER_RAID; shotIndex++) {
    const launchTime = best?.endedAtMs ?? 0;
    const candidateVelocities = generateCandidateVelocities(originX, originY, layout.gem);

    let bestScore = -Infinity;
    let bestRun: SequenceResult | undefined;
    let bestShot: ShotRecord | undefined;

    for (const v of candidateVelocities) {
      const candidate: ShotRecord = { t: launchTime, ox: originX, oy: originY, vx: v.vx, vy: v.vy };
      const run = simulateShotSequence(layout, [...committed, candidate]);
      const score = (run.breached ? 100000 : 0) + (GEM_MAX_HP - run.finalGemHp) * 10 - run.endedAtMs * 0.001;
      if (score > bestScore) {
        bestScore = score;
        bestRun = run;
        bestShot = candidate;
      }
    }

    if (!bestRun || !bestShot) break;
    committed = [...committed, bestShot];
    best = bestRun;
    if (bestRun.breached) break;
  }

  // Unreachable in practice (PROJECTILES_PER_RAID >= 1 and candidates are
  // always non-empty) but keeps this function total for the type checker.
  if (!best) {
    best = { frames: [], gemHpTrack: [GEM_MAX_HP], finalGemHp: GEM_MAX_HP, breached: false, endedAtMs: 0 };
    committed = [{ t: 0, ox: originX, oy: originY, vx: 0, vy: -MAX_LAUNCH_SPEED }];
  }

  let frames = best.frames;
  let gemHp = best.gemHpTrack;
  let packed = packFrames(frames);
  while (packedSize(packed) > MAX_REPLAY_BYTES && frames.length > 4) {
    ({ frames, gemHp } = downsample(frames, gemHp));
    packed = packFrames(frames);
  }
  if (gemHp.length === 0) gemHp = [best.finalGemHp];

  const shotsUsed = committed.length;
  const loot = computeLoot(best.breached, keep.rating, shotsUsed);

  return {
    v: 1,
    keepId: keep.id,
    attacker: aiName,
    attackerIsAi: true,
    seed: layout.seed,
    layout, // raid-time snapshot: the exact layout this AI raid simulated against
    shots: committed,
    frames: packed,
    gemHp,
    result: {
      breached: best.breached,
      gemHpEnd: best.finalGemHp,
      shotsUsed,
      loot,
      durationMs: best.endedAtMs,
    },
  };
}
