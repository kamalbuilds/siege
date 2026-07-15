/**
 * RaidScene (spec §2.2/§3): authoritative Matter sim on the attacker's device.
 * One-thumb slingshot, 8-piece behaviours, 3 projectiles, gem-break detection,
 * and 20Hz replay recording. On finish it POSTs the packed replay + claimed
 * result to /api/raid-result (server recomputes loot/rating).
 *
 * Juice layer: trajectory ghost dots, power meter + rubber band, LOOSE stamp,
 * gem proximity hum, combo counter, hit-stop, trails, near-miss, loot-fly.
 *
 * Coordinate note: bodies live in SCREEN space, but every recorded shot origin
 * and body sample is converted to KEEP-LOCAL (toLocal) so it matches the frozen
 * LAUNCH_BAND / layout coords the server validates against (spec §5.1).
 */
import * as Phaser from "phaser";
import type { Keep, Replay, RaidResultSummary } from "../../shared/types";
import type { SnooCrest } from "../../shared/crest";
import { formatRenownScore } from "../../shared/crest";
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
import { paintBackground, title, label, button, HpBar, attackerBadge, COLORS, css, FONT_DISPLAY, FONT_BODY, toast } from "../lib/ui";
import { store } from "../lib/store";
import { api } from "../lib/net";
import { sfx } from "../lib/sfx";
import {
  raidStars,
  raidPoints,
  starGlyphs,
  markMission,
  coachingTip,
} from "../../shared/rewards";
import {
  buildBragCopy,
  formatUser,
  generateRaidOneLiner,
  shareToFeedOrClipboard,
  showTitleStamp,
  type RaidHighlightInput,
} from "../lib/viral";

const IMPULSE_SCALE = 0.38; // relSpeed → spec "impulse" (§3.4)
const WALL_CHIP_SPEED = 6; // relSpeed above which a wall/bastion takes a chip
const TNT_BLAST = 10; // blast "impulse" at epicentre (→ dmg 10 one-shot)
const BASTION_TNT_DMG = 3; // one keg can't fell a bastion (HP6); a chain can
const GRAVITY_STEP = 1.1; // matches game gravity for the aim preview
const HITSTOP_THRESHOLD = 4.5; // relSpeed that triggers hit-stop
const HITSTOP_MS = 40;
const HITSTOP_SCALE = 0.08;
const NEAR_MISS_PX = 38; // closest approach under this without gem hit → NEAR MISS
const PERFECT_PX = 18; // release aim points near gem lane → PERFECT ANGLE
const GEM_THRESHOLDS = [2, 1, 0] as const;
const TRAIL_MAX = 14;
const GHOST_DOTS = 11; // ballistic preview samples while aiming
const GHOST_SUBSTEPS = 4; // physics steps between each ghost dot
const GEM_HUM_PX = 80; // proximity for gem pulse ring + vignette
const POWER_GREEN = 0x5a9e5a;
const POWER_YELLOW = 0xe0a83b;
const POWER_RED = 0xc6503c;

type Projectile = {
  bodyId: number;
  body: MatterJS.BodyType;
  sprite: Phaser.GameObjects.Image;
  trail: Phaser.GameObjects.Graphics;
  trailPts: { x: number; y: number }[];
  minGemDist: number;
  scoredNearMiss: boolean;
  /** True when release aim predicted a gem-lane skim (PERFECT_PX). */
  perfectAngle: boolean;
  /** Gold spark trail emitter for perfect-angle shots (stopped on sleep). */
  sparkEmitter: Phaser.GameObjects.Particles.ParticleEmitter | undefined;
};

export type RaidData = {
  keep: Keep;
  firstSession?: boolean;
  isRevenge?: boolean;
  /** Defender SnooCrest when matchmake returned identity (friend raid). */
  defenderCrest?: SnooCrest;
};

export class Raid extends Phaser.Scene {
  private keep!: Keep;
  private isRevenge = false;
  private firstSession = false;
  private defenderCrest: SnooCrest | undefined;
  private built!: BuiltKeep;
  private recorder = new Recorder();

  private gemHp = GEM_MAX_HP;
  private prevGemHp = GEM_MAX_HP;
  private shotsUsed = 0;
  private ended = false;
  private armed = false;
  private canAim = false;
  private aiming = false;
  private recordingActive = false;
  private createTime = 0;
  private hitStopUntil = 0;
  private gemHitThisShot = false;
  private stretchPower = 0;
  /** True after the first successful launch of this raid (session LOOSE stamp). */
  private looseFired = false;
  /** Distinct piece/entity ids hit during the current projectile flight. */
  private readonly shotHitIds = new Set<string>();
  private lastComboShown = 0;
  private gemHumStrength = 0;

  private projectiles: Projectile[] = [];
  private pendingExplosions: PieceEntity[] = [];
  private readonly crossedThresholds = new Set<number>();

  private loadedStone!: Phaser.GameObjects.Image;
  private aimG!: Phaser.GameObjects.Graphics;
  private aimGlowG!: Phaser.GameObjects.Graphics;
  private powerMeterG!: Phaser.GameObjects.Graphics;
  private gemHumG!: Phaser.GameObjects.Graphics;
  private vignetteG!: Phaser.GameObjects.Graphics;
  private flashG!: Phaser.GameObjects.Graphics;
  private comboText: Phaser.GameObjects.Text | undefined;
  private hpBar!: HpBar;
  private readonly pips: Phaser.GameObjects.Image[] = [];
  private noteText: Phaser.GameObjects.Text | undefined;
  private hintText: Phaser.GameObjects.Text | undefined;
  private tutorialHint: Phaser.GameObjects.Text | undefined;
  /** Pulsing finger near slingshot on first aim of the raid. */
  private tutorialFinger: Phaser.GameObjects.Image | undefined;
  private tutorialFingerFaded = false;
  private shotCounterText: Phaser.GameObjects.Text | undefined;
  private firstGemHitCelebrated = false;
  private lootHudTarget = { x: VIEW.W / 2, y: HUD_Y + 20 };
  /** Viral recap stats for highlight card / meme stamps. */
  private tntExplosions = 0;
  private flipperHits = 0;
  private lastShotGemHit = false;
  private cleanSweepStamped = false;
  private clutchStamped = false;
  private humiliatedStamped = false;

  private readonly anchor = toScreen((LAUNCH_BAND.x0 + LAUNCH_BAND.x1) / 2, LAUNCH_BAND.y1 - 20);

  constructor() {
    super("Raid");
  }

  init(data: RaidData): void {
    this.keep = data.keep;
    this.firstSession = data.firstSession ?? false;
    this.isRevenge = data.isRevenge ?? false;
    this.defenderCrest = data.defenderCrest;
    this.gemHp = GEM_MAX_HP;
    this.prevGemHp = GEM_MAX_HP;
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
    this.tutorialFinger = undefined;
    this.tutorialFingerFaded = false;
    this.shotCounterText = undefined;
    this.firstGemHitCelebrated = false;
    this.hitStopUntil = 0;
    this.gemHitThisShot = false;
    this.stretchPower = 0;
    this.looseFired = false;
    this.shotHitIds.clear();
    this.lastComboShown = 0;
    this.gemHumStrength = 0;
    this.comboText = undefined;
    this.crossedThresholds.clear();
    this.tntExplosions = 0;
    this.flipperHits = 0;
    this.lastShotGemHit = false;
    this.cleanSweepStamped = false;
    this.clutchStamped = false;
    this.humiliatedStamped = false;
  }

  create(): void {
    this.createTime = this.time.now;
    paintBackground(this);
    title(this, "RAID");
    sfx.unlock();
    this.paintShelfArt();

    this.built = buildKeepBodies(this, this.keep.layout);
    this.matter.world.setBounds(PLAY.x, PLAY.y, PLAY.w, PLAY.h);

    this.paintDefenderHud();
    this.hpBar = new HpBar(this, VIEW.W / 2 + 40, HUD_Y + 20);
    this.hpBar.update(this.gemHp, GEM_MAX_HP);
    this.lootHudTarget = { x: VIEW.W / 2 + 40, y: HUD_Y + 20 };
    for (let i = 0; i < PROJECTILES_PER_RAID; i++) {
      const pip = this.add.image(VIEW.W - 90 + i * 24, HUD_Y + 22, "tex-stone").setScale(1.1);
      this.pips.push(pip);
    }
    this.shotCounterText = this.add
      .text(VIEW.W - 66, HUD_Y + 42, `${PROJECTILES_PER_RAID}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "16px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 3,
      })
      .setOrigin(0.5)
      .setDepth(21);

    this.aimGlowG = this.add.graphics().setDepth(14);
    this.aimG = this.add.graphics().setDepth(15);
    this.powerMeterG = this.add.graphics().setDepth(15);
    this.gemHumG = this.add.graphics().setDepth(12);
    this.vignetteG = this.add.graphics().setDepth(49).setAlpha(0);
    this.flashG = this.add.graphics().setDepth(50).setAlpha(0);
    this.loadedStone = this.add.image(this.anchor.x, this.anchor.y, "tex-stone").setDepth(16).setVisible(false);

    this.noteText = label(this, VIEW.W / 2, VIEW.H - 40, "Reserving raid...", 15, COLORS.parchment).setDepth(30);

    this.matter.world.on(Phaser.Physics.Matter.Events.COLLISION_START, this.onCollision, this);
    this.input.on("pointerdown", this.onPointerDown, this);
    this.input.on("pointermove", this.onPointerMove, this);
    this.input.on("pointerup", this.onPointerUp, this);

    this.reserveThenArm();
  }

  /** Decorative corner of the piece sheet in the wood HUD band (visual only). */
  private paintShelfArt(): void {
    if (!this.textures.exists("art-pieces")) return;
    const cx = VIEW.W - 48;
    const cy = HUD_Y + 48;
    const plate = this.add.graphics().setDepth(0);
    plate.fillStyle(COLORS.woodFrameLo, 0.55);
    plate.fillRoundedRect(cx - 40, cy - 40, 80, 80, 10);
    plate.lineStyle(2, COLORS.woodFrameHi, 0.45);
    plate.strokeRoundedRect(cx - 40, cy - 40, 80, 80, 10);
    this.add
      .image(cx, cy, "art-pieces")
      .setOrigin(0.5)
      .setDisplaySize(72, 72)
      .setAlpha(0.42)
      .setDepth(1)
      .setAngle(-8);
  }

  /**
   * Persistent defender identity on the wood HUD: big CRACKING u/name + optional crest renown.
   * Complements the one-shot title stamp so the target never goes anonymous mid-raid.
   */
  private paintDefenderHud(): void {
    const defName = formatUser(this.keep.owner, this.keep.isAi);
    const verb = this.isRevenge ? "REVENGE" : "CRACKING";
    const crest = this.defenderCrest;

    const badge = attackerBadge(this, PLAY.x + 22, HUD_Y + 18, this.keep.owner, this.keep.isAi);
    badge.setDepth(20);

    // Big readable target line under the title band
    const crackLine = this.add
      .text(VIEW.W / 2, HUD_Y + 52, `${verb} ${defName}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "15px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 4,
        letterSpacing: 0.5,
      })
      .setOrigin(0.5)
      .setDepth(21);

    if (crest && !this.keep.isAi) {
      const renownBits = [
        crest.renownLabel,
        formatRenownScore(crest.totalKarma),
        crest.accountAgeYears > 0 ? `${crest.accountAgeYears}y` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      this.add
        .text(VIEW.W / 2, HUD_Y + 68, renownBits, {
          fontFamily: FONT_BODY,
          fontSize: "11px",
          color: css(COLORS.parchmentLo),
          stroke: css(COLORS.ink),
          strokeThickness: 2,
        })
        .setOrigin(0.5)
        .setDepth(21)
        .setAlpha(0.92);
    }

    // Soft pulse so the target never fades into the wood frame
    this.tweens.add({
      targets: crackLine,
      alpha: 0.78,
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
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
    // Personal drama stamp: you are cracking a named keep (judge #1 for SIEGE UX)
    const defName = formatUser(this.keep.owner, this.keep.isAi);
    showTitleStamp(this, this.isRevenge ? `REVENGE · ${defName}` : `CRACKING ${defName}`, COLORS.flagGold, {
      size: 36,
      holdMs: 520,
      y: VIEW.H * 0.22,
    });
    this.loadStone();
  }

  private loadStone(): void {
    if (this.ended || this.shotsUsed >= PROJECTILES_PER_RAID) return;
    this.canAim = true;
    this.gemHitThisShot = false;
    this.shotHitIds.clear();
    this.lastComboShown = 0;
    this.clearGemHum();
    this.loadedStone.setPosition(this.anchor.x, this.anchor.y).setVisible(true).setScale(1);
    if (this.shotsUsed === 0 && !this.hintText) {
      this.hintText = label(this, this.anchor.x + 30, this.anchor.y + 40, "drag back & release", 13, COLORS.flagGold).setDepth(
        30
      );
    }
    // First aim of the raid: pulsing finger near slingshot (always; firstSession gets extra text)
    if (this.shotsUsed === 0 && !this.tutorialFinger && !this.tutorialFingerFaded) {
      this.showTutorialFinger();
    }
    if (this.firstSession && this.shotsUsed === 0 && !this.tutorialHint) {
      this.showFirstSessionTutorial();
    }
    // Last remaining stone: red LAST SHOT pulse on the counter
    const remaining = PROJECTILES_PER_RAID - this.shotsUsed;
    if (remaining === 1) {
      this.pulseShotCounter(1, true);
    }
  }

  /** Pulsing finger/hand icon near the slingshot for the first pull of the raid. */
  private showTutorialFinger(): void {
    if (this.tutorialFinger || this.tutorialFingerFaded) return;
    const fx = this.anchor.x + 36;
    const fy = this.anchor.y + 28;
    this.tutorialFinger = this.add
      .image(fx, fy, "tex-finger")
      .setDepth(32)
      .setScale(0.9)
      .setAlpha(0)
      .setAngle(-18);
    this.tweens.add({
      targets: this.tutorialFinger,
      alpha: 1,
      scale: 1.05,
      duration: 280,
      ease: "Back.out",
    });
    // Idle pulse + micro-drag bob so the pull direction reads
    this.tweens.add({
      targets: this.tutorialFinger,
      scale: 1.14,
      y: fy + 10,
      duration: 520,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  /** Fade out after stretch crosses 20%. Safe to call repeatedly. */
  private fadeTutorialFinger(): void {
    if (!this.tutorialFinger || this.tutorialFingerFaded) return;
    this.tutorialFingerFaded = true;
    const finger = this.tutorialFinger;
    this.tweens.killTweensOf(finger);
    this.tweens.add({
      targets: finger,
      alpha: 0,
      scale: 0.85,
      duration: 220,
      ease: "Quad.easeOut",
      onComplete: () => {
        if (this.tutorialFinger === finger) {
          finger.destroy();
          this.tutorialFinger = undefined;
        } else {
          finger.destroy();
        }
      },
    });
  }

  /** Hard destroy on first release (even if already faded mid-tween). */
  private destroyTutorialFinger(): void {
    this.tutorialFingerFaded = true;
    if (!this.tutorialFinger) return;
    const finger = this.tutorialFinger;
    this.tutorialFinger = undefined;
    this.tweens.killTweensOf(finger);
    finger.destroy();
  }

  /**
   * Shot counter juice: pulse on each remaining decrement (3→2→1).
   * Last shot turns red and stamps "LAST SHOT".
   */
  private pulseShotCounter(remaining: number, isLastShot = remaining === 1): void {
    const txt = this.shotCounterText;
    if (!txt || !txt.active) return;
    this.tweens.killTweensOf(txt);
    if (isLastShot || remaining === 1) {
      txt.setText("LAST SHOT");
      txt.setColor(css(COLORS.tntRed));
      txt.setFontSize(15);
      txt.setAlpha(1).setScale(0.7);
    } else {
      txt.setText(`${remaining}`);
      txt.setColor(css(remaining <= 2 ? COLORS.flagGold : COLORS.parchment));
      txt.setFontSize(16);
      txt.setAlpha(1).setScale(0.75);
    }
    this.tweens.add({
      targets: txt,
      scale: isLastShot ? 1.35 : 1.2,
      duration: 180,
      ease: "Back.out",
      yoyo: true,
      hold: isLastShot ? 120 : 40,
      onComplete: () => {
        if (!txt.active) return;
        txt.setScale(1);
        if (isLastShot) {
          // Keep pulsing red on last shot so urgency never cools
          this.tweens.add({
            targets: txt,
            scale: 1.12,
            alpha: 0.7,
            duration: 420,
            yoyo: true,
            repeat: -1,
            ease: "Sine.easeInOut",
          });
        }
      },
    });
    // Dim used pips with a little kick
    for (let i = 0; i < this.pips.length; i++) {
      const pip = this.pips[i];
      if (!pip) continue;
      if (i < this.shotsUsed) {
        this.tweens.add({
          targets: pip,
          scale: 0.85,
          alpha: 0.25,
          duration: 140,
        });
      } else if (remaining === 1 && i === this.shotsUsed) {
        this.tweens.add({
          targets: pip,
          scale: 1.35,
          duration: 160,
          yoyo: true,
          ease: "Back.out",
        });
        pip.setTint(COLORS.tntRed);
      }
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

  /** Floating micro-callout (NEAR MISS / PERFECT ANGLE / damage). */
  private floatCallout(
    x: number,
    y: number,
    text: string,
    color: number,
    size = 20,
    opts?: { peakScale?: number; holdMs?: number; rise?: number }
  ): void {
    const peakScale = opts?.peakScale ?? 1.15;
    const holdMs = opts?.holdMs ?? 280;
    const rise = opts?.rise ?? 18;
    const t = this.add
      .text(x, y, text, {
        fontFamily: FONT_DISPLAY,
        fontSize: `${size}px`,
        color: css(color),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: Math.max(4, Math.round(size * 0.18)),
      })
      .setOrigin(0.5)
      .setDepth(42)
      .setScale(0.55)
      .setAlpha(0);
    this.tweens.add({
      targets: t,
      alpha: 1,
      scale: peakScale,
      y: y - rise,
      duration: 240,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({
          targets: t,
          alpha: 0,
          y: t.y - 32,
          scale: peakScale * 0.92,
          duration: 520,
          delay: holdMs,
          onComplete: () => t.destroy(),
        });
      },
    });
  }

  /** Brief camera pan nudge (near-miss juice; restores scroll after). */
  private cameraNudge(intensity = 6, ms = 90): void {
    const cam = this.cameras.main;
    const ox = cam.scrollX;
    const oy = cam.scrollY;
    const dx = Phaser.Math.Between(-1, 1) || 1;
    const dy = Phaser.Math.Between(-1, 1) || -1;
    cam.scrollX = ox + dx * intensity;
    cam.scrollY = oy + dy * (intensity * 0.55);
    this.tweens.add({
      targets: cam,
      scrollX: ox,
      scrollY: oy,
      duration: ms,
      ease: "Sine.easeOut",
    });
  }

  /** Small gold spark pop at a world point (near-miss / perfect sting). */
  private emitGoldSparkPop(x: number, y: number, count = 14): void {
    if (!this.textures.exists("tex-spark")) return;
    const spark = this.add.particles(x, y, "tex-spark", {
      speed: { min: 40, max: 140 },
      lifespan: 420,
      quantity: count,
      scale: { start: 1.2, end: 0 },
      tint: [COLORS.flagGold, 0xffe08a, 0xffffff, COLORS.parchment],
      emitting: false,
    });
    spark.setDepth(44);
    spark.explode(count);
    this.time.delayedCall(600, () => {
      if (spark.active) spark.destroy();
    });
  }

  private floatDamageNumber(x: number, y: number, dmg: number): void {
    this.floatCallout(x + Phaser.Math.Between(-10, 10), y - 12, `-${dmg}`, COLORS.gemGlow, 22);
  }

  private screenFlash(color: number, alpha = 0.45, ms = 90): void {
    this.flashG.clear();
    this.flashG.fillStyle(color, 1);
    this.flashG.fillRect(0, 0, VIEW.W, VIEW.H);
    this.flashG.setAlpha(alpha);
    this.tweens.killTweensOf(this.flashG);
    this.tweens.add({
      targets: this.flashG,
      alpha: 0,
      duration: ms,
      ease: "Quad.easeOut",
    });
  }

  private triggerHitStop(strong = false): void {
    const cam = this.cameras.main;
    const until = this.time.now + HITSTOP_MS;
    if (until > this.hitStopUntil) this.hitStopUntil = until;
    this.time.timeScale = HITSTOP_SCALE;
    // Phaser matter steps with scene time; also dip camera for juice
    if (strong) {
      cam.shake(140, 0.014);
    } else {
      cam.shake(70, 0.006);
    }
    this.time.delayedCall(HITSTOP_MS, () => {
      if (this.time.now >= this.hitStopUntil - 2) {
        this.time.timeScale = 1;
      }
    });
  }

  // ---------- slingshot input ----------

  private onPointerDown(pointer: Phaser.Input.Pointer): void {
    sfx.unlock();
    if (!this.armed || !this.canAim || this.ended) return;
    this.aiming = true;
    // Ensure first-aim finger is visible the moment they touch (covers late load)
    if (this.shotsUsed === 0 && !this.tutorialFinger && !this.tutorialFingerFaded) {
      this.showTutorialFinger();
    }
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
    const stretch = Math.hypot(dx, dy);
    this.stretchPower = stretch / MAX_STRETCH;
    // First successful pull past 20% stretch: fade the tutorial finger
    if (this.stretchPower >= 0.2) {
      this.fadeTutorialFinger();
    }
    if (stretch > 8) sfx.stretch(this.stretchPower);
    this.drawAim(sx, sy);
  }

  private onPointerUp(): void {
    if (!this.aiming) return;
    this.aiming = false;
    sfx.stopStretch();
    // Destroy finger on first release of the raid's first aim
    this.destroyTutorialFinger();
    const sx = this.loadedStone.x;
    const sy = this.loadedStone.y;
    const stretch = Math.hypot(sx - this.anchor.x, sy - this.anchor.y);
    this.aimG.clear();
    this.aimGlowG.clear();
    this.powerMeterG.clear();
    if (stretch < 12) {
      this.loadedStone.setPosition(this.anchor.x, this.anchor.y);
      this.stretchPower = 0;
      return;
    }
    const perfect = this.maybePerfectAngle(sx, sy);
    this.launch(sx, sy, perfect);
  }

  /** Predict gem-lane skim on release. Returns true when within PERFECT_PX. */
  private maybePerfectAngle(sx: number, sy: number): boolean {
    const v = this.launchVelocity(sx, sy);
    // sample predicted arc for closest approach to gem
    let px = this.anchor.x;
    let py = this.anchor.y;
    let vx = v.x;
    let vy = v.y;
    let minD = Infinity;
    const gx = this.built.gemBody.position.x;
    const gy = this.built.gemBody.position.y;
    for (let k = 0; k < 40; k++) {
      px += vx;
      py += vy;
      vy += GRAVITY_STEP;
      const d = Math.hypot(px - gx, py - gy);
      if (d < minD) minD = d;
      if (py > PLAY.y + PLAY.h + 40 || px < PLAY.x - 40 || px > PLAY.x + PLAY.w + 40) break;
    }
    if (minD > PERFECT_PX) return false;

    sfx.perfect();
    this.floatCallout(VIEW.W / 2, PLAY.y + 52, "PERFECT ANGLE", COLORS.flagGold, 30, {
      peakScale: 1.35,
      holdMs: 420,
      rise: 22,
    });
    this.cameraZoomPunch(1.05, 55, 140);
    this.emitGoldSparkPop(this.anchor.x, this.anchor.y - 8, 18);
    // Soft gold flash so the callout reads even on busy boards
    this.screenFlash(COLORS.flagGold, 0.22, 110);
    return true;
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
    const glow = this.aimGlowG;
    const meter = this.powerMeterG;
    g.clear();
    glow.clear();
    meter.clear();

    const pulse = 0.55 + 0.45 * Math.sin(this.time.now / 110);
    const bright = this.shotsUsed === 0;
    const power = this.stretchPower;
    const powerCol = this.powerColor(power);

    // Fork posts at sling origin
    const leftPegX = this.anchor.x - 14;
    const rightPegX = this.anchor.x + 14;
    const pegY = this.anchor.y - 10;
    glow.fillStyle(COLORS.woodFrameHi, 0.55);
    glow.fillCircle(leftPegX, pegY, 4.5);
    glow.fillCircle(rightPegX, pegY, 4.5);
    g.fillStyle(COLORS.woodFrameLo, 1);
    g.fillCircle(leftPegX, pegY, 3.2);
    g.fillCircle(rightPegX, pegY, 3.2);

    // Soft glow bands behind elastic rubber
    glow.lineStyle(12 + power * 6, powerCol, 0.1 * pulse * (0.5 + power));
    glow.lineBetween(leftPegX, pegY, sx, sy);
    glow.lineBetween(rightPegX, pegY, sx, sy);
    glow.lineStyle(7, COLORS.gemGlow, 0.16 * pulse * (0.35 + power));
    glow.lineBetween(leftPegX, pegY, sx, sy);
    glow.lineBetween(rightPegX, pegY, sx, sy);

    // Elastic rubber strands (thicker + warmer as pull grows)
    const strandW = 3.2 + power * 3.2;
    g.lineStyle(strandW + 1.5, COLORS.ink, 0.35);
    g.lineBetween(leftPegX, pegY, sx, sy);
    g.lineBetween(rightPegX, pegY, sx, sy);
    g.lineStyle(strandW, COLORS.woodFrameLo, 1);
    g.lineBetween(leftPegX, pegY, sx, sy);
    g.lineBetween(rightPegX, pegY, sx, sy);
    g.lineStyle(1.8, powerCol, 0.4 + power * 0.5);
    g.lineBetween(leftPegX, pegY, sx, sy);
    g.lineBetween(rightPegX, pegY, sx, sy);

    // Power meter: vertical stretch band near launch fork
    this.drawPowerMeter(meter, power, powerCol, pulse);

    // Trajectory ghost dots: ballistic preview with distance fade
    let px = this.anchor.x;
    let py = this.anchor.y;
    let vx = v.x;
    let vy = v.y;
    for (let k = 0; k < GHOST_DOTS; k++) {
      for (let s = 0; s < GHOST_SUBSTEPS; s++) {
        px += vx;
        py += vy;
        vy += GRAVITY_STEP;
      }
      // fade by distance along the arc (near = solid, far = ghost)
      const t = k / Math.max(1, GHOST_DOTS - 1);
      const fade = (1 - t) * (1 - t * 0.35);
      const r = (bright ? 5.8 : 4.6) * (1 - t * 0.45);
      const baseCol = bright ? COLORS.gemGlow : COLORS.parchment;
      glow.fillStyle(powerCol, pulse * 0.28 * fade);
      glow.fillCircle(px, py, r + 5);
      g.fillStyle(baseCol, pulse * (0.55 + 0.45 * fade) * fade);
      g.fillCircle(px, py, r);
      if (k % 2 === 0) {
        g.fillStyle(0xffffff, 0.28 * pulse * fade);
        g.fillCircle(px - 1.1, py - 1.1, r * 0.32);
      }
    }
  }

  /** Green → yellow → red fill based on pull strength. */
  private powerColor(power: number): number {
    if (power < 0.45) return POWER_GREEN;
    if (power < 0.75) return POWER_YELLOW;
    return POWER_RED;
  }

  /**
   * Vertical power band left of the sling origin. Fills with stretch and
   * color-shifts green→yellow→red so the thumb knows how hard the next shot is.
   */
  private drawPowerMeter(
    g: Phaser.GameObjects.Graphics,
    power: number,
    powerCol: number,
    pulse: number
  ): void {
    if (power < 0.04) return;
    const barH = 72;
    const barW = 10;
    const x = this.anchor.x - 42;
    const y = this.anchor.y - barH * 0.35;
    const fillH = barH * Phaser.Math.Clamp(power, 0, 1);

    // Track
    g.fillStyle(COLORS.ink, 0.45);
    g.fillRoundedRect(x - 1, y - 1, barW + 2, barH + 2, 4);
    g.fillStyle(COLORS.woodFrameLo, 0.85);
    g.fillRoundedRect(x, y, barW, barH, 3);
    g.lineStyle(1.2, COLORS.woodFrameHi, 0.55);
    g.strokeRoundedRect(x, y, barW, barH, 3);

    // Fill from bottom
    const fy = y + barH - fillH;
    g.fillStyle(powerCol, 0.55 + 0.35 * pulse);
    g.fillRoundedRect(x + 1.5, fy, barW - 3, fillH, 2);
    // Hot tip glow
    g.fillStyle(0xffffff, 0.18 * pulse * power);
    g.fillRoundedRect(x + 2, fy, barW - 4, Math.min(10, fillH), 2);

    // Cap notches at 50% / 100%
    g.lineStyle(1, COLORS.parchment, 0.35);
    g.lineBetween(x - 3, y + barH * 0.5, x + barW + 3, y + barH * 0.5);
    g.lineStyle(1.4, powerCol, 0.5 + power * 0.4);
    g.lineBetween(x - 4, y, x + barW + 4, y);
  }

  private launch(sx: number, sy: number, perfectAngle = false): void {
    const v = this.launchVelocity(sx, sy);
    const power = Math.min(1, Math.hypot(v.x, v.y) / MAX_LAUNCH_SPEED);
    sfx.launch(power);

    // First release of the raid: LOOSE! stamp + camera zoom punch
    if (!this.looseFired) {
      this.looseFired = true;
      showTitleStamp(this, "LOOSE!", COLORS.flagGold, { size: 58, holdMs: 380, y: VIEW.H * 0.32 });
      // Avoid stacking zoom punches if this shot is also perfect-angle
      if (!perfectAngle) this.cameraZoomPunch(1.07, 70, 150);
      else this.cameraZoomPunch(1.09, 70, 170);
    }

    const bodyId = 500 + this.shotsUsed;
    const body = this.matter.add.circle(this.anchor.x, this.anchor.y, PROJECTILE_RADIUS, {
      label: "stone",
      density: 0.02,
      restitution: 0.35,
      friction: 0.4,
    });
    this.matter.body.setVelocity(body, v);
    const sprite = this.add.image(this.anchor.x, this.anchor.y, "tex-stone").setDepth(14);
    const trail = this.add.graphics().setDepth(13);

    // Perfect-angle shots get a live gold spark trail for the full flight
    let sparkEmitter: Phaser.GameObjects.Particles.ParticleEmitter | undefined;
    if (perfectAngle && this.textures.exists("tex-spark")) {
      sparkEmitter = this.add.particles(this.anchor.x, this.anchor.y, "tex-spark", {
        speed: { min: 12, max: 48 },
        lifespan: { min: 220, max: 380 },
        frequency: 28,
        quantity: 2,
        scale: { start: 1.05, end: 0 },
        alpha: { start: 0.95, end: 0 },
        tint: [COLORS.flagGold, 0xffe08a, 0xffffff, COLORS.parchment],
        angle: { min: 0, max: 360 },
        gravityY: 20,
        blendMode: "ADD",
        follow: sprite,
      });
      sparkEmitter.setDepth(15);
    }

    this.projectiles.push({
      bodyId,
      body,
      sprite,
      trail,
      trailPts: [],
      minGemDist: Infinity,
      scoredNearMiss: false,
      perfectAngle,
      sparkEmitter,
    });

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
    const remaining = PROJECTILES_PER_RAID - this.shotsUsed;
    // Juice: pulse counter on 3→2→1; LAST SHOT when one left
    if (remaining > 0) {
      this.pulseShotCounter(remaining, remaining === 1);
    } else if (this.shotCounterText?.active) {
      this.tweens.killTweensOf(this.shotCounterText);
      this.shotCounterText.setText("0");
      this.shotCounterText.setColor(css(COLORS.stoneGrey));
      this.shotCounterText.setAlpha(0.45).setScale(1);
    }
    this.canAim = false;
    this.loadedStone.setVisible(false);
    this.hintText?.destroy();
    this.hintText = undefined;
    this.fadeTutorialHint();
    this.destroyTutorialFinger();
    this.stretchPower = 0;
    this.shotHitIds.clear();
    this.lastComboShown = 0;

    this.tweens.add({ targets: sprite, scaleX: 1.45, scaleY: 0.65, duration: 80, yoyo: true });
  }

  /** Brief camera zoom punch for power fantasy (restores zoom after). */
  private cameraZoomPunch(peak = 1.06, inMs = 70, outMs = 160): void {
    const cam = this.cameras.main;
    this.tweens.killTweensOf(cam);
    cam.setZoom(1);
    this.tweens.add({
      targets: cam,
      zoom: peak,
      duration: inMs,
      ease: "Quad.easeOut",
      onComplete: () => {
        this.tweens.add({
          targets: cam,
          zoom: 1,
          duration: outMs,
          ease: "Sine.easeOut",
        });
      },
    });
  }

  /**
   * Track multi-piece hits in one shot (wall chip + bastion + gem + tnt).
   * At 2+ distinct targets, float a combo counter that climbs with the shot.
   */
  private registerComboHit(key: string): void {
    if (this.ended || this.canAim || this.aiming) return;
    if (this.shotHitIds.has(key)) return;
    this.shotHitIds.add(key);
    const count = this.shotHitIds.size;
    if (count >= 2 && count > this.lastComboShown) {
      this.lastComboShown = count;
      this.showComboCounter(count);
    }
  }

  private showComboCounter(count: number): void {
    const label =
      count >= 4 ? `x${count} CHAOS!` : count === 3 ? `x${count} COMBO!` : `x${count} COMBO`;
    const color = count >= 4 ? COLORS.tntRed : count === 3 ? COLORS.gemAmethyst : COLORS.flagGold;
    const x = VIEW.W / 2;
    const y = PLAY.y + 48;

    if (this.comboText && this.comboText.active) {
      this.tweens.killTweensOf(this.comboText);
      this.comboText.setText(label);
      this.comboText.setColor(css(color));
      this.comboText.setAlpha(1).setScale(0.7);
      this.tweens.add({
        targets: this.comboText,
        scale: 1.2,
        duration: 160,
        ease: "Back.out",
        onComplete: () => {
          if (!this.comboText) return;
          this.tweens.add({
            targets: this.comboText,
            scale: 1,
            duration: 90,
          });
        },
      });
      return;
    }

    this.comboText = this.add
      .text(x, y, label, {
        fontFamily: FONT_DISPLAY,
        fontSize: "28px",
        color: css(color),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 5,
        letterSpacing: 2,
      })
      .setOrigin(0.5)
      .setDepth(43)
      .setScale(0.45)
      .setAlpha(0);
    this.tweens.add({
      targets: this.comboText,
      alpha: 1,
      scale: 1.18,
      duration: 200,
      ease: "Back.out",
      onComplete: () => {
        if (!this.comboText) return;
        this.tweens.add({
          targets: this.comboText,
          scale: 1,
          duration: 100,
        });
      },
    });
    // Hold then fade; later hits refresh via the active-text branch above
    this.time.delayedCall(1100, () => {
      if (!this.comboText || !this.comboText.active) return;
      const t = this.comboText;
      this.tweens.add({
        targets: t,
        alpha: 0,
        y: t.y - 18,
        duration: 280,
        onComplete: () => {
          t.destroy();
          if (this.comboText === t) this.comboText = undefined;
        },
      });
    });
  }

  /** Soft pulse ring on gem + edge vignette when a stone flies within GEM_HUM_PX. */
  private updateGemProximity(): void {
    if (this.ended || this.gemHp <= 0 || this.projectiles.length === 0) {
      this.clearGemHum();
      return;
    }
    const gx = this.built.gemBody.position.x;
    const gy = this.built.gemBody.position.y;
    let minDist = Infinity;
    for (const pr of this.projectiles) {
      // Only hum while a stone is still flying (not settled/sleeping off-screen)
      if (pr.body.isSleeping) continue;
      if (pr.body.position.y > PLAY.y + PLAY.h + 60) continue;
      const d = Math.hypot(pr.body.position.x - gx, pr.body.position.y - gy);
      if (d < minDist) minDist = d;
    }
    if (minDist > GEM_HUM_PX) {
      this.clearGemHum();
      return;
    }
    const strength = Phaser.Math.Clamp(1 - minDist / GEM_HUM_PX, 0, 1);
    // Ease toward target so the hum breathes instead of flickering
    this.gemHumStrength = this.gemHumStrength * 0.65 + strength * 0.35;
    this.drawGemHum(gx, gy, this.gemHumStrength);
  }

  private drawGemHum(gx: number, gy: number, strength: number): void {
    const pulse = 0.55 + 0.45 * Math.sin(this.time.now / 90);
    const ringR = 18 + strength * 28 + pulse * 4 * strength;
    const g = this.gemHumG;
    g.clear();
    g.lineStyle(3 + strength * 3, COLORS.gemGlow, 0.25 + strength * 0.45 * pulse);
    g.strokeCircle(gx, gy, ringR);
    g.lineStyle(1.5, COLORS.gemAmethyst, 0.2 + strength * 0.35 * pulse);
    g.strokeCircle(gx, gy, ringR * 0.72);
    g.fillStyle(COLORS.gemGlow, 0.04 + strength * 0.08 * pulse);
    g.fillCircle(gx, gy, ringR * 0.55);

    // Soft edge vignette: darken corners so attention snaps to the gem
    const v = this.vignetteG;
    v.clear();
    const a = 0.08 + strength * 0.22;
    v.fillStyle(COLORS.ink, a);
    // Four edge bands (cheap vignette without full-screen gradient texture)
    const band = 36 + strength * 28;
    v.fillRect(0, 0, VIEW.W, band);
    v.fillRect(0, VIEW.H - band, VIEW.W, band);
    v.fillRect(0, band, band, VIEW.H - band * 2);
    v.fillRect(VIEW.W - band, band, band, VIEW.H - band * 2);
    this.vignetteG.setAlpha(1);

    // Gem sprite micro-pulse for power fantasy
    if (this.built.gemSprite.visible) {
      const s = 1 + strength * 0.08 * pulse;
      this.built.gemSprite.setScale(s);
      this.built.gemGlow.setScale(s * 1.15);
      this.built.gemGlow.setAlpha(0.55 + strength * 0.35 * pulse);
    }
  }

  private clearGemHum(): void {
    const restoreGem = (): void => {
      if (!this.built?.gemSprite?.visible) return;
      this.built.gemSprite.setScale(1);
      this.built.gemGlow.setScale(1);
      this.built.gemGlow.setAlpha(0.22);
    };
    if (this.gemHumStrength < 0.02) {
      this.gemHumG.clear();
      this.vignetteG.clear();
      this.vignetteG.setAlpha(0);
      this.gemHumStrength = 0;
      restoreGem();
      return;
    }
    // Decay out smoothly
    this.gemHumStrength *= 0.82;
    if (this.gemHumStrength < 0.02) {
      this.gemHumStrength = 0;
      this.gemHumG.clear();
      this.vignetteG.clear();
      this.vignetteG.setAlpha(0);
      restoreGem();
    } else if (this.built?.gemBody) {
      const gp = this.built.gemBody.position;
      this.drawGemHum(gp.x, gp.y, this.gemHumStrength);
    }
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

  private hitEntity(target: MatterJS.BodyType, other: MatterJS.BodyType, relSpeed: number): void {
    if (target.label === "gem") {
      const impulse = relSpeed * IMPULSE_SCALE;
      this.damageGem(impulse, relSpeed);
      return;
    }
    const ent = this.built.byMatterId.get(target.id);
    if (!ent) {
      // stone vs stone / bounds: light thud if hard enough
      if (target.label === "stone" && relSpeed > HITSTOP_THRESHOLD) {
        sfx.wallHit("generic", Math.min(1, relSpeed / 14));
      }
      return;
    }
    switch (ent.kind) {
      case "wall":
      case "bastion": {
        if (relSpeed > WALL_CHIP_SPEED) {
          this.chipPiece(ent, 1);
          this.registerComboHit(`${ent.kind}:${ent.body.id}`);
          sfx.wallHit(ent.kind === "bastion" ? "bastion" : "wall", Math.min(1, relSpeed / 14));
          if (relSpeed > HITSTOP_THRESHOLD) this.triggerHitStop(false);
        } else if (relSpeed > 3) {
          sfx.wallHit("generic", 0.3);
        }
        break;
      }
      case "flipper": {
        if (other.label === "stone" && this.time.now >= ent.cooldownUntil) {
          ent.cooldownUntil = this.time.now + FLIPPER_COOLDOWN_MS;
          this.matter.body.setAngularVelocity(ent.body, -0.36);
          sfx.wallHit("generic", 0.7);
          this.cameras.main.shake(90, 0.004);
          this.flipperHits += 1;
          this.registerComboHit(`flipper:${ent.body.id}`);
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
        if (relSpeed > 5 && other.label === "stone") {
          sfx.wallHit("generic", 0.35);
          // Dynamic clutter (ramps, planks, etc.) still counts toward combo
          this.registerComboHit(`piece:${ent.body.id}`);
        }
        break;
    }
  }

  private chipPiece(ent: PieceEntity, amount: number): void {
    ent.hp -= amount;
    if (ent.hp <= 0) {
      this.destroyPiece(ent);
      return;
    }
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
    this.tntExplosions += 1;
    this.registerComboHit(`tnt:${keg.body.id}`);
    const ex = keg.body.position.x;
    const ey = keg.body.position.y;

    sfx.boom();
    this.triggerHitStop(true);
    this.screenFlash(COLORS.tntRed, 0.35, 120);

    const gp = this.built.gemBody.position;
    const gd = Math.hypot(gp.x - ex, gp.y - ey);
    if (gd < TNT_RADIUS) this.damageGem(TNT_BLAST * (1 - gd / TNT_RADIUS), 12);

    for (const e of [...this.built.pieces]) {
      if (e === keg) continue;
      const d = Math.hypot(e.body.position.x - ex, e.body.position.y - ey);
      if (d >= TNT_RADIUS) continue;
      const falloff = 1 - d / TNT_RADIUS;
      if (e.kind === "tnt" && !e.exploded && !this.pendingExplosions.includes(e)) {
        this.pendingExplosions.push(e);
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

  private damageGem(impulse: number, _relSpeed = 8): void {
    if (this.ended || this.gemHp <= 0) return;
    const dmg = Phaser.Math.Clamp(Math.floor(impulse * 1.5), 0, 10);
    if (dmg <= 0) return;

    this.prevGemHp = this.gemHp;
    this.gemHp = Math.max(0, this.gemHp - dmg);
    this.gemHitThisShot = true;
    this.registerComboHit("gem");
    if (this.shotsUsed >= PROJECTILES_PER_RAID) {
      this.lastShotGemHit = true;
      if (!this.clutchStamped) {
        this.clutchStamped = true;
        showTitleStamp(this, "CLUTCH", COLORS.flagGold, { size: 56, holdMs: 520 });
      }
    }
    this.hpBar.update(this.gemHp, GEM_MAX_HP);

    const gx = this.built.gemBody.position.x;
    const gy = this.built.gemBody.position.y;

    sfx.gemCrack();
    this.floatDamageNumber(gx, gy, dmg);
    this.triggerHitStop(true);
    this.cameras.main.shake(120, 0.012 + Math.min(0.01, dmg * 0.001));

    this.built.gemSprite.setScale(1.2);
    this.tweens.add({ targets: this.built.gemSprite, scale: 1, duration: 140, ease: "Back.out" });
    this.emitDebris(gx, gy, COLORS.gemGlow);

    // threshold crossings at remaining HP 2, 1, 0
    for (const th of GEM_THRESHOLDS) {
      if (this.prevGemHp > th && this.gemHp <= th && !this.crossedThresholds.has(th)) {
        this.crossedThresholds.add(th);
        this.onGemThreshold(th, gx, gy);
      }
    }

    this.celebrateFirstGemHit();
    if (this.gemHp <= 0) this.shatterGem();
  }

  private onGemThreshold(hpLeft: number, x: number, y: number): void {
    if (hpLeft === 0) {
      this.screenFlash(COLORS.gemGlow, 0.55, 160);
      return;
    }
    if (hpLeft === 1) {
      this.screenFlash(COLORS.tntRed, 0.4, 110);
      this.floatCallout(x, y - 28, "CRITICAL!", COLORS.tntRed, 22);
    } else {
      this.screenFlash(COLORS.gemAmethyst, 0.32, 90);
      this.floatCallout(x, y - 28, "CRACKING!", COLORS.gemAmethyst, 20);
    }
  }

  private shatterGem(): void {
    const p = this.built.gemBody.position;
    this.built.gemSprite.setVisible(false);
    this.built.gemGlow.setVisible(false);
    sfx.gemShatter();

    // Bigger breach celebration: white flash, zoom punch, confetti, BREACHED stamp
    // (Phaser game-feel stack: flash + shake + multi-burst + dual stamps)
    this.screenFlash(0xffffff, 0.95, 100);
    this.screenFlash(COLORS.gemGlow, 0.45, 160);
    this.cameraZoomPunch(1.16, 100, 260);
    this.cameras.main.shake(340, 0.024);
    this.spawnConfettiBurst(p.x, p.y);
    this.spawnConfettiBurst(VIEW.W / 2, VIEW.H * 0.42);
    this.spawnConfettiBurst(VIEW.W * 0.25, VIEW.H * 0.35);
    this.spawnConfettiBurst(VIEW.W * 0.75, VIEW.H * 0.35);
    // Expanding gold ring at gem death
    const ring = this.add.circle(p.x, p.y, 10, COLORS.flagGold, 0).setDepth(42).setStrokeStyle(4, COLORS.flagGold, 0.95);
    this.tweens.add({
      targets: ring,
      scale: 12,
      alpha: 0,
      duration: 480,
      ease: "Cubic.easeOut",
      onComplete: () => ring.destroy(),
    });
    showTitleStamp(this, "BREACHED!", COLORS.tntRed, {
      size: 64,
      holdMs: 480,
      y: VIEW.H * 0.34,
    });

    // Meme stamps: CLEAN SWEEP on first-shot kill (stacks after BREACHED)
    if (this.shotsUsed === 1 && !this.cleanSweepStamped) {
      this.cleanSweepStamped = true;
      this.time.delayedCall(420, () => {
        if (!this.scene.isActive()) return;
        showTitleStamp(this, "CLEAN SWEEP", COLORS.gemGlow, { size: 44, holdMs: 500 });
      });
    }

    const burst = this.add.particles(p.x, p.y, "tex-spark", {
      speed: { min: 90, max: 280 },
      lifespan: 750,
      quantity: 40,
      scale: { start: 1.6, end: 0 },
      tint: [COLORS.gemGlow, COLORS.gemAmethyst, COLORS.flagGold, 0xffffff],
      emitting: false,
    });
    burst.setDepth(40);
    burst.explode(40);

    // Hold 400ms celebration beat, then end sequence
    this.time.delayedCall(400, () => this.endRaid(true));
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

  private updateProjectileTrails(): void {
    const gx = this.built.gemBody.position.x;
    const gy = this.built.gemBody.position.y;
    for (const pr of this.projectiles) {
      const x = pr.body.position.x;
      const y = pr.body.position.y;
      pr.sprite.setPosition(x, y);
      pr.sprite.setRotation(pr.body.angle);

      const dist = Math.hypot(x - gx, y - gy);
      if (dist < pr.minGemDist) pr.minGemDist = dist;

      // Stop gold spark trail once the stone settles or leaves the playfield
      if (pr.sparkEmitter?.active) {
        const outOfPlay = y > PLAY.y + PLAY.h + 60 || x < PLAY.x - 80 || x > PLAY.x + PLAY.w + 80;
        if (pr.body.isSleeping || outOfPlay) {
          const em = pr.sparkEmitter;
          em.stop();
          pr.sparkEmitter = undefined;
          this.time.delayedCall(420, () => {
            if (em.active) em.destroy();
          });
        }
      }

      pr.trailPts.push({ x, y });
      if (pr.trailPts.length > TRAIL_MAX) pr.trailPts.shift();

      const g = pr.trail;
      g.clear();
      const pts = pr.trailPts;
      const perfect = pr.perfectAngle;
      for (let i = 1; i < pts.length; i++) {
        const a = i / pts.length;
        const prev = pts[i - 1]!;
        const cur = pts[i]!;
        if (perfect) {
          // Brighter gold ribbon for perfect-angle shots
          g.lineStyle(3.5 + a * 6, 0xffe08a, 0.22 + a * 0.55);
          g.lineBetween(prev.x, prev.y, cur.x, cur.y);
          g.lineStyle(1.6 + a * 3.2, COLORS.flagGold, 0.35 + a * 0.6);
          g.lineBetween(prev.x, prev.y, cur.x, cur.y);
          g.fillStyle(0xffffff, 0.2 + a * 0.45);
          g.fillCircle(cur.x, cur.y, 2 + a * 2.8);
        } else {
          g.lineStyle(2 + a * 4, COLORS.flagGold, 0.15 + a * 0.55);
          g.lineBetween(prev.x, prev.y, cur.x, cur.y);
          g.fillStyle(COLORS.parchment, 0.1 + a * 0.35);
          g.fillCircle(cur.x, cur.y, 1.5 + a * 2);
        }
      }
    }
  }

  private scoreNearMisses(): void {
    for (const pr of this.projectiles) {
      if (pr.scoredNearMiss || this.gemHitThisShot || this.gemHp <= 0) continue;
      if (!pr.body.isSleeping && pr.body.position.y < PLAY.y + PLAY.h + 40) continue;
      // settled without gem hit
      if (pr.minGemDist <= NEAR_MISS_PX && pr.minGemDist > 8) {
        pr.scoredNearMiss = true;
        sfx.nearMiss();
        const soClose = pr.minGemDist <= PERFECT_PX + 6;
        const labelText = soClose ? "SO CLOSE!" : "NEAR MISS";
        const fx = Math.min(PLAY.x + PLAY.w - 40, Math.max(PLAY.x + 40, pr.body.position.x));
        const fy = Math.min(PLAY.y + PLAY.h - 40, Math.max(PLAY.y + 40, pr.body.position.y));
        this.floatCallout(fx, fy, labelText, COLORS.flagGold, soClose ? 32 : 26, {
          peakScale: soClose ? 1.4 : 1.25,
          holdMs: soClose ? 400 : 320,
          rise: 26,
        });
        // Brief camera nudge + gold spark sting so the miss reads as intentional juice
        this.cameraNudge(soClose ? 8 : 5, soClose ? 110 : 90);
        this.cameras.main.shake(soClose ? 100 : 70, soClose ? 0.006 : 0.004);
        this.emitGoldSparkPop(fx, fy - 10, soClose ? 16 : 10);
      }
    }
  }

  // ---------- main loop ----------

  override update(time: number): void {
    if (this.ended) return;
    const elapsed = time - this.createTime;
    updatePortcullis(this.built, elapsed);
    syncKeepSprites(this.built);
    this.updateProjectileTrails();
    this.processExplosions();
    this.updateGemProximity();

    // Trajectory ghost dots + power meter refresh every frame while stretching
    if (this.aiming) {
      this.drawAim(this.loadedStone.x, this.loadedStone.y);
    }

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
    this.scoreNearMisses();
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
    this.time.timeScale = 1;
    this.cameras.main.setZoom(1);
    this.clearGemHum();
    this.gemHumStrength = 0;
    this.gemHumG.clear();
    this.vignetteG.clear();
    this.vignetteG.setAlpha(0);
    sfx.stopStretch();
    const rec = this.recorder.finish();
    const summary: RaidResultSummary = {
      breached,
      gemHpEnd: Math.max(0, Math.round(this.gemHp)),
      shotsUsed: this.shotsUsed,
      loot: 0,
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

    // HUMILIATED: 3 shots, zero gem damage
    if (!breached && this.gemHp >= GEM_MAX_HP && this.shotsUsed >= PROJECTILES_PER_RAID && !this.humiliatedStamped) {
      this.humiliatedStamped = true;
      showTitleStamp(this, "HUMILIATED", COLORS.tntRed, { size: 48, holdMs: 700 });
    }

    const replay: Replay = {
      v: 1,
      keepId: this.keep.id,
      attacker: store.profile.username,
      attackerIsAi: false,
      seed: this.keep.layout.seed,
      layout: this.keep.layout,
      shots: rec.shots,
      frames: rec.frames,
      gemHp: rec.gemHp,
      result: finalResult,
    };
    store.pendingReplay = { replay, keep: this.keep };

    const highlight: RaidHighlightInput = {
      breached,
      shotsUsed: this.shotsUsed,
      gemHpEnd: Math.max(0, Math.round(this.gemHp)),
      gemMaxHp: GEM_MAX_HP,
      attacker: store.profile.username,
      defender: this.keep.owner,
      defenderIsAi: this.keep.isAi,
      ratingDelta,
      tntExplosions: this.tntExplosions,
      flipperHits: this.flipperHits,
      lastShotGemHit: this.lastShotGemHit,
    };

    // Persist for Home power-fantasy chip (LAST RAID + rating delta)
    store.setLastRaid({
      breached,
      defender: this.keep.owner,
      defenderIsAi: this.keep.isAi,
      ratingDelta,
      loot,
      shotsUsed: this.shotsUsed,
      ts: Date.now(),
    });

    // Full-screen HIGHLIGHT CARD for 2.5s, then existing CTAs
    this.showHighlightCard(highlight, loot, () => {
      this.showOutcome(breached, loot, ratingDelta, highlight);
    });
  }

  /**
   * Viral highlight recap: verdict, names, one-liner, confetti on breach,
   * COPY BRAG. Holds ~2.5s then hands off to loot/CTA outcome.
   */
  private showHighlightCard(input: RaidHighlightInput, loot: number, then: () => void): void {
    const layer = this.add.container(0, 0).setDepth(60).setAlpha(0);
    const dim = this.add.graphics();
    dim.fillStyle(COLORS.ink, 0.82);
    dim.fillRect(0, 0, VIEW.W, VIEW.H);
    layer.add(dim);

    // Card plate (taller for stars / coaching tip reward layer)
    const cardW = 320;
    const cardH = 400;
    const cx = VIEW.W / 2;
    const cy = VIEW.H * 0.46;
    const plate = this.add.graphics();
    plate.fillStyle(COLORS.woodFrameLo, 1);
    plate.fillRoundedRect(cx - cardW / 2 + 4, cy - cardH / 2 + 6, cardW, cardH, 16);
    plate.fillStyle(COLORS.parchment, 1);
    plate.fillRoundedRect(cx - cardW / 2, cy - cardH / 2, cardW, cardH, 16);
    plate.lineStyle(3, input.breached ? COLORS.gemGlow : COLORS.flagGold, 0.95);
    plate.strokeRoundedRect(cx - cardW / 2, cy - cardH / 2, cardW, cardH, 16);
    layer.add(plate);

    const tag = this.add
      .text(cx, cy - cardH / 2 + 28, "HIGHLIGHT", {
        fontFamily: FONT_DISPLAY,
        fontSize: "12px",
        color: css(COLORS.woodFrame),
        letterSpacing: 4,
      })
      .setOrigin(0.5);
    layer.add(tag);

    const verdictLabel = input.breached ? "BREACHED" : "HELD THE LINE";
    const verdict = this.add
      .text(cx, cy - 88, verdictLabel, {
        fontFamily: FONT_DISPLAY,
        fontSize: input.breached ? "36px" : "28px",
        color: css(input.breached ? COLORS.tntRed : COLORS.boardFelt),
        fontStyle: "bold",
        letterSpacing: 2,
      })
      .setOrigin(0.5)
      .setScale(0.55);
    layer.add(verdict);

    const atk = input.attacker.startsWith("u/") ? input.attacker : `u/${input.attacker}`;
    const def = input.defenderIsAi ? input.defender : input.defender.startsWith("u/") ? input.defender : `u/${input.defender}`;
    const vs = this.add
      .text(cx, cy - 36, `${atk}  vs  ${def}`, {
        fontFamily: FONT_BODY,
        fontSize: "15px",
        color: css(COLORS.ink),
        align: "center",
      })
      .setOrigin(0.5);
    layer.add(vs);

    const oneLiner = generateRaidOneLiner(input);
    const line = this.add
      .text(cx, cy + 18, oneLiner, {
        fontFamily: FONT_BODY,
        fontSize: "16px",
        color: css(COLORS.ink),
        align: "center",
        wordWrap: { width: cardW - 40 },
      })
      .setOrigin(0.5);
    layer.add(line);

    const sign = input.ratingDelta >= 0 ? "+" : "";
    const stars = raidStars({
      breached: input.breached,
      gemHpEnd: input.gemHpEnd,
      gemMaxHp: input.gemMaxHp,
      shotsUsed: input.shotsUsed,
    });
    const pts = raidPoints({
      breached: input.breached,
      gemHpEnd: input.gemHpEnd,
      gemMaxHp: input.gemMaxHp,
      loot,
      ratingDelta: input.ratingDelta,
      stars,
    });
    markMission("scout");
    if (input.breached) markMission("breach");
    if (!input.defenderIsAi) markMission("revenge");
    const tip = coachingTip({
      breached: input.breached,
      gemHpEnd: input.gemHpEnd,
      gemMaxHp: input.gemMaxHp,
    });
    const starsLabel = this.add
      .text(cx, cy + 58, `${starGlyphs(stars)}   ${pts} PTS`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "18px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
      })
      .setOrigin(0.5);
    layer.add(starsLabel);
    const tipLabel = this.add
      .text(cx, cy + 86, tip, {
        fontFamily: FONT_BODY,
        fontSize: "12px",
        color: css(COLORS.woodFrame),
        align: "center",
        wordWrap: { width: cardW - 36 },
      })
      .setOrigin(0.5);
    layer.add(tipLabel);

    const meta = this.add
      .text(cx, cy + 112, `+${loot} Stone  ·  rating ${sign}${input.ratingDelta}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "13px",
        color: css(COLORS.woodFrame),
      })
      .setOrigin(0.5);
    layer.add(meta);

    const bragText = buildBragCopy(input);
    const copyBtn = button(
      this,
      cx,
      cy + cardH / 2 - 44,
      "POST BRAG",
      () => {
        void shareToFeedOrClipboard(bragText, (t) => api.share(t));
      },
      {
        w: 200,
        h: 44,
        fill: COLORS.flagGold,
        size: 16,
      }
    );
    layer.add(copyBtn);

    this.tweens.add({ targets: layer, alpha: 1, duration: 280, ease: "Sine.easeOut" });
    this.tweens.add({
      targets: verdict,
      scale: 1.08,
      duration: 360,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({ targets: verdict, scale: 1, duration: 140 });
      },
    });

    // Confetti on any real progress, not only full breach
    if (input.breached || stars >= 2) {
      this.spawnConfettiBurst(cx, cy - 100);
      this.time.delayedCall(400, () => this.spawnConfettiBurst(cx - 40, cy - 40));
      this.time.delayedCall(650, () => this.spawnConfettiBurst(cx + 50, cy - 60));
    } else if (stars >= 1) {
      this.spawnConfettiBurst(cx, cy - 60);
    }

    // Hold highlight 2.5s then fade to outcome CTAs (COPY BRAG still works until destroy)
    this.time.delayedCall(2500, () => {
      this.tweens.add({
        targets: layer,
        alpha: 0,
        duration: 220,
        onComplete: () => {
          layer.destroy(true);
          then();
        },
      });
    });
  }

  private flyLootCoins(count: number, fromX: number, fromY: number): void {
    const n = Math.min(12, Math.max(4, count > 0 ? Math.ceil(count / 3) : 5));
    const tx = this.lootHudTarget.x;
    const ty = this.lootHudTarget.y;
    for (let i = 0; i < n; i++) {
      const coin = this.add
        .image(fromX + Phaser.Math.Between(-30, 30), fromY + Phaser.Math.Between(-20, 20), "tex-stone")
        .setDepth(48)
        .setScale(0.9)
        .setTint(COLORS.flagGold);
      const delay = i * 55;
      this.tweens.add({
        targets: coin,
        x: tx,
        y: ty,
        scale: 0.45,
        duration: 480,
        delay,
        ease: "Cubic.easeIn",
        onStart: () => {
          if (i % 2 === 0) sfx.coin();
        },
        onComplete: () => {
          coin.destroy();
          if (i === n - 1) {
            this.cameras.main.shake(40, 0.003);
          }
        },
      });
      this.tweens.add({
        targets: coin,
        angle: Phaser.Math.Between(-180, 180),
        duration: 480,
        delay,
      });
    }
  }

  private showOutcome(
    breached: boolean,
    loot: number,
    ratingDelta: number,
    highlight?: RaidHighlightInput
  ): void {
    // Stop raid aiming so CTAs receive the next tap (was eating BUILD YOUR KEEP).
    this.canAim = false;
    this.aiming = false;
    this.input.off("pointerdown", this.onPointerDown, this);
    this.input.off("pointermove", this.onPointerMove, this);
    this.input.off("pointerup", this.onPointerUp, this);

    const overlay = this.add.graphics().setDepth(80);
    overlay.fillStyle(COLORS.ink, 0.78);
    overlay.fillRect(0, 0, VIEW.W, VIEW.H);
    overlay.setInteractive(
      new Phaser.Geom.Rectangle(0, 0, VIEW.W, VIEW.H),
      Phaser.Geom.Rectangle.Contains
    );

    const stars = raidStars({
      breached,
      gemHpEnd: highlight?.gemHpEnd ?? (breached ? 0 : GEM_MAX_HP),
      gemMaxHp: GEM_MAX_HP,
      shotsUsed: highlight?.shotsUsed ?? this.shotsUsed,
    });
    const pts = raidPoints({
      breached,
      gemHpEnd: highlight?.gemHpEnd ?? (breached ? 0 : GEM_MAX_HP),
      gemMaxHp: GEM_MAX_HP,
      loot,
      ratingDelta,
      stars,
    });

    if (breached || stars >= 2) {
      this.spawnConfettiBurst(VIEW.W / 2, VIEW.H * 0.28);
      this.time.delayedCall(180, () => this.spawnConfettiBurst(VIEW.W / 2 - 40, VIEW.H * 0.34));
    } else if (stars >= 1) {
      this.spawnConfettiBurst(VIEW.W / 2, VIEW.H * 0.32);
    }

    const headline = this.firstSession
      ? breached
        ? "KEEP BREACHED!"
        : "HOLD THE LINE!"
      : breached
        ? "BREACHED!"
        : "HELD";
    this.add
      .text(VIEW.W / 2, VIEW.H * 0.18, headline, {
        fontFamily: FONT_DISPLAY,
        fontSize: this.firstSession ? "32px" : "36px",
        color: css(breached ? COLORS.gemGlow : COLORS.parchmentLo),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 5,
      })
      .setOrigin(0.5)
      .setDepth(90);

    this.flyLootCoins(loot > 0 ? loot : 6, VIEW.W / 2, VIEW.H * 0.3);

    this.add
      .text(VIEW.W / 2, VIEW.H * 0.3, `${starGlyphs(stars)}   ${pts} PTS`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "20px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 3,
      })
      .setOrigin(0.5)
      .setDepth(90);

    this.add
      .text(VIEW.W / 2, VIEW.H * 0.36, `+${loot} Stone`, {
        fontFamily: FONT_BODY,
        fontSize: "20px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(90);

    const sign = ratingDelta >= 0 ? "+" : "";
    const ratingLabel =
      ratingDelta === 0 && !breached
        ? "PRACTICE  ·  rating unchanged"
        : `RATING ${sign}${ratingDelta}`;
    this.add
      .text(VIEW.W / 2, VIEW.H * 0.42, ratingLabel, {
        fontFamily: FONT_DISPLAY,
        fontSize: "18px",
        color: css(ratingDelta > 0 ? COLORS.flagGold : ratingDelta < 0 ? COLORS.tntRed : COLORS.parchmentLo),
        fontStyle: "bold",
        stroke: css(COLORS.ink),
        strokeThickness: 3,
      })
      .setOrigin(0.5)
      .setDepth(90);
    if (ratingDelta > 0) sfx.ratingUp();

    const goBuildKeep = (): void => {
      try {
        this.scene.start("KeepEditor", { guided: true });
      } catch (err) {
        console.error("[Raid] KeepEditor start failed:", err);
        toast("Could not open keep builder. Try HOME.");
        this.scene.start("Home");
      }
    };

    const goRaidAgain = async (first: boolean): Promise<void> => {
      try {
        const target = await api.matchmake();
        store.raidTarget = target.keep;
        this.scene.start("Raid", { keep: target.keep, firstSession: first });
      } catch (err) {
        console.error("[Raid] rematch failed:", err);
        toast("No targets available. Heading home.");
        this.scene.start("Home");
      }
    };

    if (highlight) {
      const brag = buildBragCopy(highlight);
      button(
        this,
        VIEW.W / 2,
        VIEW.H * 0.5,
        "POST BRAG",
        () => {
          void shareToFeedOrClipboard(brag, (t) => api.share(t));
        },
        { w: 220, h: 44, fill: COLORS.flagGold, size: 15 }
      ).setDepth(91);
    }

    // Always offer build if no keep yet (multiplayer entry), not only firstSession.
    if (this.firstSession || !store.profile.hasKeep) {
      button(this, VIEW.W / 2, VIEW.H * 0.6, "BUILD YOUR KEEP", goBuildKeep, {
        icon: "tex-sword",
        w: 280,
        h: 56,
        fill: COLORS.flagGold,
        size: 18,
        subtitle: "So friends can raid YOU",
      }).setDepth(92);
      label(
        this,
        VIEW.W / 2,
        VIEW.H * 0.6 + 52,
        "Multiplayer starts when your keep is live.",
        13,
        COLORS.parchmentLo
      )
        .setDepth(91)
        .setWordWrapWidth(300);
      button(
        this,
        VIEW.W / 2,
        VIEW.H * 0.78,
        "RAID AGAIN",
        () => void goRaidAgain(true),
        { w: 220, h: 48, fill: COLORS.parchmentLo, size: 15 }
      ).setDepth(91);
    } else {
      button(this, VIEW.W / 2, VIEW.H * 0.56, "RAID AGAIN", () => void goRaidAgain(false), {
        w: 240,
        h: 50,
        fill: COLORS.flagGold,
      }).setDepth(91);
      button(
        this,
        VIEW.W / 2,
        VIEW.H * 0.66,
        "FORTIFY KEEP",
        () => this.scene.start("KeepEditor", { guided: false }),
        { w: 220, h: 46, fill: COLORS.parchmentLo }
      ).setDepth(91);
      button(this, VIEW.W / 2, VIEW.H * 0.76, "WATCH REPLAY", () => this.scene.start("Replay", { fromRaid: true }), {
        w: 200,
        h: 42,
        fill: COLORS.woodFrameHi,
        textColor: COLORS.parchment,
        size: 14,
      }).setDepth(91);
      button(this, VIEW.W / 2, VIEW.H * 0.86, "HOME", () => this.scene.start("Home"), {
        w: 180,
        h: 40,
        fill: COLORS.woodFrame,
        textColor: COLORS.parchment,
        size: 14,
      }).setDepth(91);
    }
  }
}
