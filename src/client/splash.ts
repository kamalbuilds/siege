/**
 * SIEGE splash card logic (spec §9.1). Personalizes the teaser + CTA from a
 * cheap bootstrap read and expands into the Phaser webview on tap.
 * Sells the hook: TAP TO RAID, or N RAIDS OVERNIGHT when unread.
 * Rotating feed copy so the card always sells a story.
 */
import { requestExpandedMode } from "@devvit/web/client";
import { api } from "./lib/net";
import {
  SPLASH_HOOKS_DEFENDER,
  SPLASH_HOOKS_FRESH,
  SPLASH_HOOKS_RAIDED,
  pickRotating,
} from "./lib/viral";
import { crestChipHtml, friendChallengeHtml, wireFriendChallenge } from "./lib/crestUi";
import { fallbackCrest } from "../shared/crest";

const teaser = document.getElementById("teaser");
const ctaLabel = document.getElementById("cta-label");
const cta = document.getElementById("cta");
const ticker = document.getElementById("ticker");
const overnight = document.getElementById("overnight");
const overnightN = document.getElementById("overnight-n");
const crestSlot = document.getElementById("crest-slot");
const friendSlot = document.getElementById("friend-slot");

cta?.addEventListener("click", (e: MouseEvent) => {
  requestExpandedMode(e, "game");
});

function showOvernight(n: number): void {
  if (!overnight || !overnightN) return;
  overnightN.textContent = String(n);
  overnight.hidden = false;
}

function mountIdentity(username: string, crest = fallbackCrest(username)): void {
  if (crestSlot) {
    crestSlot.innerHTML = crestChipHtml(crest);
    crestSlot.hidden = false;
  }
  if (friendSlot) {
    friendSlot.innerHTML = friendChallengeHtml("rival_redditor");
    friendSlot.hidden = false;
    wireFriendChallenge(friendSlot, {
      game: "SIEGE",
      challenger: username,
      hookFor: (target) =>
        `I dare you to crack my keep in SIEGE. u/${target}, your walls are next. ${crest.renownLabel} on the board.`,
    });
  }
}

async function init(): Promise<void> {
  try {
    const boot = await api.init();
    const { profile } = boot;
    const crest = profile.crest ?? fallbackCrest(profile.username);
    mountIdentity(profile.username, crest);
    const salt = (profile.username?.length ?? 0) + profile.unreadRaids + Math.floor(Date.now() / 120_000);

    if (profile.unreadRaids > 0) {
      const n = profile.unreadRaids;
      const raiders = profile.lastRaiders ?? [];
      const face =
        raiders.length > 0
          ? (() => {
              const top = raiders[0]!;
              const who = top.attackerIsAi ? top.attacker : `u/${top.attacker}`;
              return top.breached
                ? `${who} BREACHED your keep`
                : `${who} hit your walls`;
            })()
          : pickRotating(SPLASH_HOOKS_RAIDED, salt)(n);
      if (teaser) teaser.textContent = face;
      if (ctaLabel) ctaLabel.textContent = "TAP TO WATCH";
      if (ticker) {
        const more =
          raiders.length > 1
            ? `+${raiders.length - 1} more overnight`
            : pickRotating(
                ["fresh siege footage", "your gem is trembling", "night report ready", "they hit your walls"],
                salt + 1
              );
        ticker.textContent = more;
      }
      showOvernight(n);
    } else if (!profile.hasKeep) {
      if (teaser) teaser.textContent = pickRotating(SPLASH_HOOKS_FRESH, salt);
      if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
      if (ticker) ticker.textContent = pickRotating(["cold open: 3 shots", "slingshot armed", "one thumb raid"], salt);
    } else {
      if (teaser) teaser.textContent = pickRotating(SPLASH_HOOKS_DEFENDER, salt)(profile.shotsLeft);
      if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
      if (ticker) {
        ticker.textContent =
          profile.shotsLeft > 0
            ? pickRotating([`${profile.shotsLeft} raids left`, "go hunting", "crack a gem"], salt)
            : "defend & return";
      }
    }
  } catch (err) {
    console.error("[splash] init failed:", err);
    if (teaser) teaser.textContent = pickRotating(SPLASH_HOOKS_FRESH, Date.now());
    if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
  }
}

void init();
