/**
 * SIEGE splash card logic (spec §9.1). Personalizes the teaser + CTA from a
 * cheap bootstrap read and expands into the Phaser webview on tap.
 * Sells the hook: TAP TO RAID, or N RAIDS OVERNIGHT when unread.
 */
import { requestExpandedMode } from "@devvit/web/client";
import { api } from "./lib/net";

const teaser = document.getElementById("teaser");
const ctaLabel = document.getElementById("cta-label");
const cta = document.getElementById("cta");
const ticker = document.getElementById("ticker");
const overnight = document.getElementById("overnight");
const overnightN = document.getElementById("overnight-n");

cta?.addEventListener("click", (e: MouseEvent) => {
  requestExpandedMode(e, "game");
});

function showOvernight(n: number): void {
  if (!overnight || !overnightN) return;
  overnightN.textContent = String(n);
  overnight.hidden = false;
}

async function init(): Promise<void> {
  try {
    const { profile } = await api.init();
    if (profile.unreadRaids > 0) {
      const n = profile.unreadRaids;
      if (teaser) {
        teaser.textContent =
          n === 1
            ? "1 raid hit your keep overnight. Tap to watch the breach."
            : `You were raided ${n}x overnight. Tap to watch the replays.`;
      }
      if (ctaLabel) ctaLabel.textContent = "TAP TO WATCH";
      if (ticker) ticker.textContent = "fresh siege footage";
      showOvernight(n);
    } else if (!profile.hasKeep) {
      if (teaser) teaser.textContent = "A gem sits undefended. Tap to raid a keep.";
      if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
      if (ticker) ticker.textContent = "cold open: 3 shots";
    } else {
      if (teaser) {
        teaser.textContent = `Your keep held. Raid someone. ${profile.shotsLeft} raids left today.`;
      }
      if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
      if (ticker) ticker.textContent = `${profile.shotsLeft} raids left`;
    }
  } catch (err) {
    console.error("[splash] init failed:", err);
    if (teaser) teaser.textContent = "Build a trap-filled keep. Raid others. Take revenge.";
    if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
  }
}

void init();
