/**
 * SIEGE — raid recorder (spec §4.1/§4.2). Records shot inputs + 20Hz samples
 * of AWAKE bodies with delta encoding, plus a monotonic gem-HP checkpoint
 * stream. packFrames/quantization live in the shared codec.
 */
import type { ShotRecord, PackedFrames } from "../../shared/types";
import { packFrames, type Frame, type FrameSample } from "../../shared/replayCodec";
import { REPLAY_TICK_MS, MAX_FRAMES } from "../../shared/constants";

export type BodySnapshot = {
  bodyId: number;
  x: number;
  y: number;
  angle: number;
  awake: boolean;
};

export type RecordedRaid = {
  shots: ShotRecord[];
  frames: PackedFrames;
  gemHp: number[];
  durationMs: number;
};

export class Recorder {
  private startT = 0;
  private lastTick = -1;
  private lastEndT = 0;
  private readonly frames: Frame[] = [];
  private readonly gemHpStream: number[] = [];
  private readonly shots: ShotRecord[] = [];
  /** last emitted quantized pose per bodyId, for delta encoding */
  private readonly lastPose = new Map<number, { qx: number; qy: number; qa: number }>();

  start(nowMs: number): void {
    this.startT = nowMs;
  }

  recordShot(nowMs: number, ox: number, oy: number, vx: number, vy: number): void {
    this.shots.push({ t: Math.max(0, Math.round(nowMs - this.startT)), ox, oy, vx, vy });
  }

  /** call once per render frame; emits at most one packed frame per 50ms tick */
  sample(nowMs: number, bodies: BodySnapshot[], gemHp: number): void {
    const t = nowMs - this.startT;
    if (t < 0) return;
    this.lastEndT = t;
    const tick = Math.round(t / REPLAY_TICK_MS);
    if (tick <= this.lastTick) return;
    if (this.frames.length >= MAX_FRAMES) return;
    this.lastTick = tick;

    const samples: FrameSample[] = [];
    for (const b of bodies) {
      if (!b.awake) continue;
      const qx = Math.round(b.x * 10);
      const qy = Math.round(b.y * 10);
      const qa = Math.round(b.angle * 100);
      const prev = this.lastPose.get(b.bodyId);
      if (prev && Math.abs(qx - prev.qx) < 1 && Math.abs(qy - prev.qy) < 1 && Math.abs(qa - prev.qa) < 1) {
        continue; // unchanged since last emitted frame → delta-skip
      }
      this.lastPose.set(b.bodyId, { qx, qy, qa });
      samples.push({ bodyId: b.bodyId, x: b.x, y: b.y, angle: b.angle });
    }
    // Only advance the stream on ticks that carry motion, keeping frames[] and
    // gemHp[] index-aligned for the HP bar during interpolation playback.
    if (samples.length > 0) {
      this.frames.push({ t: tick * REPLAY_TICK_MS, samples });
      this.gemHpStream.push(gemHp);
    }
  }

  finish(): RecordedRaid {
    return {
      shots: this.shots,
      frames: packFrames(this.frames),
      gemHp: this.gemHpStream.slice(),
      durationMs: Math.round(this.lastEndT),
    };
  }
}
