import { describe, it, expect } from 'vitest';
import { sanitizeSvgForResvg, rasterizeSvg, MAX_RASTER_PX } from '../src/exchange/renderImage';

const VALID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#336699"/></svg>';
const PNG_MAGIC_HEX = '89504e47';
const isPng = (base64: string): boolean => Buffer.from(base64, 'base64').subarray(0, 4).toString('hex') === PNG_MAGIC_HEX;
const pngSize = (base64: string): { width: number; height: number } => {
  const bytes = Buffer.from(base64, 'base64');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

describe('rasterizeSvg', () => {
  it('returns a non-empty base64 PNG; a wider hint renders more bytes', () => {
    const result = rasterizeSvg(VALID_SVG);
    expect(typeof result).toBe('string');
    expect(result!.length).toBeGreaterThan(0);
    expect(isPng(result!)).toBe(true);
    const narrow = rasterizeSvg(VALID_SVG, 50);
    const wide = rasterizeSvg(VALID_SVG, 400);
    expect(Buffer.from(wide!, 'base64').length).toBeGreaterThan(Buffer.from(narrow!, 'base64').length);
  });

  it('keeps a width within the cap and scales enormous sizes down to MAX_RASTER_PX, keeping the aspect', () => {
    expect(pngSize(rasterizeSvg(VALID_SVG, 400)!)).toEqual({ width: 400, height: 400 });
    expect(pngSize(rasterizeSvg(VALID_SVG, 1_000_000)!)).toEqual({ width: MAX_RASTER_PX, height: MAX_RASTER_PX });
    const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="400"><rect width="100" height="400"/></svg>';
    expect(pngSize(rasterizeSvg(tall, 100_000)!)).toEqual({ width: MAX_RASTER_PX / 4, height: MAX_RASTER_PX });
    const huge = '<svg xmlns="http://www.w3.org/2000/svg" width="200000" height="100000"><rect width="10" height="10"/></svg>';
    expect(pngSize(rasterizeSvg(huge)!)).toEqual({ width: MAX_RASTER_PX, height: MAX_RASTER_PX / 2 });
  });

  it.each(['', 'not-svg-at-all <<<', '<svg xmlns="http://www.w3.org/2000/svg">'])('returns null (no throw) for %j', (svg) => {
    expect(rasterizeSvg(svg)).toBeNull();
  });
});

describe('rasterizeSvg on content that aborts resvg', () => {
  // A <g opacity> layer lying entirely outside the canvas (a zoomed-in render_view's ground grid) is a Rust panic = process abort.
  const OFFSCREEN_GROUP =
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#123"/>' +
    '<g opacity="0.18" stroke="#88aacc" stroke-width="0.8"><line x1="-2430" y1="2551" x2="-2430" y2="-1951"/></g></svg>';

  it('rasterizes it (group opacity rewritten) and keeps the process alive', () => {
    const png = rasterizeSvg(OFFSCREEN_GROUP);
    expect(png).not.toBeNull();
    expect(isPng(png!)).toBe(true);
    expect(sanitizeSvgForResvg(OFFSCREEN_GROUP)).toContain('<g stroke-opacity="0.18" fill-opacity="0.18" stroke="#88aacc"');
  });

  it('rewrites opacity on any element (off-canvas <line opacity>) and rasterizes it', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#123"/>' +
      '<line x1="-2430" y1="2551" x2="-2430" y2="-1951" stroke="#cc4444" opacity="0.35"/></svg>';
    expect(sanitizeSvgForResvg(svg)).toContain(
      '<line x1="-2430" y1="2551" x2="-2430" y2="-1951" stroke="#cc4444" stroke-opacity="0.35" fill-opacity="0.35"/>',
    );
    expect(isPng(rasterizeSvg(svg)!)).toBe(true);
    const image = '<svg xmlns="http://www.w3.org/2000/svg"><image width="1" height="1" opacity="0.5" href="x"/></svg>';
    expect(sanitizeSvgForResvg(image)).toBe(image);
  });

  it('leaves svg without group opacity untouched', () => {
    expect(sanitizeSvgForResvg(VALID_SVG)).toBe(VALID_SVG);
  });
});
