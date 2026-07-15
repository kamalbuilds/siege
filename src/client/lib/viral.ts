/**
 * Viral share helpers: Reddit-ready brag lines, title-card stamps, clipboard.
 * Production only — every string is meant to be pasted into a comment thread.
 */
import * as Phaser from "phaser";
import { toast, COLORS, css, FONT_DISPLAY } from "./ui";
import { VIEW } from "./geom";

export type RaidHighlightInput = {
  breached: boolean;
  shotsUsed: number;
  gemHpEnd: number;
  gemMaxHp: number;
  attacker: string;
  defender: string;
  defenderIsAi: boolean;
  ratingDelta: number;
  tntExplosions: number;
  flipperHits: number;
  lastShotGemHit: boolean;
};

export function formatUser(name: string, isAi: boolean): string {
  if (isAi) return name;
  return name.startsWith("u/") ? name : `u/${name}`;
}

/** One-liner punch for the highlight card / Reddit paste. */
export function generateRaidOneLiner(input: RaidHighlightInput): string {
  const def = formatUser(input.defender, input.defenderIsAi);
  const dmg = Math.max(0, input.gemMaxHp - input.gemHpEnd);
  const shots = Math.max(1, input.shotsUsed);

  if (input.breached && shots === 1) {
    return `CLEAN SWEEP. Gem vaporized in 1 shot.`;
  }
  if (input.breached && input.tntExplosions >= 2) {
    return `TNT chain vaporized the gem in ${shots} shot${shots === 1 ? "" : "s"}`;
  }
  if (input.breached && input.tntExplosions === 1) {
    return `One TNT keg cracked ${def}'s gem open`;
  }
  if (input.breached && shots === 3 && input.lastShotGemHit) {
    return `CLUTCH last-shot breach on ${def}`;
  }
  if (input.breached) {
    return `Gem shattered in ${shots} shot${shots === 1 ? "" : "s"}. Walls meant nothing.`;
  }
  if (dmg === 0 && shots >= 3) {
    return `HUMILIATED. ${shots} shots, 0 damage.`;
  }
  if (input.flipperHits >= 2) {
    return `Flipper denied ${input.flipperHits} stones`;
  }
  if (input.flipperHits === 1) {
    return `Flipper swatted a stone into the void`;
  }
  if (dmg > 0) {
    return `Cracked for ${dmg} but the gem held. So close.`;
  }
  return `${def}'s keep stood tall. Build meaner traps.`;
}

/** Reddit-ready brag for the attacker after a raid. */
export function buildBragCopy(input: RaidHighlightInput): string {
  const def = formatUser(input.defender, input.defenderIsAi);
  const sign = input.ratingDelta >= 0 ? "+" : "";
  if (input.breached) {
    return `I breached ${def}'s keep in SIEGE (${input.shotsUsed} shot${input.shotsUsed === 1 ? "" : "s"}). Rating ${sign}${input.ratingDelta}. Build yours or get raided.`;
  }
  return `I held fire on ${def}'s keep in SIEGE (${input.shotsUsed} shots, gem survived). Rating ${sign}${input.ratingDelta}. Can you crack it?`;
}

/** Defender share after watching a night-report clip. */
export function buildGotRaidedCopy(opts: {
  attacker: string;
  attackerIsAi: boolean;
  breached: boolean;
  loot?: number;
}): string {
  const atk = formatUser(opts.attacker, opts.attackerIsAi);
  if (opts.breached) {
    const lootBit = opts.loot && opts.loot > 0 ? ` Stole ${opts.loot} Stone.` : "";
    return `I GOT RAIDED in SIEGE. ${atk} BREACHED my keep.${lootBit} Patch or revenge. Play SIEGE.`;
  }
  return `I GOT RAIDED in SIEGE. ${atk} hit my walls... and I HELD THE LINE. Build a keep. Try me.`;
}

export async function copyToClipboard(text: string, okToast = "Copied! Paste it in a Reddit comment."): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast(okToast);
      return true;
    }
  } catch (err) {
    console.error("[viral] clipboard write failed:", err);
  }
  // Fallback: hidden textarea select (works in more webviews)
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (ok) {
      toast(okToast);
      return true;
    }
  } catch (err) {
    console.error("[viral] execCommand copy failed:", err);
  }
  toast("Copy failed. Screenshot it instead.");
  return false;
}

/**
 * Prefer feed comment post; clipboard is fallback only (critic #1).
 * `shareFn` should call POST /api/share.
 */
export async function shareToFeedOrClipboard(
  text: string,
  shareFn: (text: string) => Promise<{ ok: true; commentId: string }>
): Promise<"posted" | "copied" | "failed"> {
  try {
    const res = await shareFn(text);
    if (res?.commentId) {
      toast("Posted to comments.");
      return "posted";
    }
  } catch (err) {
    console.error("[viral] shareToFeed failed, clipboard fallback:", err);
  }
  const ok = await copyToClipboard(text, "Copied. Paste it in a comment.");
  return ok ? "copied" : "failed";
}

/**
 * Full-screen title-card stamp: big text that scales in, holds, scales out.
 * Used for CLUTCH / HUMILIATED / CLEAN SWEEP meme moments.
 */
export function showTitleStamp(
  scene: Phaser.Scene,
  text: string,
  color: number,
  opts?: { holdMs?: number; size?: number; y?: number }
): void {
  const holdMs = opts?.holdMs ?? 700;
  const size = opts?.size ?? 52;
  const y = opts?.y ?? VIEW.H * 0.36;

  const wash = scene.add.graphics().setDepth(54).setAlpha(0);
  wash.fillStyle(color, 0.22);
  wash.fillRect(0, 0, VIEW.W, VIEW.H);

  const stamp = scene.add
    .text(VIEW.W / 2, y, text, {
      fontFamily: FONT_DISPLAY,
      fontSize: `${size}px`,
      color: css(color),
      fontStyle: "bold",
      align: "center",
      stroke: css(COLORS.ink),
      strokeThickness: 7,
      letterSpacing: 4,
    })
    .setOrigin(0.5)
    .setDepth(55)
    .setScale(0.2)
    .setAlpha(0);

  scene.tweens.add({
    targets: wash,
    alpha: 1,
    duration: 120,
    yoyo: true,
    hold: holdMs,
  });
  scene.tweens.add({
    targets: stamp,
    scale: 1.18,
    alpha: 1,
    duration: 280,
    ease: "Back.out",
    onComplete: () => {
      scene.tweens.add({
        targets: stamp,
        scale: 1,
        duration: 120,
        yoyo: true,
        hold: holdMs,
        onComplete: () => {
          scene.tweens.add({
            targets: stamp,
            alpha: 0,
            scale: 1.35,
            duration: 280,
            onComplete: () => {
              stamp.destroy();
              wash.destroy();
            },
          });
        },
      });
    },
  });
}

/** Splash / feed hook lines that rotate for dopamine. */
export const SPLASH_HOOKS_RAIDED = [
  (n: number) =>
    n === 1
      ? "1 raid overnight. Your gem is trembling."
      : `${n} raids overnight. Your gem is trembling.`,
  (n: number) =>
    n === 1
      ? "Someone cracked your walls last night. Watch."
      : `${n} raiders knocked. Watch the footage.`,
  (n: number) => `${n} raid${n === 1 ? "" : "s"} overnight. Revenge is a button away.`,
  (n: number) =>
    n === 1
      ? "1 siege hit your keep. Tap to see who."
      : `You were raided ${n}x. The Night Report is ready.`,
];

export const SPLASH_HOOKS_FRESH = [
  "A gem sits undefended. Three shots. Make it count.",
  "Build a trap-filled keep. Raid others. Take revenge.",
  "One thumb. Three stones. Their gem or yours.",
];

export const SPLASH_HOOKS_DEFENDER = [
  (shots: number) => `Your keep held. ${shots} raid${shots === 1 ? "" : "s"} left. Go hunting.`,
  (shots: number) => `Walls quiet. ${shots} shots loaded. Someone's gem is waiting.`,
  (shots: number) => `Your gem is safe... for now. ${shots} raids left today.`,
];

export function pickRotating<T>(arr: T[], salt = Date.now()): T {
  return arr[Math.abs(salt) % arr.length]!;
}
