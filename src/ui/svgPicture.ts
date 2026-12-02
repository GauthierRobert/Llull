// The picture a `render_view` SVG carries: exactly one embedded PNG data URI.

import { base64ToUint8Array } from '@lib/base64';

const PNG_URI = /href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/g;

/** @returns the PNG bytes when `svg` embeds exactly one PNG data URI; null for none, several, or undecodable data. */
export function embeddedPng(svg: string): Uint8Array | null {
  const matches = [...svg.matchAll(PNG_URI)];
  const only = matches.length === 1 ? matches[0]?.[1] : undefined;
  return only === undefined ? null : base64ToUint8Array(only);
}
