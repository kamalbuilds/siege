/**
 * SIEGE — geometry & world/viewport constants (spec §2.1, §10.3).
 * The 390x844 world is authored once and FIT-scaled; three bands:
 * title strip (top), felt play-area (middle, 340x560), wood HUD band (bottom).
 */
import { WORLD_W, WORLD_H } from "../../shared/constants";

export const VIEW = { W: 390, H: 844 } as const;

/** felt play-area rect in screen space; keep-local (0,0) maps to (PLAY.x, PLAY.y) */
export const PLAY = {
  x: (VIEW.W - WORLD_W) / 2, // 25
  y: 92, // below the ~80px title strip
  w: WORLD_W, // 340
  h: WORLD_H, // 560
} as const;

export const TITLE_STRIP_H = PLAY.y; // 92
export const HUD_Y = PLAY.y + PLAY.h; // 652
export const HUD_H = VIEW.H - HUD_Y; // 192

/** slingshot anchor in screen space (bottom launch band, spec §3.1) */
export const SLING_ANCHOR = { x: VIEW.W / 2, y: HUD_Y + 88 } as const;

/** keep-local coords → screen coords */
export function toScreen(lx: number, ly: number): { x: number; y: number } {
  return { x: PLAY.x + lx, y: PLAY.y + ly };
}
/** screen coords → keep-local coords */
export function toLocal(sx: number, sy: number): { x: number; y: number } {
  return { x: sx - PLAY.x, y: sy - PLAY.y };
}
