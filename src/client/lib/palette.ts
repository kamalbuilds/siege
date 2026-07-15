/**
 * SIEGE — "Tabletop Keep" art direction palette & typography (spec §10).
 * Hand-painted miniature-diorama warmth. No pure black/white, no neon.
 */

export const COLORS = {
  parchment: 0xede3ce,
  parchmentLo: 0xd8cbae,
  boardFelt: 0x3b5a47,
  boardFeltHi: 0x466b55,
  woodFrame: 0x6b4a2b,
  woodFrameHi: 0x855f38,
  woodFrameLo: 0x4c331d,
  stoneGrey: 0x8a8377,
  stoneShadow: 0x5c574e,
  gemAmethyst: 0xb267e6,
  gemGlow: 0xe9c3ff,
  tntRed: 0xc6503c,
  flagGold: 0xe0a83b,
  ink: 0x2b2233,
} as const;

/** hex string form for Phaser text styles / CSS */
export function css(color: number): string {
  return "#" + color.toString(16).padStart(6, "0");
}

/** Cinzel display + Fredoka body, with intentional non-slop fallbacks (spec §10.2). */
export const FONT_DISPLAY = 'Cinzel, "Trajan Pro", Georgia, "Times New Roman", serif';
export const FONT_BODY = 'Fredoka, "Trebuchet MS", "Segoe UI", system-ui, sans-serif';
