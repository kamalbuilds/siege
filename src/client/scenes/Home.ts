/**
 * HomeScene (spec §2.2): King of Thieves addiction surface.
 * Two big verbs (RAID / BUILD·FORTIFY), giant NIGHT REPORT when raided,
 * last-raid highlight + rating ghost comparison, one-thumb CTAs, idle dust.
 * Not a "main menu" — reached after the first raid or from report / leaderboard.
 */
import * as Phaser from "phaser";
import { paintBackground, title, label, button, toast, COLORS, css, FONT_BODY, FONT_DISPLAY } from "../lib/ui";
import { VIEW, PLAY, HUD_Y, HUD_H } from "../lib/geom";
import { buildKeepSprites } from "../lib/keep";
import { store, type RevengeTarget } from "../lib/store";
import { api } from "../lib/net";
import { formatUser } from "../lib/viral";
import { SIEGE_MISSIONS, loadMissionProgress } from "../../shared/rewards";

/** Min one-thumb tap size (iOS HIG / Android). */
const TAP_MIN = 44;

export class Home extends Phaser.Scene {
  private friendRaidOverlay: HTMLDivElement | null = null;

  constructor() {
    super("Home");
  }

  create(): void {
    paintBackground(this);
    title(this, "SIEGE");
    this.spawnIdleDust();
    this.drawHeroStats();
    this.drawLastRaidOrGhost();
    this.drawNightRatingBanner();
    this.drawMostWanted();
    this.drawButtons();
    this.drawDailyMissions();
    this.loadPreview();
    // Snapshot after paint so next session can trend against this one
    store.snapshotRating();
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.closeFriendRaidForm());
  }

  /** Today's levels strip: scout / breach / fortify / revenge. */
  private drawDailyMissions(): void {
    const progress = loadMissionProgress();
    const y = HUD_Y + 200;
    label(this, VIEW.W / 2, y - 14, "TODAY'S LEVELS", 11, COLORS.woodFrame);
    let x = 28;
    for (const m of SIEGE_MISSIONS) {
      const done = progress[m.id];
      const chip = this.add
        .text(x, y, `${done ? "✓" : "○"} ${m.label}`, {
          fontFamily: FONT_BODY,
          fontSize: "11px",
          color: css(done ? COLORS.boardFeltHi : COLORS.parchmentLo),
          backgroundColor: done ? "#2a4a35" : "#3a2a22",
          padding: { x: 6, y: 4 },
        })
        .setDepth(20);
      x += chip.width + 8;
      if (x > VIEW.W - 20) break;
    }
  }

  /** Subtle parchment dust / grit floating over the felt (atmosphere only). */
  private spawnIdleDust(): void {
    if (!this.textures.exists("tex-particle")) return;
    const zone = new Phaser.Geom.Rectangle(PLAY.x + 8, PLAY.y + 20, PLAY.w - 16, PLAY.h - 40);
    const dust = this.add.particles(0, 0, "tex-particle", {
      x: { min: zone.x, max: zone.x + zone.width },
      y: { min: zone.y, max: zone.y + zone.height },
      lifespan: { min: 2800, max: 5200 },
      speedY: { min: -12, max: -4 },
      speedX: { min: -6, max: 6 },
      scale: { start: 0.55, end: 0.15 },
      alpha: { start: 0.22, end: 0 },
      rotate: { min: 0, max: 180 },
      frequency: 180,
      quantity: 1,
      blendMode: "NORMAL",
      tint: [COLORS.parchmentLo, COLORS.stoneGrey, COLORS.flagGold],
    });
    dust.setDepth(2);
  }

  /**
   * Power fantasy in 3 seconds: last raid verdict chip, else rating ghost
   * comparison vs previous session (was X → now Y).
   */
  private drawLastRaidOrGhost(): void {
    const last = store.lastRaid;
    const trend = store.ratingTrend();
    const y = PLAY.y + 96;

    if (last && Date.now() - last.ts < 1000 * 60 * 60 * 48) {
      // Fresh enough last raid (48h)
      const def = formatUser(last.defender, last.defenderIsAi);
      const short = def.length > 14 ? `${def.slice(0, 13)}…` : def;
      const sign = last.ratingDelta >= 0 ? "+" : "";
      const verdict = last.breached ? "BREACHED" : "HELD";
      const line = `LAST RAID  ${verdict}  ${short}  ${sign}${last.ratingDelta}`;
      const color = last.breached ? COLORS.flagGold : COLORS.parchmentLo;
      this.drawRecapChip(y, line, color, last.breached ? COLORS.flagGold : COLORS.stoneGrey);
      return;
    }

    if (trend !== 0 && store.lastSessionRating != null) {
      const sign = trend > 0 ? "+" : "";
      const color = trend > 0 ? COLORS.boardFeltHi : COLORS.tntRed;
      const line = `RATING  ${store.lastSessionRating} → ${store.profile.rating}  (${sign}${trend})`;
      this.drawRecapChip(y, line, color, color);
      return;
    }

    // Idle hook when nothing to show
    this.add
      .text(VIEW.W / 2, y, "Two thumbs. Raid keeps. Fortify yours.", {
        fontFamily: FONT_BODY,
        fontSize: "13px",
        color: css(COLORS.parchmentLo),
      })
      .setOrigin(0.5)
      .setDepth(5)
      .setAlpha(0.85);
  }

  private drawRecapChip(y: number, line: string, textColor: number, border: number): void {
    const w = Math.min(320, PLAY.w - 20);
    const h = 34;
    const g = this.add.graphics().setDepth(12);
    g.fillStyle(COLORS.ink, 0.72);
    g.fillRoundedRect(VIEW.W / 2 - w / 2, y - h / 2, w, h, 9);
    g.lineStyle(1.5, border, 0.85);
    g.strokeRoundedRect(VIEW.W / 2 - w / 2, y - h / 2, w, h, 9);

    const txt = this.add
      .text(VIEW.W / 2, y, line, {
        fontFamily: FONT_DISPLAY,
        fontSize: "12px",
        color: css(textColor),
        fontStyle: "bold",
        letterSpacing: 0.5,
      })
      .setOrigin(0.5)
      .setDepth(13)
      .setAlpha(0)
      .setScale(0.9);

    this.tweens.add({ targets: txt, alpha: 1, scale: 1, duration: 280, ease: "Back.out" });
  }

  /** One-shot overnight rating delta banner (after a night of raids). */
  private drawNightRatingBanner(): void {
    const armed = store.consumeNightRatingBanner() || store.profile.unreadRaids > 0;
    if (!armed) return;
    const trend = store.ratingTrend();
    if (trend === 0) return;

    const sign = trend > 0 ? "+" : "";
    const color = trend > 0 ? COLORS.boardFeltHi : COLORS.tntRed;
    // Sit under recap chip / overnight strip
    const y = PLAY.y + 132;
    const g = this.add.graphics().setDepth(12);
    g.fillStyle(COLORS.ink, 0.88);
    g.fillRoundedRect(VIEW.W / 2 - 140, y - 16, 280, 32, 10);
    g.lineStyle(2, color, 0.9);
    g.strokeRoundedRect(VIEW.W / 2 - 140, y - 16, 280, 32, 10);

    const txt = this.add
      .text(VIEW.W / 2, y, `OVERNIGHT RATING ${sign}${trend}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "13px",
        color: css(color),
        fontStyle: "bold",
        letterSpacing: 1,
      })
      .setOrigin(0.5)
      .setDepth(13)
      .setAlpha(0)
      .setScale(0.85);

    this.tweens.add({ targets: txt, alpha: 1, scale: 1, duration: 320, ease: "Back.out" });
    this.tweens.add({
      targets: [g, txt],
      alpha: 0,
      delay: 3200,
      duration: 400,
      onComplete: () => {
        g.destroy();
        txt.destroy();
      },
    });
  }

  /**
   * Horizontal Most Wanted chips from night-report revenge cache.
   * Tap → revenge matchmake when keepId known, else band matchmake.
   */
  private drawMostWanted(): void {
    const wanted = store.mostWanted(3);
    if (wanted.length === 0) return;

    // Park strip just above HUD so keep diorama stays centered
    const stripY = HUD_Y - 72;
    this.add
      .text(PLAY.x + 16, stripY - 16, "MOST WANTED", {
        fontFamily: FONT_DISPLAY,
        fontSize: "11px",
        color: css(COLORS.flagGold),
        letterSpacing: 2,
      })
      .setDepth(8);

    const chipW = Math.min(108, (PLAY.w - 24) / wanted.length - 6);
    const totalW = wanted.length * chipW + (wanted.length - 1) * 8;
    let x = VIEW.W / 2 - totalW / 2 + chipW / 2;

    for (const t of wanted) {
      this.drawWantedChip(x, stripY + 16, chipW, t);
      x += chipW + 8;
    }
  }

  private drawWantedChip(x: number, y: number, w: number, t: RevengeTarget): void {
    const h = Math.max(TAP_MIN + 8, 52);
    const c = this.add.container(x, y).setDepth(9);
    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.75);
    g.fillRoundedRect(-w / 2, -h / 2, w, h, 8);
    g.lineStyle(1.5, t.breached ? COLORS.tntRed : COLORS.flagGold, 0.9);
    g.strokeRoundedRect(-w / 2, -h / 2, w, h, 8);
    c.add(g);

    const name = formatUser(t.username, t.isAi);
    const short = name.length > 12 ? `${name.slice(0, 11)}…` : name;
    const nameTxt = this.add
      .text(0, -10, short, {
        fontFamily: FONT_BODY,
        fontSize: "11px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
      })
      .setOrigin(0.5);
    c.add(nameTxt);

    const tag = this.add
      .text(0, 10, t.breached ? "THEY BREACHED YOU" : "RAID THEM", {
        fontFamily: FONT_DISPLAY,
        fontSize: "8px",
        color: css(t.breached ? COLORS.tntRed : COLORS.flagGold),
        letterSpacing: 0.5,
      })
      .setOrigin(0.5);
    c.add(tag);

    c.setSize(w, h);
    c.setInteractive(new Phaser.Geom.Rectangle(-w / 2, -h / 2, w, h), Phaser.Geom.Rectangle.Contains);
    c.on("pointerover", () => this.tweens.add({ targets: c, scale: 1.06, duration: 80 }));
    c.on("pointerout", () => this.tweens.add({ targets: c, scale: 1, duration: 80 }));
    c.on("pointerup", () => {
      void this.startRevengeRaid(t);
    });
  }

  private async startRevengeRaid(t: RevengeTarget): Promise<void> {
    if (store.profile.shotsLeft <= 0) {
      toast("No shots left today. Come back tomorrow.");
      return;
    }
    try {
      const target = t.keepId
        ? await api.matchmake({ revengeTargetKeepId: t.keepId })
        : await api.matchmake();
      store.raidTarget = target.keep;
      this.scene.start("Raid", { keep: target.keep, isRevenge: Boolean(t.keepId) });
    } catch (err) {
      console.error("[Home] revenge matchmake failed:", err);
      // Degrade: try plain matchmake if targeted revenge failed
      try {
        const fallback = await api.matchmake();
        store.raidTarget = fallback.keep;
        this.scene.start("Raid", { keep: fallback.keep });
        toast(`Hunting ${formatUser(t.username, t.isAi)}… random target loaded.`);
      } catch (err2) {
        console.error("[Home] fallback matchmake failed:", err2);
        toast("No raid targets available. Try again shortly.");
      }
    }
  }

  /** Big shots-left + rating with trend arrow + stone. */
  private drawHeroStats(): void {
    const p = store.profile;
    const trend = store.ratingTrend();

    // Stats parchment band
    const g = this.add.graphics().setDepth(4);
    g.fillStyle(COLORS.ink, 0.55);
    g.fillRoundedRect(PLAY.x + 8, PLAY.y + 10, PLAY.w - 16, 72, 10);
    g.lineStyle(1.5, COLORS.flagGold, 0.35);
    g.strokeRoundedRect(PLAY.x + 8, PLAY.y + 10, PLAY.w - 16, 72, 10);

    // Rating + trend + ghost of prior session
    const trendArrow = trend > 0 ? "▲" : trend < 0 ? "▼" : "●";
    const trendColor = trend > 0 ? COLORS.boardFeltHi : trend < 0 ? COLORS.tntRed : COLORS.parchmentLo;
    this.add
      .text(PLAY.x + 24, PLAY.y + 26, `Rating ${p.rating}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "16px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
      })
      .setDepth(5);

    const arrow = this.add
      .text(PLAY.x + 24 + 118, PLAY.y + 26, trendArrow, {
        fontFamily: FONT_DISPLAY,
        fontSize: "15px",
        color: css(trendColor),
        fontStyle: "bold",
      })
      .setDepth(5);
    if (trend !== 0) {
      this.tweens.add({
        targets: arrow,
        y: PLAY.y + 26 + (trend > 0 ? -3 : 3),
        duration: 480,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      this.add
        .text(PLAY.x + 24 + 138, PLAY.y + 28, `${trend > 0 ? "+" : ""}${trend}`, {
          fontFamily: FONT_BODY,
          fontSize: "13px",
          color: css(trendColor),
        })
        .setDepth(5);
    }

    // Ghost prior rating (comparison)
    if (store.lastSessionRating != null && store.lastSessionRating !== p.rating) {
      this.add
        .text(PLAY.x + 24, PLAY.y + 48, `was ${store.lastSessionRating}`, {
          fontFamily: FONT_BODY,
          fontSize: "11px",
          color: css(COLORS.parchmentLo),
        })
        .setDepth(5)
        .setAlpha(0.75);
    } else {
      this.add
        .text(PLAY.x + 24, PLAY.y + 52, `Stone ${p.stone}`, {
          fontFamily: FONT_BODY,
          fontSize: "13px",
          color: css(COLORS.parchmentLo),
        })
        .setDepth(5);
    }

    // Rank chip
    if (p.rank > 0) {
      this.add
        .text(PLAY.x + PLAY.w - 24, PLAY.y + 26, `#${p.rank}`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "15px",
          color: css(COLORS.flagGold),
          fontStyle: "bold",
        })
        .setOrigin(1, 0)
        .setDepth(5);
    }

    // BIG shots left — urgency color when low
    const shots = p.shotsLeft;
    const urgency = shots <= 1 ? COLORS.tntRed : shots <= 2 ? COLORS.flagGold : COLORS.parchment;
    const shotsNum = this.add
      .text(PLAY.x + PLAY.w - 24, PLAY.y + 50, `${shots}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "28px",
        color: css(urgency),
        fontStyle: "bold",
      })
      .setOrigin(1, 0.5)
      .setDepth(5);
    this.add
      .text(PLAY.x + PLAY.w - 24 - shotsNum.width - 6, PLAY.y + 52, "shots left", {
        fontFamily: FONT_BODY,
        fontSize: "11px",
        color: css(COLORS.parchmentLo),
      })
      .setOrigin(1, 0.5)
      .setDepth(5);

    if (shots <= 2 && shots > 0) {
      this.tweens.add({
        targets: shotsNum,
        scale: 1.1,
        duration: 400,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    } else if (shots === 0) {
      this.add
        .text(VIEW.W / 2, PLAY.y + 118, "No shots left today. Fortify, then return.", {
          fontFamily: FONT_BODY,
          fontSize: "12px",
          color: css(COLORS.tntRed),
        })
        .setOrigin(0.5)
        .setDepth(5);
    }
  }

  private async loadPreview(): Promise<void> {
    try {
      const mine = await api.getMyKeep();
      if (!mine.keep) {
        label(this, VIEW.W / 2, PLAY.y + PLAY.h * 0.48, "No keep yet. Fortify to defend your gem.", 15, COLORS.parchment)
          .setWordWrapWidth(280)
          .setAlign("center");
        this.drawAmbientGem();
        return;
      }
      store.profile.hasKeep = true;
      const sk = buildKeepSprites(this, mine.keep.layout);
      this.tweens.add({
        targets: sk.gemGlow,
        alpha: 0.55,
        scale: 1.15,
        duration: 1100,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      const parallaxLayers: Phaser.GameObjects.GameObject[] = [
        sk.gemSprite,
        sk.gemGlow,
        ...sk.pieces.map((p) => p.sprite),
      ];
      const bases = parallaxLayers.map((obj) => {
        const img = obj as Phaser.GameObjects.Image | Phaser.GameObjects.Arc;
        return { obj: img, x: img.x, y: img.y };
      });
      this.input.on("pointermove", (pointer: Phaser.Input.Pointer) => {
        const dx = (pointer.x - VIEW.W / 2) / VIEW.W;
        const dy = (pointer.y - VIEW.H / 2) / VIEW.H;
        for (let i = 0; i < bases.length; i++) {
          const b = bases[i]!;
          const depth = i < 2 ? -6 : 4;
          b.obj.setPosition(b.x + dx * depth, b.y + dy * depth * 0.6);
        }
      });
    } catch (err) {
      console.error("[Home] preview load failed:", err);
      this.drawAmbientGem();
    }
  }

  private drawAmbientGem(): void {
    const cx = VIEW.W / 2;
    const cy = PLAY.y + PLAY.h * 0.46;
    const glow = this.add.circle(cx, cy, 34, COLORS.gemGlow, 0.2).setDepth(3);
    const gem = this.add.image(cx, cy, "tex-gem").setDepth(4).setScale(1.2);
    this.tweens.add({
      targets: glow,
      alpha: 0.45,
      scale: 1.3,
      duration: 1200,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    this.tweens.add({
      targets: gem,
      y: cy - 6,
      duration: 1400,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * CTA hierarchy (King of Thieves):
   * 1) If someone raided you overnight → giant NIGHT REPORT first
   * 2) Two primary verbs: RAID A KEEP + BUILD / FORTIFY (icons + subtitles)
   * 3) Quiet RANKS tertiary
   * All targets ≥ 44px for one-thumb mobile.
   */
  private drawButtons(): void {
    const unread = store.profile.unreadRaids;
    const shotsLeft = store.profile.shotsLeft;
    const hasKeep = store.profile.hasKeep;
    void HUD_H;

    const raidLabel = shotsLeft > 0 ? "RAID A KEEP" : "RAID (0 LEFT)";
    const fortifyLabel = hasKeep ? "BUILD / FORTIFY" : "BUILD YOUR KEEP";
    const goRaid = () => void this.startRaid();
    const goFortify = () => this.scene.start("KeepEditor", { guided: !hasKeep });
    const goRanks = () => this.scene.start("Leaderboard");
    const goNight = () => this.scene.start("NightReport");

    if (unread > 0) {
      // Giant "someone raided you" CTA — primary, full width, pulse
      const nightY = HUD_Y + 40;
      const firstRaider = store.profile.lastRaiders?.[0];
      const firstName = firstRaider
        ? formatUser(firstRaider.attacker, firstRaider.attackerIsAi)
        : null;
      let nightSub: string;
      if (firstName && unread === 1) {
        nightSub = `${firstName} raided your keep`;
      } else if (firstName && unread > 1) {
        nightSub = `${firstName} + ${unread - 1} more overnight`;
      } else if (unread === 1) {
        nightSub = "Someone raided your keep";
      } else {
        nightSub = `${unread} raiders hit you overnight`;
      }
      const nightBtn = button(
        this,
        VIEW.W / 2,
        nightY,
        unread === 1 ? "NIGHT REPORT" : `NIGHT REPORT · ${unread}`,
        goNight,
        {
          w: 320,
          h: 58,
          fill: COLORS.tntRed,
          textColor: COLORS.parchment,
          icon: "tex-sword",
          size: 18,
          subtitle: nightSub,
          subtitleColor: COLORS.parchment,
        }
      );
      this.tweens.add({
        targets: nightBtn,
        scale: 1.05,
        duration: 480,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });

      // Dual verbs under night CTA (side-by-side, still ≥44h)
      const dualY = HUD_Y + 108;
      button(this, VIEW.W / 2 - 80, dualY, shotsLeft > 0 ? "RAID" : "RAID 0", goRaid, {
        w: 148,
        h: 48,
        fill: shotsLeft > 0 ? COLORS.flagGold : COLORS.stoneGrey,
        icon: "tex-sword",
        size: 15,
        subtitle: "Steal gems",
      });
      button(this, VIEW.W / 2 + 80, dualY, hasKeep ? "FORTIFY" : "BUILD", goFortify, {
        w: 148,
        h: 48,
        fill: COLORS.parchmentLo,
        icon: this.textures.exists("tex-shield") ? "tex-shield" : "tex-bastion",
        size: 15,
        subtitle: "Trap raiders",
      });

      // Quiet ranks
      button(this, VIEW.W / 2, HUD_Y + 164, "RANKS", goRanks, {
        w: 120,
        h: 40,
        fill: COLORS.woodFrameHi,
        textColor: COLORS.parchment,
        size: 13,
      });
      return;
    }

    // Default addiction surface: two stacked primary verbs
    const raidBtn = button(this, VIEW.W / 2, HUD_Y + 36, raidLabel, goRaid, {
      w: 320,
      h: 58,
      fill: shotsLeft > 0 ? COLORS.flagGold : COLORS.stoneGrey,
      icon: "tex-sword",
      size: 18,
      subtitle: "Steal gems from rivals",
    });
    if (shotsLeft > 0) {
      this.tweens.add({
        targets: raidBtn,
        scale: 1.04,
        duration: 860,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }

    button(this, VIEW.W / 2, HUD_Y + 104, fortifyLabel, goFortify, {
      w: 320,
      h: 58,
      fill: COLORS.parchmentLo,
      icon: this.textures.exists("tex-shield") ? "tex-shield" : "tex-bastion",
      size: 18,
      subtitle: hasKeep ? "Trap raiders overnight" : "Place walls. Hide the gem.",
    });

    // Friend raid (critic: challenge by username)
    button(this, VIEW.W / 2, HUD_Y + 162, "RAID A FRIEND", () => void this.startFriendRaid(), {
      w: 200,
      h: 40,
      fill: COLORS.ink,
      textColor: COLORS.flagGold,
      size: 13,
      subtitle: "u/username",
    });

    // Tertiary: ranks (left) + quiet night report (right)
    button(this, VIEW.W / 2 - 80, HUD_Y + 210, "RANKS", goRanks, {
      w: 148,
      h: 40,
      fill: COLORS.woodFrameHi,
      textColor: COLORS.parchment,
      size: 14,
    });
    button(this, VIEW.W / 2 + 80, HUD_Y + 210, "NIGHT REPORT", goNight, {
      w: 148,
      h: 40,
      fill: COLORS.stoneShadow,
      textColor: COLORS.parchment,
      size: 13,
    });
  }

  private async startRaid(): Promise<void> {
    if (store.profile.shotsLeft <= 0) {
      toast("No shots left today. Come back tomorrow.");
      return;
    }
    try {
      const target = await api.matchmake();
      store.raidTarget = target.keep;
      this.scene.start("Raid", { keep: target.keep });
    } catch (err) {
      console.error("[Home] matchmake failed:", err);
      toast("No raid targets available. Try again shortly.");
    }
  }

  /** Open in-game friend raid form (no window.prompt; Reddit webview hostile). */
  private startFriendRaid(): void {
    if (store.profile.shotsLeft <= 0) {
      toast("No shots left today. Come back tomorrow.");
      return;
    }
    this.showFriendRaidForm();
  }

  private closeFriendRaidForm(): void {
    if (this.friendRaidOverlay) {
      this.friendRaidOverlay.remove();
      this.friendRaidOverlay = null;
    }
  }

  /** Wood/parchment DOM overlay: username + RAID. Calls matchmake({ challengeUsername }). */
  private showFriendRaidForm(): void {
    this.closeFriendRaidForm();
    if (typeof document === "undefined") return;

    const host = document.getElementById("game-root") ?? document.body;
    const overlay = document.createElement("div");
    overlay.className = "siege-friend-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Raid a friend");
    overlay.innerHTML = `
      <form class="siege-friend-card" data-friend-raid-form>
        <h2 class="siege-friend-title">RAID A FRIEND</h2>
        <p class="siege-friend-sub">Enter their Reddit username</p>
        <div class="siege-friend-row">
          <span class="siege-friend-prefix">u/</span>
          <input
            class="siege-friend-input"
            name="friend"
            type="text"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            maxlength="32"
            placeholder="username"
            aria-label="Reddit username"
          />
        </div>
        <div class="siege-friend-actions">
          <button type="button" class="siege-friend-cancel" data-cancel>CANCEL</button>
          <button type="submit" class="siege-friend-raid" data-raid>RAID</button>
        </div>
        <p class="siege-friend-status" data-status hidden></p>
      </form>
    `;

    const form = overlay.querySelector<HTMLFormElement>("[data-friend-raid-form]");
    const input = overlay.querySelector<HTMLInputElement>("input[name=friend]");
    const status = overlay.querySelector<HTMLElement>("[data-status]");
    const raidBtn = overlay.querySelector<HTMLButtonElement>("[data-raid]");
    const cancelBtn = overlay.querySelector<HTMLButtonElement>("[data-cancel]");

    const setStatus = (msg: string, ok = false) => {
      if (!status) return;
      status.hidden = !msg;
      status.textContent = msg;
      status.dataset.ok = ok ? "1" : "0";
    };

    cancelBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      this.closeFriendRaidForm();
    });

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.closeFriendRaidForm();
    });

    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = (input?.value ?? "").trim().replace(/^u\//i, "");
      if (!name) {
        setStatus("Enter a Reddit username.");
        input?.focus();
        return;
      }
      if (!/^[A-Za-z0-9_-]{2,32}$/.test(name)) {
        setStatus("That does not look like a Reddit username.");
        return;
      }
      void this.submitFriendRaid(name, {
        setStatus,
        setBusy: (busy) => {
          if (raidBtn) raidBtn.disabled = busy;
          if (input) input.disabled = busy;
        },
      });
    });

    host.appendChild(overlay);
    this.friendRaidOverlay = overlay;
    // Focus after paint so mobile keyboard can open
    this.time.delayedCall(40, () => input?.focus());
  }

  private async submitFriendRaid(
    name: string,
    ui: { setStatus: (msg: string, ok?: boolean) => void; setBusy: (busy: boolean) => void }
  ): Promise<void> {
    ui.setBusy(true);
    ui.setStatus("Finding their keep…", true);
    try {
      const target = await api.matchmake({ challengeUsername: name });
      store.raidTarget = target.keep;
      this.closeFriendRaidForm();
      this.scene.start("Raid", {
        keep: target.keep,
        defenderCrest: target.crest,
      });
      toast(`Raiding u/${name}'s keep.`);
    } catch (err) {
      console.error("[Home] friend raid failed:", err);
      const msg = err instanceof Error ? err.message : "";
      ui.setBusy(false);
      if (msg.includes("FRIEND_NO_KEEP")) {
        ui.setStatus(`u/${name} has no keep yet. Send them a dare.`);
      } else if (msg.includes("SELF_RAID")) {
        ui.setStatus("You cannot raid yourself.");
      } else if (msg.includes("ALREADY_RAIDED")) {
        ui.setStatus("You already raided them today.");
      } else if (msg.includes("TARGET_SHIELDED")) {
        ui.setStatus(`u/${name}'s keep is shielded right now.`);
      } else {
        ui.setStatus(`Could not find u/${name}'s keep.`);
      }
    }
  }
}
