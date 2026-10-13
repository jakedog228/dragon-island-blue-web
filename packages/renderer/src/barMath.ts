


export const BAR_GROW_SPEED = 0.025;


export function barRatio(current: number, max: number): number {
  return Math.fround(Math.fround(current) / Math.fround(max));
}


export function easeBarStep(current: number, target: number, growSpeed = BAR_GROW_SPEED): number {
  const storedCurrent = Math.fround(current);
  const diff = Math.fround(Math.fround(target) - storedCurrent);
  if (diff === 0) return storedCurrent;
  const step = Math.min(Math.abs(diff), Math.fround(growSpeed));
  return Math.fround(storedCurrent + Math.fround(Math.sign(diff) * step));
}


export function hpTint(hp: number, max: number): number {
  const g = Math.trunc((1 - hp / max) * 255);
  return 0xff0000 | ((g & 0xff) << 8) | ((g >>> 8) & 0xff);
}

/** Pixel-space rect, top-left/Y-down (the convention `tools/dib_extract`'s atlas JSON already uses,
 *  and what PixiJS `Texture.frame` addresses — see scale9.ts's header for the point-vs-pixel split
 *  this widget kit follows). */
export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}


export function cropTextureRect(full: PixelRect, ratio: number, horizontal: boolean, backwards: boolean): PixelRect {
  if (horizontal) {
    const w = full.w * ratio;
    const x = backwards ? full.x + (full.w - w) : full.x;
    return { x, y: full.y, w, h: full.h };
  }
  const h = full.h * ratio;
  const y = backwards ? full.y + (full.h - h) : full.y;
  return { x: full.x, y, w: full.w, h };
}


export function formatBarFraction(currentPercent: number, max: number): string {

  // Double arithmetic incorrectly renders 1887/2388 as 1886/2388. Do not round or add an
  // epsilon: native binary32 flooring intentionally renders 13/22 as 12/22.
  const storedMax = Math.fround(max);
  return `${Math.floor(Math.fround(Math.fround(currentPercent) * storedMax))}/${Math.floor(storedMax)}`;
}
