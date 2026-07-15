/**
 * RaidScene (spec §2.2/§3): authoritative Matter sim on the attacker's device.
 * One-thumb slingshot, 8-piece behaviours, 3 projectiles, gem-break detection,
 * and 20Hz replay recording. On finish it POSTs the packed replay + claimed
 * result to /api/raid-result (server recomputes loot/rating).
 *
 * Coordinate note: bodies live in SCREEN space, but every recorded shot origin
 * and body sample is converted to KEEP-LOCAL (toLocal) so it matches the frozen
 * LAUNCH_BAND / layout coords the server validates against (spec §5.1). The
 * slingshot therefore sits at the bottom-left of the felt (inside LAUNCH_BAND),
 * reconciling spec §3.1's one-thumb prose with the frozen constants.
 */
import * as Phaser from "phaser";
import type { Keep, Replay, RaidResultSummary } from "../../shared/types";
import {
  GEM_MAX_HP,
  PROJECTILES_PER_RAID,
  POWER_K,
  MAX_LAUNCH_SPEED,
  MAX_STRETCH,
  FLIPPER_COOLDOWN_MS,
  TNT_TRIGGER,
  TNT_RADIUS,
  TNT_FORCE,
  LAUNCH_BAND,
} from "../../shared/constants";
import { PROJECTILE_RADIUS } from "../lib/pieces";
import { buildKeepBodies, updatePortcullis, syncKeepSprites, type BuiltKeep, type PieceEntity } from "../lib/keep";
import { Recorder, type BodySnapshot } from "../lib/recorder";
import { toScreen, toLocal, PLAY, VIEW, HUD_Y } from "../lib/geom";
import { paintBackground, title, label, button, HpBar, attackerBadge, COLORS, css, FONT_DISPLAY } from "../lib/ui";
import { store } from "../lib/store";
import { api } from "../lib/net";

const IMPULSE_SCALE = 0.38; // relSpeed → spec "impulse" (§3.4)
const WALL_CHIP_SPEED = 6; // relSpeed above which a wall/bastion takes a chip
const TNT_BLAST = 10; // blast "impulse" at epicentre (→ dmg 10 one-shot)
const BASTION_TNT_DMG = 3; // one keg can't fell a bastion (HP6); a chain can
const GRAVITY_STEP = 1.1; // matches game gravity for the aim preview

type Projectile = { bodyId: number; body: MatterJS.BodyType; sprite: Phaser.GameObjects.Image };

export type RaidData = { keep: Keep; firstSession?: boolean; isRevenge?: boolean };

export class Raid extends Phaser.Scene {
  private keep!: Keep;
  private firstSession = false;
  private built!: BuiltKeep;
  private recorder = new Recorder();

  private gemHp = GEM_MAX_HP;
  private shotsUsed = 0;
  private ended = false;
  private armed = false;
  private canAim = false;
  private aiming = false;
  private recordingActive = false;
  private createTime = 0;

  private projectiles: Projectile[] = [];
  private pendingExplosions: PieceEntity[] = [];

  private loadedStone!: Phaser.GameObjects.Image;
  private aimG!: Phaser.GameObjects.Graphics;
  private hpBar!: HpBar;
  private readonly pips: Phaser.GameObjects.Image[] = [];
  private noteText: Phaser.GameObjects.Text | undefined;
  private hintText: Phaser.GameObjects.Text | undefined;
  private tutorialHint: Phaser.GameObjects.Text | undefined;
  private firstGemHitCelebrated = false;

  private readonly anchor = toScreen((LAUNCH_BAND.x0 + LAUNCH_BAND.x1) / 2, LAUNCH_BAND.y1 - 20);

  constructor() {
    super("Raid");
  }

  init(data: RaidData): void {
    this.keep = data.keep;
    this.firstSession = data.firstSession ?? false;
    // reset per-entry state (scenes are reused)
    this.gemHp = GEM_MAX_HP;
    this.shotsUsed = 0;
    this.ended = false;
    this.armed = false;
    this.canAim = false;
    this.aiming = false;
    this.recordingActive = false;
    this.projectiles = [];
    this.pendingExplosions = [];
    this.recorder = new Recorder();
    this.pips.length = 0;
    this.tutorialHint = undefined;
    this.firstGemHitCelebrated = false;
  }

  create(): void {
    this.createTime = this.time.now;
    paintBackground(this);
    title(this, "RAID");

    this.built = buildKeepBodies(this, this.keep.layout);
    this.matter.world.setBounds(PLAY.x, PLAY.y, PLAY.w, PLAY.h);

    // HUD
    const badge = attackerBadge(this, PLAY.x + 22, HUD_Y + 24, this.keep.owner, this.keep.isAi);
    badge.setDepth(20);
    this.hpBar = new HpBar(this, VIEW.W / 2 + 40, HUD_Y + 20);
    this.hpBar.update(this.gemHp, GEM_MAX_HP);
    for (let i = 0; i < PROJECTILES_PER_RAID; i++) {
      const pip = this.add.image(VIEW.W - 90 + i * 24, HUD_Y + 22, "tex-stone").setScale(1.1);
      this.pips.push(pip);
    }

    this.aimG = this.add.graphics().setDepth(15);
    this.loadedStone = this.add.image(this.anchor.x, this.anchor.y, "tex-stone").setDepth(16).setVisible(false);

    this.noteText = label(this, VIEW.W / 2, VIEW.H - 40, "Reserving raid...", 15, COLORS.parchment).setDepth(30);

    this.matter.world.on(Phaser.Physics.Matter.Events.COLLISION_START, this.onCollision, this);
    this.input.on("pointerdown", this.onPointerDown, this);
    this.input.on("pointermove", this.onPointerMove, this);
    this.input.on("pointerup", this.onPointerUp, this);

    this.reserveThenArm();
  }

  private async reserveThenArm(): Promise<void> {
    try {
      const r = await api.raidStart(this.keep.id);
      store.raidToken = r.raidToken;
      store.profile.shotsLeft = r.shotsLeft;
    } catch (err) {
      console.error("[Raid] raid-start failed:", err);
      this.noteText?.setText("No raids left today.");
      this.time.delayedCall(900, () => this.scene.start("Home"));
      return;
    }
    this.armed = true;
    this.noteText?.destroy();
    this.noteText = undefined;
    this.loadStone();
  }

  private loadStone(): void {
    if (this.ended || this.shotsUsed >= PROJECTILES_PER_RAID) return;
    this.canAim = true;
    this.loadedStone.setPosition(this.anchor.x, this.anchor.y).setVisible(true).setScale(1);
    if (this.shotsUsed === 0 && !this.hintText) {
      this.hintText = label(this, this.anchor.x + 30, this.anchor.y + 40, "drag back & release", 13, COLORS.flagGold).setDepth(
        30
      );
    }
    if (this.firstSession && this.shotsUsed === 0 && !this.tutorialHint) {
      this.showFirstSessionTutorial();
    }
  }

  /** Big floating aim cue for the first-session raid; fades after the first shot. */
  private showFirstSessionTutorial(): void {
    this.tutorialHint = this.add
      .text(VIEW.W / 2, PLAY.y + PLAY.h * 0.38, "DRAG TO AIM · RELEASE TO FIRE", {
        fontFamily: FONT_DISPLAY,
        fontSize: "22px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
        align: "center",
        stroke: css(COLORS.ink),
        strokeThickness: 4,
      })
      .setOrigin(0.5)
      .setDepth(35)
      .setAlpha(0)
      .setScale(0.85);
    this.tweens.add({
      targets: this.tutorialHint,
      alpha: 1,
      scale: 1,
      duration: 420,
      ease: "Back.out",
    });
    this.tweens.add({
      targets: this.tutorialHint,
      y: this.tutorialHint.y - 8,
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private fadeTutorialHint(): void {
    if (!this.tutorialHint) return;
    const hint = this.tutorialHint;
    this.tutorialHint = undefined;
    this.tweens.killTweensOf(hint);
    this.tweens.add({
      targets: hint,
      alpha: 0,
      scale: 1.08,
      duration: 280,
      onComplete: () => hint.destroy(),
    });
  }

  /** Confetti/spark burst + scale-pop banner after first gem hit (first session). */
  private celebrateFirstGemHit(): void {
    if (!this.firstSession || this.firstGemHitCelebrated) return;
    this.firstGemHitCelebrated = true;
    this.spawnConfettiBurst(VIEW.W / 2, VIEW.H * 0.4);
    this.showPopBanner("KEEP BREACHED!", COLORS.gemGlow);
  }

  private spawnConfettiBurst(x: number, y: number): void {
    const spark = this.add.particles(x, y, "tex-spark", {
      speed: { min: 80, max: 220 },
      lifespan: 700,
      quantity: 28,
      scale: { start: 1.4, end: 0 },
      tint: [COLORS.flagGold, COLORS.gemGlow, COLORS.gemAmethyst, COLORS.parchment],
      emitting: false,
    });
    spark.setDepth(45);
    spark.explode(28);
    this.time.delayedCall(900, () => spark.destroy());

    const confetti = this.add.particles(x, y, "tex-particle", {
      speed: { min: 50, max: 180 },
      angle: { min: 200, max: 340 },
      gravityY: 280,
      lifespan: 900,
      quantity: 20,
      scale: { start: 1.2, end: 0.2 },
      tint: [COLORS.flagGold, COLORS.tntRed, COLORS.gemAmethyst, COLORS.parchment],
      emitting: false,
    });
    confetti.setDepth(45);
    confetti.explode(20);
    this.time.delayedCall(1100, () => confetti.destroy());
  }

  private showPopBanner(text: string, color: number): void {
    const banner = this.add
      .text(VIEW.W / 2, VIEW.H * 0.28, text, {
        fontFamily: FONT_DISPLAY,
        fontSize: "36px",
        color: css(color),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 5,
      })
      .setOrigin(0.5)
      .setDepth(46)
      .setScale(0.4)
      .setAlpha(0);
    this.tweens.add({
      targets: banner,
      scale: 1.12,
      alpha: 1,
      duration: 320,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({
          targets: banner,
          scale: 1,
          duration: 120,
          yoyo: true,
          hold: 700,
          onComplete: () => {
            this.tweens.add({
              targets: banner,
              alpha: 0,
              y: banner.y - 24,
              duration: 350,
              onComplete: () => banner.destroy(),
            });
          },
        });
      },
    });
  }

  // ---------- slingshot input ----------

  private onPointerDown(pointer: Phaser.Input.Pointer): void {
    if (!this.armed || !this.canAim || this.ended) return;
    this.aiming = true;
    this.onPointerMove(pointer);
  }

  private onPointerMove(pointer: Phaser.Input.Pointer): void {
    if (!this.aiming) return;
    let dx = pointer.x - this.anchor.x;
    let dy = pointer.y - this.anchor.y;
    const len = Math.hypot(dx, dy);
    if (len > MAX_STRETCH) {
      dx = (dx / len) * MAX_STRETCH;
      dy = (dy / len) * MAX_STRETCH;
    }
    const sx = this.anchor.x + dx;
    const sy = this.anchor.y + dy;
    this.loadedStone.setPosition(sx, sy);
    this.drawAim(sx, sy);
  }

  private onPointerUp(): void {
    if (!this.aiming) return;
    this.aiming = false;
    const sx = this.loadedStone.x;
    const sy = this.loadedStone.y;
    const stretch = Math.hypot(sx - this.anchor.x, sy - this.anchor.y);
    this.aimG.clear();
    if (stretch < 12) {
      this.loadedStone.setPosition(this.anchor.x, this.anchor.y);
      return; // too small; treat as cancel
    }
    this.launch(sx, sy);
  }

  private launchVelocity(sx: number, sy: number): { x: number; y: number } {
    let vx = (this.anchor.x - sx) * POWER_K;
    let vy = (this.anchor.y - sy) * POWER_K;
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_LAUNCH_SPEED) {
      vx = (vx / speed) * MAX_LAUNCH_SPEED;
      vy = (vy / speed) * MAX_LAUNCH_SPEED;
    }
    return { x: vx, y: vy };
  }

  private drawAim(sx: number, sy: number): void {
    const v = this.launchVelocity(sx, sy);
    const g = this.aimG;
    g.clear();
    // elastic strands
    g.lineStyle(3, COLORS.woodFrameLo, 1);
    g.lineBetween(this.anchor.x - 12, this.anchor.y - 8, sx, sy);
    g.lineBetween(this.anchor.x + 12, this.anchor.y - 8, sx, sy);
    // predictive dotted arc (spec §3.1): 6 points, bright pulse on first shot
    const bright = this.shotsUsed === 0;
    const pulse = bright ? 0.6 + 0.4 * Math.sin(this.time.now / 120) : 0.5;
    let px = this.anchor.x;
    let py = this.anchor.y;
    let vx = v.x;
    let vy = v.y;
    for (let k = 0; k < 6; k++) {
      for (let s = 0; s < 5; s++) {
        px += vx;
        py += vy;
        vy += GRAVITY_STEP;
      }
      g.fillStyle(bright ? COLORS.gemGlow : COLORS.parchment, pulse * (1 - k * 0.12));
      g.fillCircle(px, py, bright ? 4 : 3);
    }
  }

  private launch(sx: number, sy: number): void {
    const v = this.launchVelocity(sx, sy);
    const bodyId = 500 + this.shotsUsed;
    const body = this.matter.add.circle(this.anchor.x, this.anchor.y, PROJECTILE_RADIUS, {
      label: "stone",
      density: 0.02,
      restitution: 0.35,
      friction: 0.4,
    });
    this.matter.body.setVelocity(body, v);
    const sprite = this.add.image(this.anchor.x, this.anchor.y, "tex-stone").setDepth(14);
    this.projectiles.push({ bodyId, body, sprite });

    if (!this.recordingActive) {
      this.recordingActive = true;
      this.recorder.start(this.time.now);
    }
    const o = toLocal(this.anchor.x, this.anchor.y);
    const ox = Phaser.Math.Clamp(o.x, LAUNCH_BAND.x0, LAUNCH_BAND.x1);
    const oy = Phaser.Math.Clamp(o.y, LAUNCH_BAND.y0, LAUNCH_BAND.y1);
    this.recorder.recordShot(this.time.now, ox, oy, v.x, v.y);

    this.shotsUsed += 1;
    const usedPip = this.pips[this.shotsUsed - 1];
    if (usedPip) usedPip.setAlpha(0.25);
    this.canAim = false;
    this.loadedStone.setVisible(false);
    this.hintText?.destroy();
    this.hintText = undefined;
    this.fadeTutorialHint();

    // squash-and-stretch launch juice
    this.tweens.add({ targets: sprite, scaleX: 1.4, scaleY: 0.7, duration: 80, yoyo: true });
  }

  // ---------- collisions & piece behaviour ----------

  private onCollision(event: Phaser.Physics.Matter.Events.CollisionStartEvent): void {
    if (this.ended) return;
    for (const pair of event.pairs) {
      this.resolvePair(pair.bodyA, pair.bodyB);
    }
  }

  private resolvePair(a: MatterJS.BodyType, b: MatterJS.BodyType): void {
    const relSpeed = Math.hypot(a.velocity.x - b.velocity.x, a.velocity.y - b.velocity.y);
    this.hitEntity(a, b, relSpeed);
    this.hitEntity(b, a, relSpeed);
  }

  /** `target` is the struck body; `other` the striker. */
  private hitEntity(target: MatterJS.BodyType, other: MatterJS.BodyType, relSpeed: number): void {
    if (target.label === "gem") {
      const impulse = relSpeed * IMPULSE_SCALE;
      this.damageGem(impulse);
      return;
    }
    const ent = this.built.byMatterId.get(target.id);
    if (!ent) return;
    switch (ent.kind) {
      case "wall":
      case "bastion": {
        if (relSpeed > WALL_CHIP_SPEED) this.chipPiece(ent, 1);
        break;
      }
      case "flipper": {
        if (other.label === "stone" && this.time.now >= ent.cooldownUntil) {
          ent.cooldownUntil = this.time.now + FLIPPER_COOLDOWN_MS;
          this.matter.body.setAngularVelocity(ent.body, -0.36); // FLIP_TORQUE swing (spec §3.2)
          this.cameras.main.shake(90, 0.004);
        }
        break;
      }
      case "tnt": {
        const impulse = relSpeed * IMPULSE_SCALE;
        if (impulse > TNT_TRIGGER && !ent.exploded && !this.pendingExplosions.includes(ent)) {
          this.pendingExplosions.push(ent);
        }
        break;
      }
      default:
        break; // pivot/bumper/decoy/portcullis: pure physics or no-op
    }
  }

  private chipPiece(ent: PieceEntity, amount: number): void {
    ent.hp -= amount;
    if (ent.hp <= 0) {
      this.destroyPiece(ent);
      return;
    }
    // cosmetic crack overlay at 2/1 (spec §3.2)
    ent.sprite.setTint(ent.hp <= 1 ? 0xd98a6a : 0xffd9c2);
    if (!ent.crackG) ent.crackG = this.add.graphics().setDepth(13);
    const g = ent.crackG;
    g.clear();
    g.lineStyle(1.5, COLORS.ink, 0.8);
    const p = ent.body.position;
    g.lineBetween(p.x - 6, p.y - 4, p.x + 4, p.y + 5);
    if (ent.hp <= 1) g.lineBetween(p.x + 2, p.y - 5, p.x - 3, p.y + 4);
  }

  private destroyPiece(ent: PieceEntity): void {
    this.emitDebris(ent.body.position.x, ent.body.position.y, COLORS.stoneGrey);
    ent.crackG?.destroy();
    ent.sprite.destroy();
    this.built.byMatterId.delete(ent.body.id);
    this.matter.world.remove(ent.body);
    this.built.pieces = this.built.pieces.filter((e) => e !== ent);
  }

  private processExplosions(): void {
    while (this.pendingExplosions.length > 0) {
      const keg = this.pendingExplosions.shift();
      if (!keg || keg.exploded) continue;
      this.explode(keg);
    }
  }

  private explode(keg: PieceEntity): void {
    keg.exploded = true;
    const ex = keg.body.position.x;
    const ey = keg.body.position.y;

    // gem in radius?
    const gp = this.built.gemBody.position;
    const gd = Math.hypot(gp.x - ex, gp.y - ey);
    if (gd < TNT_RADIUS) this.damageGem(TNT_BLAST * (1 - gd / TNT_RADIUS));

    for (const e of [...this.built.pieces]) {
      if (e === keg) continue;
      const d = Math.hypot(e.body.position.x - ex, e.body.position.y - ey);
      if (d >= TNT_RADIUS) continue;
      const falloff = 1 - d / TNT_RADIUS;
      if (e.kind === "tnt" && !e.exploded && !this.pendingExplosions.includes(e)) {
        this.pendingExplosions.push(e); // chain-detonate
      } else if (e.kind === "bastion") {
        this.chipPiece(e, BASTION_TNT_DMG);
      } else if (e.kind === "wall") {
        this.chipPiece(e, 2);
      } else if (!e.body.isStatic) {
        this.matter.body.applyForce(e.body, e.body.position, {
          x: (e.body.position.x - ex) * TNT_FORCE * falloff * 0.02,
          y: (e.body.position.y - ey) * TNT_FORCE * falloff * 0.02,
        });
      }
    }
    // blast the projectiles
    for (const pr of this.projectiles) {
      const d = Math.hypot(pr.body.position.x - ex, pr.body.position.y - ey);
      if (d >= TNT_RADIUS) continue;
      const falloff = 1 - d / TNT_RADIUS;
      this.matter.body.applyForce(pr.body, pr.body.position, {
        x: (pr.body.position.x - ex) * TNT_FORCE * falloff * 0.03,
        y: (pr.body.position.y - ey) * TNT_FORCE * falloff * 0.03,
      });
    }

    this.emitDebris(ex, ey, COLORS.tntRed);
    this.cameras.main.shake(180, 0.012);
    keg.sprite.destroy();
    this.built.byMatterId.delete(keg.body.id);
    this.matter.world.remove(keg.body);
    this.built.pieces = this.built.pieces.filter((e) => e !== keg);
  }

  private damageGem(impulse: number): void {
    if (this.ended || this.gemHp <= 0) return;
    const dmg = Phaser.Math.Clamp(Math.floor(impulse * 1.5), 0, 10); // spec §3.4
    if (dmg <= 0) return;
    this.gemHp = Math.max(0, this.gemHp - dmg);
    this.hpBar.update(this.gemHp, GEM_MAX_HP);
    this.built.gemSprite.setScale(1.15);
    this.tweens.add({ targets: this.built.gemSprite, scale: 1, duration: 120 });
    this.emitDebris(this.built.gemBody.position.x, this.built.gemBody.position.y, COLORS.gemGlow);
    this.celebrateFirstGemHit();
    if (this.gemHp <= 0) this.shatterGem();
  }

  private shatterGem(): void {
    const p = this.built.gemBody.position;
    this.built.gemSprite.setVisible(false);
    this.built.gemGlow.setVisible(false);
    this.cameras.main.shake(260, 0.016);
    const burst = this.add.particles(p.x, p.y, "tex-spark", {
      speed: { min: 60, max: 200 },
      lifespan: 600,
      quantity: 24,
      scale: { start: 1.2, end: 0 },
      emitting: false,
    });
    burst.explode(24);
    this.time.delayedCall(800, () => this.endRaid(true));
  }

  private emitDebris(x: number, y: number, tint: number): void {
    const p = this.add.particles(x, y, "tex-particle", {
      speed: { min: 30, max: 130 },
      lifespan: 450,
      quantity: 10,
      scale: { start: 1, end: 0 },
      tint,
      emitting: false,
    });
    p.explode(10);
    this.time.delayedCall(500, () => p.destroy());
  }

  // ---------- main loop ----------

  override update(time: number): void {
    if (this.ended) return;
    const elapsed = time - this.createTime;
    updatePortcullis(this.built, elapsed);
    syncKeepSprites(this.built);
    for (const pr of this.projectiles) {
      pr.sprite.setPosition(pr.body.position.x, pr.body.position.y);
      pr.sprite.setRotation(pr.body.angle);
    }
    this.processExplosions();

    if (this.recordingActive) {
      this.recorder.sample(time, this.collectSnapshots(), this.gemHp);
    }
    this.checkResolution();
  }

  private collectSnapshots(): BodySnapshot[] {
    const snaps: BodySnapshot[] = [];
    for (const e of this.built.pieces) {
      if (!e.dynamic && !e.alwaysSample) continue;
      const l = toLocal(e.body.position.x, e.body.position.y);
      snaps.push({ bodyId: e.bodyId, x: l.x, y: l.y, angle: e.body.angle, awake: e.alwaysSample ? true : !e.body.isSleeping });
    }
    for (const pr of this.projectiles) {
      const l = toLocal(pr.body.position.x, pr.body.position.y);
      snaps.push({ bodyId: pr.bodyId, x: l.x, y: l.y, angle: pr.body.angle, awake: !pr.body.isSleeping });
    }
    return snaps;
  }

  private checkResolution(): void {
    if (!this.recordingActive || this.aiming || this.canAim) return;
    const anyMoving = this.projectiles.some((pr) => !pr.body.isSleeping && pr.body.position.y < PLAY.y + PLAY.h + 40);
    if (anyMoving) return;
    // current projectile has settled
    if (this.shotsUsed < PROJECTILES_PER_RAID) {
      this.loadStone();
    } else {
      this.endRaid(false);
    }
  }

  private async endRaid(breached: boolean): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.canAim = false;
    const rec = this.recorder.finish();
    const summary: RaidResultSummary = {
      breached,
      gemHpEnd: Math.max(0, Math.round(this.gemHp)),
      shotsUsed: this.shotsUsed,
      loot: 0, // server-authoritative (§6.3)
      durationMs: rec.durationMs,
    };

    let loot = 0;
    let ratingDelta = 0;
    let finalResult = summary;
    try {
      const resp = await api.raidResult({
        raidToken: store.raidToken ?? "",
        keepId: this.keep.id,
        seed: this.keep.layout.seed,
        shots: rec.shots,
        frames: rec.frames,
        gemHp: rec.gemHp,
        result: summary,
      });
      store.setProfile(resp.profile);
      loot = resp.result.loot;
      ratingDelta = resp.ratingDelta;
      finalResult = resp.result;
    } catch (err) {
      console.error("[Raid] raid-result submit failed:", err);
    }
    store.raidToken = null;
    store.firstRaidDone = true;

    const replay: Replay = {
      v: 1,
      keepId: this.keep.id,
      attacker: store.profile.username,
      attackerIsAi: false,
      seed: this.keep.layout.seed,
      layout: this.keep.layout, // raid-time snapshot for local "watch your raid"
      shots: rec.shots,
      frames: rec.frames,
      gemHp: rec.gemHp,
      result: finalResult,
    };
    store.pendingReplay = { replay, keep: this.keep };

    this.showOutcome(breached, loot, ratingDelta);
  }

  private showOutcome(breached: boolean, loot: number, ratingDelta: number): void {
    const overlay = this.add.graphics().setDepth(40);
    overlay.fillStyle(COLORS.ink, 0.72);
    overlay.fillRect(0, 0, VIEW.W, VIEW.H);

    // First-session end punch: confetti + HOLD THE LINE / KEEP BREACHED if not already fired mid-raid
    if (this.firstSession) {
      this.spawnConfettiBurst(VIEW.W / 2, VIEW.H * 0.36);
      if (!this.firstGemHitCelebrated || !breached) {
        this.showPopBanner(breached ? "KEEP BREACHED!" : "HOLD THE LINE!", breached ? COLORS.gemGlow : COLORS.flagGold);
      }
    }

    const headline = this.firstSession
      ? breached
        ? "KEEP BREACHED!"
        : "HOLD THE LINE!"
      : breached
        ? "BREACHED!"
        : "HELD";
    const verdict = this.add
      .text(VIEW.W / 2, VIEW.H * 0.32, headline, {
        fontFamily: FONT_DISPLAY,
        fontSize: this.firstSession ? "40px" : "48px",
        color: css(breached ? COLORS.gemGlow : COLORS.parchmentLo),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(41)
      .setScale(0.45);
    this.tweens.add({ targets: verdict, scale: 1.08, duration: 380, ease: "Back.out" });
    this.tweens.add({ targets: verdict, scale: 1, duration: 140, delay: 380 });

    const sign = ratingDelta >= 0 ? "+" : "";
    label(this, VIEW.W / 2, VIEW.H * 0.32 + 54, `+${loot} Stone    rating ${sign}${ratingDelta}`, 18, COLORS.flagGold).setDepth(
      41
    );

    if (this.firstSession) {
      button(
        this,
        VIEW.W / 2,
        VIEW.H * 0.58,
        "BUILD YOUR KEEP",
        () => this.scene.start("KeepEditor", { guided: true }),
        { icon: "tex-sword", w: 240 }
      ).setDepth(41);
      label(this, VIEW.W / 2, VIEW.H * 0.58 + 44, "Nice raid. Now build YOUR keep so others can try.", 13, COLORS.parchmentLo)
        .setDepth(41)
        .setWordWrapWidth(300);
    } else {
      button(this, VIEW.W / 2, VIEW.H * 0.56, "WATCH REPLAY", () => this.scene.start("Replay", { fromRaid: true }), {
        w: 240,
      }).setDepth(41);
      button(this, VIEW.W / 2, VIEW.H * 0.68, "CONTINUE", () => this.scene.start("Home"), {
        w: 240,
        fill: COLORS.parchmentLo,
      }).setDepth(41);
    }
  }
}
