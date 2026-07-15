/**
 * NightReportScene (spec §1.2/§2.2): the retention engine and HOOK product.
 * Theater flow: letterbox title → per-raid card → WATCH clip → NEXT RAID beat
 * → final summary with bouncing PATCH / REVENGE. Zero raids still teases the
 * AI keep-lords so the surface is never a sad empty screen.
 */
import * as Phaser from "phaser";
import type { InboxEntry, Replay } from "../../shared/types";
import { ReplayPlayer } from "../lib/replayPlayer";
import { paintBackground, button, toast, COLORS, css, FONT_DISPLAY, FONT_BODY } from "../lib/ui";
import { VIEW, PLAY } from "../lib/geom";
import { store } from "../lib/store";
import { api } from "../lib/net";
import { buildGotRaidedCopy, copyToClipboard } from "../lib/viral";

type Clip = { replay: Replay; entry: InboxEntry };

const LETTERBOX_H = 52;
const INTERSTITIAL_MS = 720;

export class NightReport extends Phaser.Scene {
  private clips: Clip[] = [];
  private index = 0;
  private player: ReplayPlayer | undefined;
  private playing = false;
  private cardLayer: Phaser.GameObjects.Container | undefined;
  private ctaLayer: Phaser.GameObjects.Container | undefined;
  private clipCounter: Phaser.GameObjects.Text | undefined;
  private interstitial: Phaser.GameObjects.Container | undefined;
  private summaryRaids = 0;
  private summaryBreaches = 0;

  constructor() {
    super("NightReport");
  }

  init(): void {
    this.clips = [];
    this.index = 0;
    this.player = undefined;
    this.playing = false;
    this.cardLayer = undefined;
    this.ctaLayer = undefined;
    this.clipCounter = undefined;
    this.interstitial = undefined;
    this.summaryRaids = 0;
    this.summaryBreaches = 0;
  }

  create(): void {
    paintBackground(this);
    this.playLetterboxEntrance();
    this.loadReport();
  }

  /** Letterbox bars + "WHILE YOU WERE GONE" title fade-in. */
  private playLetterboxEntrance(): void {
    const top = this.add.graphics().setDepth(60).setAlpha(0);
    top.fillStyle(COLORS.ink, 0.94);
    top.fillRect(0, 0, VIEW.W, LETTERBOX_H);
    // gold hairline under top bar
    top.lineStyle(2, COLORS.flagGold, 0.75);
    top.lineBetween(18, LETTERBOX_H - 1, VIEW.W - 18, LETTERBOX_H - 1);

    const bot = this.add.graphics().setDepth(60).setAlpha(0);
    bot.fillStyle(COLORS.ink, 0.94);
    bot.fillRect(0, VIEW.H - LETTERBOX_H, VIEW.W, LETTERBOX_H);
    bot.lineStyle(2, COLORS.flagGold, 0.55);
    bot.lineBetween(18, VIEW.H - LETTERBOX_H + 1, VIEW.W - 18, VIEW.H - LETTERBOX_H + 1);

    this.tweens.add({ targets: [top, bot], alpha: 1, duration: 480, ease: "Sine.easeOut" });

    const headline = this.add
      .text(VIEW.W / 2, LETTERBOX_H / 2, "WHILE YOU WERE GONE", {
        fontFamily: FONT_DISPLAY,
        fontSize: "17px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
        letterSpacing: 3,
      })
      .setOrigin(0.5)
      .setDepth(61)
      .setAlpha(0)
      .setScale(0.92);
    this.tweens.add({
      targets: headline,
      alpha: 1,
      scale: 1,
      duration: 560,
      delay: 160,
      ease: "Back.out",
    });

    // Soften letterbox after the entrance beat so the keep stays visible
    this.time.delayedCall(1600, () => {
      this.tweens.add({
        targets: [top, bot],
        alpha: 0.62,
        duration: 400,
      });
    });
  }

  private async loadReport(): Promise<void> {
    let raids = 0;
    let breaches = 0;
    try {
      const report = await api.nightReport();
      raids = report.raids;
      breaches = report.breaches;
      store.nightReportPending = false;
      store.profile.unreadRaids = 0;
      for (const e of report.entries) {
        const rep = report.replays[e.replayId];
        // Each replay carries its own raid-time layout snapshot; ReplayPlayer
        // renders from replay.layout, so no current-keep fetch is needed.
        if (rep) this.clips.push({ replay: rep, entry: e });
      }
      // Cache revenge targets for Home Most Wanted strip (local store only)
      store.mergeRevengeFromInbox(report.entries);
    } catch (err) {
      console.error("[NightReport] load failed:", err);
      toast("Could not load your night report.");
    }

    this.summaryRaids = raids;
    this.summaryBreaches = breaches;

    if (this.clips.length === 0) {
      this.showGhostLordTeaser(raids, breaches);
      return;
    }

    // Brief opening subtitle, then first raid card
    const subY = LETTERBOX_H + 28;
    const sub = this.add
      .text(VIEW.W / 2, subY, `${raids} raid${raids === 1 ? "" : "s"} overnight`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "15px",
        color: css(COLORS.ink),
      })
      .setOrigin(0.5)
      .setDepth(5)
      .setAlpha(0);
    this.tweens.add({ targets: sub, alpha: 1, duration: 320, delay: 200 });

    this.time.delayedCall(700, () => {
      this.tweens.add({
        targets: sub,
        alpha: 0,
        duration: 220,
        onComplete: () => {
          sub.destroy();
          this.showRaidCard(0);
        },
      });
    });
  }

  /** Zero raids still fun: AI keep-lords are scouting your walls tonight. */
  private showGhostLordTeaser(_raids: number, _breaches: number): void {
    const cx = VIEW.W / 2;
    const cy = VIEW.H * 0.42;

    // Soft torch/fog wash over the felt
    const fog = this.add.graphics().setDepth(4).setAlpha(0);
    fog.fillStyle(COLORS.ink, 0.35);
    fog.fillRect(PLAY.x, PLAY.y, PLAY.w, PLAY.h);
    this.tweens.add({ targets: fog, alpha: 1, duration: 500 });

    // Floating "ghost" gem pulse
    const ghostGlow = this.add
      .circle(cx, cy - 36, 38, COLORS.gemGlow, 0.18)
      .setDepth(6)
      .setAlpha(0);
    const ghostGem = this.add
      .image(cx, cy - 36, "tex-gem")
      .setDepth(7)
      .setAlpha(0)
      .setScale(1.15);
    // AI badge if present
    let aiBadge: Phaser.GameObjects.Image | undefined;
    if (this.textures.exists("tex-badge-ai")) {
      aiBadge = this.add
        .image(cx + 28, cy - 58, "tex-badge-ai")
        .setDisplaySize(22, 22)
        .setDepth(8)
        .setAlpha(0);
    }

    this.tweens.add({ targets: [ghostGlow, ghostGem, aiBadge].filter(Boolean), alpha: 1, duration: 480, delay: 180 });
    this.tweens.add({
      targets: ghostGlow,
      scale: 1.35,
      alpha: 0.35,
      duration: 1100,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    this.tweens.add({
      targets: ghostGem,
      y: cy - 44,
      duration: 1400,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

    const title = this.add
      .text(cx, cy + 28, "QUIET NIGHT", {
        fontFamily: FONT_DISPLAY,
        fontSize: "26px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(8)
      .setAlpha(0);
    const tease = this.add
      .text(cx, cy + 64, "The AI keep-lords are scouting...", {
        fontFamily: FONT_BODY,
        fontSize: "15px",
        color: css(COLORS.parchment),
      })
      .setOrigin(0.5)
      .setDepth(8)
      .setAlpha(0);
    const sub = this.add
      .text(cx, cy + 90, "Your walls held. Come back after dark.", {
        fontFamily: FONT_BODY,
        fontSize: "13px",
        color: css(COLORS.parchmentLo),
      })
      .setOrigin(0.5)
      .setDepth(8)
      .setAlpha(0);

    this.tweens.add({ targets: [title, tease, sub], alpha: 1, duration: 420, delay: 280 });

    const raidBtn = button(this, cx, VIEW.H * 0.72, "RAID A KEEP", () => this.goRaid(), {
      icon: "tex-sword",
      w: 240,
    });
    raidBtn.setAlpha(0);
    this.tweens.add({ targets: raidBtn, alpha: 1, duration: 360, delay: 420 });
    this.tweens.add({
      targets: raidBtn,
      scale: 1.05,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: 500,
    });

    button(this, cx, VIEW.H * 0.82, "HOME", () => this.scene.start("Home"), {
      w: 200,
      fill: COLORS.parchmentLo,
    });
  }

  /** Dramatic per-raid card: attacker, BREACHED/HELD, WATCH. */
  private showRaidCard(i: number): void {
    this.index = i;
    this.clearPlayLayers();
    const clip = this.clips[i];
    if (!clip) {
      this.showFinalSummary();
      return;
    }

    const entry = clip.entry;
    const breached = entry.breached;
    const c = this.add.container(0, 0).setDepth(40).setAlpha(0);
    this.cardLayer = c;

    // Dim felt
    const dim = this.add.graphics();
    dim.fillStyle(COLORS.ink, 0.55);
    dim.fillRect(0, LETTERBOX_H + 8, VIEW.W, VIEW.H - LETTERBOX_H * 2 - 16);
    c.add(dim);

    // Parchment card
    const cardW = 300;
    const cardH = 280;
    const cardX = VIEW.W / 2;
    const cardY = VIEW.H * 0.46;
    const card = this.add.graphics();
    card.fillStyle(COLORS.woodFrameLo, 1);
    card.fillRoundedRect(cardX - cardW / 2 + 3, cardY - cardH / 2 + 5, cardW, cardH, 14);
    card.fillStyle(COLORS.parchment, 1);
    card.fillRoundedRect(cardX - cardW / 2, cardY - cardH / 2, cardW, cardH, 14);
    card.lineStyle(3, breached ? COLORS.tntRed : COLORS.flagGold, 0.95);
    card.strokeRoundedRect(cardX - cardW / 2, cardY - cardH / 2, cardW, cardH, 14);
    c.add(card);

    const raidNum = this.add
      .text(cardX, cardY - cardH / 2 + 28, `RAID ${i + 1} OF ${this.clips.length}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "12px",
        color: css(COLORS.woodFrame),
        letterSpacing: 2,
      })
      .setOrigin(0.5);
    c.add(raidNum);

    // Attacker line
    const whoLabel = this.add
      .text(cardX, cardY - 62, "ATTACKED BY", {
        fontFamily: FONT_BODY,
        fontSize: "12px",
        color: css(COLORS.ink),
      })
      .setOrigin(0.5)
      .setAlpha(0.7);
    c.add(whoLabel);

    const attackerName = entry.attackerIsAi ? entry.attacker : `u/${entry.attacker}`;
    const who = this.add
      .text(cardX, cardY - 34, attackerName, {
        fontFamily: FONT_DISPLAY,
        fontSize: "22px",
        color: css(COLORS.ink),
        fontStyle: "bold",
      })
      .setOrigin(0.5);
    c.add(who);

    if (entry.attackerIsAi && this.textures.exists("tex-badge-ai")) {
      const badge = this.add.image(cardX, cardY - 4, "tex-badge-ai").setDisplaySize(20, 20);
      c.add(badge);
      const tag = this.add
        .text(cardX, cardY + 18, "AI KEEP-LORD", {
          fontFamily: FONT_BODY,
          fontSize: "11px",
          color: css(COLORS.flagGold),
        })
        .setOrigin(0.5);
      c.add(tag);
    }

    // Verdict banner with color drama
    const verdictY = cardY + 58;
    const bannerW = 210;
    const bannerH = 44;
    const banner = this.add.graphics();
    banner.fillStyle(breached ? COLORS.tntRed : COLORS.boardFelt, 1);
    banner.fillRoundedRect(cardX - bannerW / 2, verdictY - bannerH / 2, bannerW, bannerH, 10);
    banner.lineStyle(2, breached ? COLORS.parchment : COLORS.flagGold, 0.9);
    banner.strokeRoundedRect(cardX - bannerW / 2, verdictY - bannerH / 2, bannerW, bannerH, 10);
    c.add(banner);

    const verdict = this.add
      .text(cardX, verdictY, breached ? "BREACHED" : "HELD", {
        fontFamily: FONT_DISPLAY,
        fontSize: "24px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
        letterSpacing: 3,
      })
      .setOrigin(0.5)
      .setScale(0.7);
    c.add(verdict);

    if (entry.loot > 0) {
      const loot = this.add
        .text(cardX, verdictY + 36, `−${entry.loot} Stone taken`, {
          fontFamily: FONT_BODY,
          fontSize: "13px",
          color: css(COLORS.tntRed),
        })
        .setOrigin(0.5);
      c.add(loot);
    }

    // WATCH button
    const watch = button(this, cardX, cardY + cardH / 2 - 36, "WATCH", () => this.playClip(i), {
      w: 180,
      icon: "tex-sword",
      fill: breached ? COLORS.tntRed : COLORS.flagGold,
      textColor: breached ? COLORS.parchment : COLORS.ink,
    });
    c.add(watch);

    this.tweens.add({ targets: c, alpha: 1, duration: 320, ease: "Sine.easeOut" });
    this.tweens.add({
      targets: verdict,
      scale: 1.08,
      duration: 320,
      ease: "Back.out",
      onComplete: () => {
        this.tweens.add({
          targets: verdict,
          scale: 1,
          duration: 180,
        });
      },
    });
    // Soft pulse on the banner for breaches
    if (breached) {
      this.tweens.add({
        targets: banner,
        alpha: { from: 0.85, to: 1 },
        duration: 420,
        yoyo: true,
        repeat: 2,
      });
    }
  }

  private playClip(i: number): void {
    this.index = i;
    this.clearPlayLayers();
    const clip = this.clips[i];
    if (!clip) return;

    this.player?.destroy();
    this.player = new ReplayPlayer(this, clip.replay);
    this.playing = true;

    this.clipCounter?.destroy();
    this.clipCounter = this.add
      .text(VIEW.W / 2, LETTERBOX_H + 18, `Raid ${i + 1} of ${this.clips.length}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "12px",
        color: css(COLORS.parchmentLo),
      })
      .setOrigin(0.5)
      .setDepth(50);
  }

  /** 720ms "NEXT RAID..." interstitial between clips. */
  private showNextInterstitial(then: () => void): void {
    this.interstitial?.destroy();
    const c = this.add.container(0, 0).setDepth(55);
    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.82);
    g.fillRect(0, 0, VIEW.W, VIEW.H);
    c.add(g);
    const t = this.add
      .text(VIEW.W / 2, VIEW.H / 2, "NEXT RAID...", {
        fontFamily: FONT_DISPLAY,
        fontSize: "30px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
        letterSpacing: 4,
      })
      .setOrigin(0.5)
      .setAlpha(0)
      .setScale(0.8);
    c.add(t);
    this.interstitial = c;
    this.tweens.add({ targets: t, alpha: 1, scale: 1, duration: 200, ease: "Back.out" });
    this.time.delayedCall(INTERSTITIAL_MS, () => {
      this.tweens.add({
        targets: c,
        alpha: 0,
        duration: 140,
        onComplete: () => {
          c.destroy();
          this.interstitial = undefined;
          then();
        },
      });
    });
  }

  override update(_time: number, delta: number): void {
    if (!this.player || !this.playing) return;
    if (this.player.update(delta)) {
      this.playing = false;
      this.onClipEnded();
    }
  }

  private onClipEnded(): void {
    // Brief BREACHED/HELD stamp + share CTA, then advance
    if (!this.player) return;
    const clip = this.clips[this.index];
    const breached = this.player.breached;
    const stamp = this.add
      .text(VIEW.W / 2, VIEW.H * 0.4, breached ? "BREACHED" : "HELD", {
        fontFamily: FONT_DISPLAY,
        fontSize: "40px",
        color: css(breached ? COLORS.tntRed : COLORS.flagGold),
        fontStyle: "bold",
        letterSpacing: 4,
      })
      .setOrigin(0.5)
      .setDepth(52)
      .setScale(0.55)
      .setAlpha(0);

    // Color wash
    const wash = this.add.graphics().setDepth(51).setAlpha(0);
    wash.fillStyle(breached ? COLORS.tntRed : COLORS.boardFelt, 0.28);
    wash.fillRect(0, 0, VIEW.W, VIEW.H);

    this.tweens.add({ targets: wash, alpha: 1, duration: 180, yoyo: true, hold: 900 });
    this.tweens.add({
      targets: stamp,
      alpha: 1,
      scale: 1.05,
      duration: 260,
      ease: "Back.out",
    });

    // Viral: COPY "I GOT RAIDED" naming attacker + breach/held
    const shareText = clip
      ? buildGotRaidedCopy({
          attacker: clip.entry.attacker,
          attackerIsAi: clip.entry.attackerIsAi,
          breached: clip.entry.breached,
          loot: clip.entry.loot,
        })
      : "I GOT RAIDED in SIEGE. Play SIEGE.";

    const shareBtn = button(
      this,
      VIEW.W / 2,
      VIEW.H * 0.56,
      'COPY "I GOT RAIDED"',
      () => {
        void copyToClipboard(shareText, "Copied. Paste your raid story in a comment.");
      },
      {
        w: 260,
        h: 42,
        fill: COLORS.parchment,
        size: 13,
      }
    );
    shareBtn.setDepth(53);

    this.time.delayedCall(1600, () => {
      stamp.destroy();
      wash.destroy();
      shareBtn.destroy(true);
      this.player?.destroy();
      this.player = undefined;
      this.clipCounter?.destroy();
      this.clipCounter = undefined;

      const next = this.index + 1;
      if (next >= this.clips.length) {
        this.showFinalSummary();
        return;
      }
      this.showNextInterstitial(() => this.showRaidCard(next));
    });
  }

  /** After all clips: "X raids · Y breaches" + dual bouncing PATCH / REVENGE. */
  private showFinalSummary(): void {
    this.clearPlayLayers();
    this.player?.destroy();
    this.player = undefined;

    const c = this.add.container(0, 0).setDepth(42).setAlpha(0);
    this.ctaLayer = c;

    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.72);
    g.fillRect(0, VIEW.H * 0.28, VIEW.W, VIEW.H * 0.72);
    c.add(g);

    // Parchment strip for the tally
    const strip = this.add.graphics();
    strip.fillStyle(COLORS.parchment, 0.95);
    strip.fillRoundedRect(VIEW.W / 2 - 140, VIEW.H * 0.34, 280, 88, 12);
    strip.lineStyle(2, COLORS.flagGold, 0.9);
    strip.strokeRoundedRect(VIEW.W / 2 - 140, VIEW.H * 0.34, 280, 88, 12);
    c.add(strip);

    const done = this.add
      .text(VIEW.W / 2, VIEW.H * 0.36 + 22, "NIGHT COMPLETE", {
        fontFamily: FONT_DISPLAY,
        fontSize: "13px",
        color: css(COLORS.woodFrame),
        letterSpacing: 3,
      })
      .setOrigin(0.5);
    c.add(done);

    const tally = this.add
      .text(
        VIEW.W / 2,
        VIEW.H * 0.36 + 54,
        `${this.summaryRaids} raid${this.summaryRaids === 1 ? "" : "s"}  ·  ${this.summaryBreaches} breach${this.summaryBreaches === 1 ? "" : "es"}`,
        {
          fontFamily: FONT_DISPLAY,
          fontSize: "18px",
          color: css(COLORS.ink),
          fontStyle: "bold",
        }
      )
      .setOrigin(0.5);
    c.add(tally);

    const prompt = this.add
      .text(VIEW.W / 2, VIEW.H * 0.52, this.summaryBreaches > 0 ? "Patch the holes. Or get even." : "Walls held. Strike first.", {
        fontFamily: FONT_BODY,
        fontSize: "14px",
        color: css(COLORS.parchment),
      })
      .setOrigin(0.5);
    c.add(prompt);

    const patch = button(this, VIEW.W / 2, VIEW.H * 0.64, "PATCH KEEP", () => this.scene.start("KeepEditor", { guided: false }), {
      w: 240,
      icon: "tex-sword",
    });
    const revenge = button(this, VIEW.W / 2, VIEW.H * 0.76, "REVENGE", () => this.goRaid(), {
      w: 240,
      fill: COLORS.tntRed,
      textColor: COLORS.parchment,
    });
    c.add([patch, revenge]);

    // Bounce both CTAs — the hook that sends you back into the loop
    this.tweens.add({
      targets: patch,
      scale: 1.07,
      duration: 520,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
    this.tweens.add({
      targets: revenge,
      scale: 1.07,
      duration: 520,
      delay: 260,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

    const home = button(this, VIEW.W / 2, VIEW.H * 0.88, "HOME", () => this.scene.start("Home"), {
      w: 160,
      h: 36,
      fill: COLORS.parchmentLo,
      size: 14,
    });
    c.add(home);

    this.tweens.add({ targets: c, alpha: 1, duration: 360, ease: "Sine.easeOut" });
  }

  private clearPlayLayers(): void {
    this.cardLayer?.destroy();
    this.cardLayer = undefined;
    this.ctaLayer?.destroy();
    this.ctaLayer = undefined;
    this.interstitial?.destroy();
    this.interstitial = undefined;
    this.clipCounter?.destroy();
    this.clipCounter = undefined;
  }

  private async goRaid(): Promise<void> {
    // Prefer first Most Wanted with a keep id (revenge exception), else band matchmake.
    const wanted = store.mostWanted(1)[0];
    try {
      const target =
        wanted?.keepId != null
          ? await api.matchmake({ revengeTargetKeepId: wanted.keepId })
          : await api.matchmake();
      store.raidTarget = target.keep;
      this.scene.start("Raid", { keep: target.keep, isRevenge: Boolean(wanted?.keepId) });
    } catch (err) {
      console.error("[NightReport] matchmake failed:", err);
      try {
        const fallback = await api.matchmake();
        store.raidTarget = fallback.keep;
        this.scene.start("Raid", { keep: fallback.keep });
      } catch (err2) {
        console.error("[NightReport] fallback matchmake failed:", err2);
        toast("No targets available right now.");
      }
    }
  }
}
