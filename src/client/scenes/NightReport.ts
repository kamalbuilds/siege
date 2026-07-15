/**
 * NightReportScene (spec §1.2/§2.2): the retention engine. Auto-plays queued
 * replays of raids on YOUR keep, each ending with PATCH / REVENGE CTAs. The
 * GET marks the batch read server-side so there's a fresh reason to return.
 */
import * as Phaser from "phaser";
import type { Replay } from "../../shared/types";
import { ReplayPlayer } from "../lib/replayPlayer";
import { paintBackground, label, button, toast, COLORS, css, FONT_DISPLAY } from "../lib/ui";
import { VIEW } from "../lib/geom";
import { store } from "../lib/store";
import { api } from "../lib/net";

type Clip = { replay: Replay };

const LETTERBOX_H = 52;
const INTERSTITIAL_MS = 400;

export class NightReport extends Phaser.Scene {
  private clips: Clip[] = [];
  private index = 0;
  private player: ReplayPlayer | undefined;
  private playing = false;
  private ctaLayer: Phaser.GameObjects.Container | undefined;
  private clipCounter: Phaser.GameObjects.Text | undefined;
  private interstitial: Phaser.GameObjects.Container | undefined;

  constructor() {
    super("NightReport");
  }

  init(): void {
    this.clips = [];
    this.index = 0;
    this.player = undefined;
    this.playing = false;
    this.ctaLayer = undefined;
    this.clipCounter = undefined;
    this.interstitial = undefined;
  }

  create(): void {
    paintBackground(this);
    this.playLetterboxEntrance();
    this.loadReport();
  }

  /** Letterbox bars + "WHILE YOU WERE GONE" title fade-in. */
  private playLetterboxEntrance(): void {
    const top = this.add.graphics().setDepth(60).setAlpha(0);
    top.fillStyle(COLORS.ink, 0.92);
    top.fillRect(0, 0, VIEW.W, LETTERBOX_H);
    const bot = this.add.graphics().setDepth(60).setAlpha(0);
    bot.fillStyle(COLORS.ink, 0.92);
    bot.fillRect(0, VIEW.H - LETTERBOX_H, VIEW.W, LETTERBOX_H);

    this.tweens.add({ targets: [top, bot], alpha: 1, duration: 480, ease: "Sine.easeOut" });

    const headline = this.add
      .text(VIEW.W / 2, LETTERBOX_H / 2, "WHILE YOU WERE GONE", {
        fontFamily: FONT_DISPLAY,
        fontSize: "18px",
        color: css(COLORS.parchment),
        fontStyle: "bold",
        letterSpacing: 2,
      })
      .setOrigin(0.5)
      .setDepth(61)
      .setAlpha(0);
    this.tweens.add({ targets: headline, alpha: 1, duration: 520, delay: 180, ease: "Sine.easeOut" });

    // Soften letterbox after the entrance beat so the keep stays visible
    this.time.delayedCall(1600, () => {
      this.tweens.add({
        targets: [top, bot],
        alpha: 0.55,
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
        if (rep) this.clips.push({ replay: rep });
      }
    } catch (err) {
      console.error("[NightReport] load failed:", err);
      toast("Could not load your night report.");
    }

    // Subtitle + pulsing breach badge when anything got through
    const subY = LETTERBOX_H + 22;
    const sub = this.add
      .text(VIEW.W / 2, subY, `${raids} raids overnight`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "15px",
        color: css(COLORS.ink),
      })
      .setOrigin(0.5)
      .setDepth(5);

    if (breaches > 0) {
      const badge = this.add
        .text(VIEW.W / 2, subY + 26, `${breaches} BREACH${breaches === 1 ? "" : "ES"}`, {
          fontFamily: FONT_DISPLAY,
          fontSize: "16px",
          color: css(COLORS.parchment),
          fontStyle: "bold",
          backgroundColor: css(COLORS.tntRed),
          padding: { x: 12, y: 4 },
        })
        .setOrigin(0.5)
        .setDepth(6)
        .setScale(0.9);
      this.tweens.add({
        targets: badge,
        scale: 1.08,
        duration: 420,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
      // subtle red glow pulse via alpha on a backing rect
      const glow = this.add.graphics().setDepth(5);
      glow.fillStyle(COLORS.tntRed, 0.22);
      glow.fillRoundedRect(VIEW.W / 2 - 70, subY + 12, 140, 28, 8);
      this.tweens.add({
        targets: glow,
        alpha: { from: 0.35, to: 1 },
        duration: 420,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    } else {
      this.add
        .text(VIEW.W / 2, subY + 22, "0 breaches · keep held", {
          fontFamily: FONT_DISPLAY,
          fontSize: "13px",
          color: css(COLORS.parchmentLo),
        })
        .setOrigin(0.5)
        .setDepth(5);
    }
    void sub;

    if (this.clips.length === 0) {
      label(this, VIEW.W / 2, VIEW.H * 0.45, "Your keep held. Nothing to patch.", 16, COLORS.parchment);
      button(this, VIEW.W / 2, VIEW.H * 0.6, "RAID SOMEONE", () => this.goRaid(), { icon: "tex-sword", w: 230 });
      button(this, VIEW.W / 2, VIEW.H * 0.72, "HOME", () => this.scene.start("Home"), { w: 230, fill: COLORS.parchmentLo });
      return;
    }
    this.startClip(0);
  }

  private startClip(i: number): void {
    this.index = i;
    this.ctaLayer?.destroy();
    this.ctaLayer = undefined;
    this.interstitial?.destroy();
    this.interstitial = undefined;
    const clip = this.clips[i];
    if (!clip) return;
    this.player?.destroy();
    this.player = new ReplayPlayer(this, clip.replay);
    this.playing = true;

    this.clipCounter?.destroy();
    this.clipCounter = this.add
      .text(VIEW.W / 2, LETTERBOX_H + 56, `Raid ${i + 1} of ${this.clips.length}`, {
        fontFamily: FONT_DISPLAY,
        fontSize: "12px",
        color: css(COLORS.parchmentLo),
      })
      .setOrigin(0.5)
      .setDepth(5);
  }

  /** 400ms "NEXT RAID..." interstitial between clips. */
  private showNextInterstitial(then: () => void): void {
    this.interstitial?.destroy();
    const c = this.add.container(0, 0).setDepth(55);
    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.78);
    g.fillRect(0, 0, VIEW.W, VIEW.H);
    c.add(g);
    const t = this.add
      .text(VIEW.W / 2, VIEW.H / 2, "NEXT RAID...", {
        fontFamily: FONT_DISPLAY,
        fontSize: "28px",
        color: css(COLORS.flagGold),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setAlpha(0)
      .setScale(0.85);
    c.add(t);
    this.interstitial = c;
    this.tweens.add({ targets: t, alpha: 1, scale: 1, duration: 160, ease: "Back.out" });
    this.time.delayedCall(INTERSTITIAL_MS, () => {
      this.tweens.add({
        targets: c,
        alpha: 0,
        duration: 120,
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
      this.showClipCtas();
    }
  }

  private showClipCtas(): void {
    if (!this.player) return;
    const c = this.add.container(0, 0).setDepth(42);
    const g = this.add.graphics();
    g.fillStyle(COLORS.ink, 0.6);
    g.fillRect(0, VIEW.H * 0.42, VIEW.W, VIEW.H * 0.58);
    c.add(g);

    const breached = this.player.breached;
    const verdict = this.add
      .text(VIEW.W / 2, VIEW.H * 0.5, breached ? "BREACHED" : "HELD", {
        fontFamily: FONT_DISPLAY,
        fontSize: "34px",
        color: css(breached ? COLORS.tntRed : COLORS.parchment),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setScale(0.7);
    c.add(verdict);
    this.tweens.add({ targets: verdict, scale: 1, duration: 280, ease: "Back.out" });

    const patch = button(this, VIEW.W / 2, VIEW.H * 0.62, "PATCH KEEP", () => this.scene.start("KeepEditor", { guided: false }), {
      w: 230,
      icon: "tex-sword",
    });
    const revenge = button(this, VIEW.W / 2, VIEW.H * 0.74, "REVENGE", () => this.goRaid(), {
      w: 230,
      fill: COLORS.tntRed,
      textColor: COLORS.parchment,
    });
    const nextIsLast = this.index >= this.clips.length - 1;
    const next = button(
      this,
      VIEW.W / 2,
      VIEW.H * 0.86,
      nextIsLast ? "DONE" : "NEXT RAID",
      () => {
        if (nextIsLast) {
          this.scene.start("Home");
          return;
        }
        this.showNextInterstitial(() => this.startClip(this.index + 1));
      },
      { w: 230, fill: COLORS.parchmentLo }
    );
    c.add([patch, revenge, next]);
    this.ctaLayer = c;
  }

  private async goRaid(): Promise<void> {
    // CONTRACT-GAP: §6.5 revenge targets the specific attacker, but no route
    // maps an attacker username → keep id. Falling back to in-band matchmake.
    try {
      const target = await api.matchmake();
      store.raidTarget = target.keep;
      this.scene.start("Raid", { keep: target.keep });
    } catch (err) {
      console.error("[NightReport] matchmake failed:", err);
      toast("No targets available right now.");
    }
  }
}
