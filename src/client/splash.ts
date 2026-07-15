/**
 * SIEGE splash card logic (spec §9.1). Personalizes the teaser + CTA from a
 * cheap bootstrap read and expands into the Phaser webview on tap.
 * CONTRACT-GAP: §5 lists no dedicated "light" splash endpoint; reusing the
 * GET /api/init bootstrap (profile carries unreadRaids / hasKeep / shotsLeft).
 */
import { requestExpandedMode } from "@devvit/web/client";
import { api } from "./lib/net";

const teaser = document.getElementById("teaser");
const ctaLabel = document.getElementById("cta-label");
const cta = document.getElementById("cta");
const ticker = document.getElementById("ticker");

cta?.addEventListener("click", (e: MouseEvent) => {
  requestExpandedMode(e, "game");
});

async function init(): Promise<void> {
  try {
    const { profile } = await api.init();
    if (profile.unreadRaids > 0) {
      if (teaser) teaser.textContent = `You were raided ${profile.unreadRaids}x overnight. Tap to watch the replays.`;
      if (ctaLabel) ctaLabel.textContent = "TAP TO WATCH";
      if (ticker) ticker.textContent = "fresh siege footage";
    } else if (!profile.hasKeep) {
      if (teaser) teaser.textContent = "A gem sits undefended. Tap to raid a keep.";
      if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
    } else {
      if (teaser) teaser.textContent = `Your keep held. Raid someone. ${profile.shotsLeft} raids left today.`;
      if (ctaLabel) ctaLabel.textContent = "TAP TO RAID";
    }
  } catch (err) {
    console.error("[splash] init failed:", err);
    if (teaser) teaser.textContent = "Build a trap-filled keep. Raid others. Take revenge.";
  }
}

void init();
