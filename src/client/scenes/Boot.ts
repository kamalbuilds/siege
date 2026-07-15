/**
 * BootScene (spec §2.2): build the procedural atlas, ensure fonts, hydrate the
 * store from GET /api/init, then route → Splash → {NightReport | Raid | Home}.
 * No main menu: a new player is dropped straight into a raid (spec §1.1).
 */
import * as Phaser from "phaser";
import { buildTextures } from "../lib/textures";
import { store } from "../lib/store";
import { api } from "../lib/net";
import { toast } from "../lib/ui";
import type { SplashData } from "./Splash";
import type { RaidData } from "./Raid";

export class Boot extends Phaser.Scene {
  constructor() {
    super("Boot");
  }

  /** Load rich art (bg, logo, freeform piece sheet). Splash keeps logo/bg. */
  preload(): void {
    this.load.image("art-bg", "assets/bg.jpg");
    this.load.image("art-logo", "assets/logo.png");
    // Freeform 720×720 product photo — not a spritesheet grid. ROIs cropped in buildTextures.
    this.load.image("art-pieces", "assets/art/pieces-sheet.png");
  }

  async create(): Promise<void> {
    buildTextures(this);
    await this.ensureFonts();

    let route: SplashData = { nextKey: "Home" };
    try {
      const init = await api.init();
      store.setProfile(init.profile);
      store.nightReportPending = init.nightReportPending;

      if (init.nightReportPending && init.profile.unreadRaids > 0) {
        store.armNightRatingBanner();
        route = { nextKey: "NightReport" };
      } else if (!init.profile.hasKeep) {
        // Cold open: auto-matchmake and skip brand Splash (critics: stone flying ≤3s).
        const target = await api.matchmake();
        store.raidTarget = target.keep;
        const rd: RaidData = { keep: target.keep, firstSession: true };
        this.scene.start("Raid", rd);
        return;
      } else {
        route = { nextKey: "Home" };
      }
    } catch (err) {
      console.error("[Boot] init failed:", err);
      toast("Could not reach the server. Retrying from Home.");
      route = { nextKey: "Home" };
    }

    this.scene.start("Splash", route);
  }

  private async ensureFonts(): Promise<void> {
    try {
      const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
      if (fonts?.ready) {
        await Promise.race([fonts.ready, new Promise((r) => setTimeout(r, 1200))]);
      }
    } catch {
      /* fonts optional; intentional fallback stack still looks designed */
    }
  }
}
