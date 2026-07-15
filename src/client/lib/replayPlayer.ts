/**
 * SIEGE — ReplayPlayer (spec §4.3): PURE interpolation playback, physics OFF.
 * Rebuilds the keep statically, unpacks the 20Hz sample columns, and lerps
 * position / slerps angle per body. Frame-rate independent → identical on every
 * device. Reused by ReplayScene and NightReportScene.
 */
import * as Phaser from "phaser";
import type { Replay } from "../../shared/types";
import { GEM_MAX_HP } from "../../shared/constants";
import { unpackFrames, type Frame } from "../../shared/replayCodec";
import { buildKeepSprites, type StaticKeep } from "./keep";
import { toScreen, PLAY, HUD_Y, VIEW } from "./geom";
import { HpBar, attackerBadge, label, COLORS } from "./ui";

type Pose = { t: number; x: number; y: number; angle: number };

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function poseAt(samples: Pose[], pt: number): Pose | null {
  if (samples.length === 0) return null;
  const first = samples[0]!;
  if (pt <= first.t) return first;
  const last = samples[samples.length - 1]!;
  if (pt >= last.t) return last;
  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!;
    const s1 = samples[i + 1]!;
    if (pt >= s0.t && pt <= s1.t) {
      const span = s1.t - s0.t || 1;
      const f = (pt - s0.t) / span;
      return { t: pt, x: s0.x + (s1.x - s0.x) * f, y: s0.y + (s1.y - s0.y) * f, angle: lerpAngle(s0.angle, s1.angle, f) };
    }
  }
  return last;
}

export class ReplayPlayer {
  private readonly frames: Frame[];
  private readonly timelines = new Map<number, Pose[]>();
  private readonly staticKeep: StaticKeep;
  private readonly projSprites = new Map<number, Phaser.GameObjects.Image>();
  private readonly hpTimes: number[] = [];
  private readonly hpVals: number[];
  private readonly hpBar: HpBar;
  private readonly badge: Phaser.GameObjects.Container;
  private readonly pips: Phaser.GameObjects.Image[] = [];
  private readonly created: Phaser.GameObjects.GameObject[] = [];

  private pt = 0;
  private readonly duration: number;
  private done = false;
  private gemShattered = false;

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly replay: Replay
  ) {
    this.frames = unpackFrames(replay.frames);
    for (const f of this.frames) {
      this.hpTimes.push(f.t);
      for (const s of f.samples) {
        let tl = this.timelines.get(s.bodyId);
        if (!tl) {
          tl = [];
          this.timelines.set(s.bodyId, tl);
        }
        tl.push({ t: f.t, x: s.x, y: s.y, angle: s.angle });
      }
    }
    this.hpVals = replay.gemHp.slice();
    const lastT = this.frames.length > 0 ? this.frames[this.frames.length - 1]!.t : 0;
    this.duration = lastT + 500; // tail before verdict

    // Render against the raid-time layout SNAPSHOT carried by the replay, never
    // the keep's current layout — a patched keep would show false trajectories.
    this.staticKeep = buildKeepSprites(scene, replay.layout);

    this.hpBar = new HpBar(scene, VIEW.W / 2 + 40, HUD_Y + 20);
    this.hpBar.update(GEM_MAX_HP, GEM_MAX_HP);
    this.badge = attackerBadge(scene, PLAY.x + 22, HUD_Y + 24, replay.attacker, replay.attackerIsAi);
    this.badge.setDepth(20);
    for (let i = 0; i < replay.shots.length; i++) {
      this.pips.push(scene.add.image(VIEW.W - 90 + i * 24, HUD_Y + 22, "tex-stone").setScale(1.1).setAlpha(0.25));
    }
  }

  /** advance playback; returns true once finished (fires only once) */
  update(dtMs: number): boolean {
    if (this.done) return true;
    this.pt += dtMs;

    // pieces + portcullis (bodyId 1..N)
    for (const [id, sprite] of this.staticKeep.byId) {
      const tl = this.timelines.get(id);
      if (!tl) continue;
      const p = poseAt(tl, this.pt);
      if (!p) continue;
      const s = toScreen(p.x, p.y);
      sprite.setPosition(s.x, s.y);
      sprite.setRotation(p.angle);
    }
    // projectiles (bodyId >= 500), created lazily
    for (const [id, tl] of this.timelines) {
      if (id < 500) continue;
      const p = poseAt(tl, this.pt);
      if (!p) continue;
      let spr = this.projSprites.get(id);
      if (!spr) {
        spr = this.scene.add.image(0, 0, "tex-stone").setDepth(14);
        this.projSprites.set(id, spr);
      }
      const s = toScreen(p.x, p.y);
      spr.setPosition(s.x, s.y);
      spr.setRotation(p.angle);
    }
    // shot pips light up as their shot time passes
    this.replay.shots.forEach((sh, i) => {
      const pip = this.pips[i];
      if (pip && this.pt >= sh.t) pip.setAlpha(1);
    });

    const hp = this.hpAt(this.pt);
    this.hpBar.update(hp, GEM_MAX_HP);
    if (hp <= 0.5 && !this.gemShattered) this.shatter();

    if (this.pt >= this.duration) {
      this.done = true;
      return true;
    }
    return false;
  }

  private hpAt(pt: number): number {
    const n = Math.min(this.hpTimes.length, this.hpVals.length);
    if (n === 0) return GEM_MAX_HP;
    if (pt <= this.hpTimes[0]!) return this.hpVals[0]!;
    if (pt >= this.hpTimes[n - 1]!) return this.hpVals[n - 1]!;
    for (let i = 0; i < n - 1; i++) {
      const t0 = this.hpTimes[i]!;
      const t1 = this.hpTimes[i + 1]!;
      if (pt >= t0 && pt <= t1) {
        const f = (pt - t0) / (t1 - t0 || 1);
        return this.hpVals[i]! + (this.hpVals[i + 1]! - this.hpVals[i]!) * f;
      }
    }
    return this.hpVals[n - 1]!;
  }

  private shatter(): void {
    this.gemShattered = true;
    this.staticKeep.gemSprite.setVisible(false);
    this.staticKeep.gemGlow.setVisible(false);
    this.scene.cameras.main.shake(220, 0.012);
    const p = this.staticKeep.gemSprite;
    const burst = this.scene.add.particles(p.x, p.y, "tex-spark", {
      speed: { min: 60, max: 200 },
      lifespan: 600,
      quantity: 20,
      scale: { start: 1.2, end: 0 },
      emitting: false,
    });
    burst.explode(20);
  }

  get breached(): boolean {
    return this.replay.result.breached;
  }

  /** quick verdict text used by callers after completion */
  verdictLabel(scene: Phaser.Scene, y: number): Phaser.GameObjects.Text {
    return label(
      scene,
      VIEW.W / 2,
      y,
      this.replay.result.breached ? "BREACHED" : "HELD",
      22,
      this.replay.result.breached ? COLORS.tntRed : COLORS.parchment
    ).setDepth(41);
  }

  destroy(): void {
    this.staticKeep.gemSprite.destroy();
    this.staticKeep.gemGlow.destroy();
    for (const p of this.staticKeep.pieces) p.sprite.destroy();
    for (const s of this.projSprites.values()) s.destroy();
    this.hpBar.destroy();
    this.badge.destroy();
    for (const pip of this.pips) pip.destroy();
    for (const o of this.created) o.destroy();
  }
}
