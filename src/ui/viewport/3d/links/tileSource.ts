// Backend tile source: `GET /assets/mesh-tiles/<key>/manifest.json` and `/<id>.bin` (same base URL and bearer token as `GET /assets/image/<key>`).
// No backend or a refused request rejects; the streamer then leaves that tile (or the whole set) undrawn and warns once.

import { SERVER_BASE, serverAuthHeaders } from '@ui/serverConfig';
import type { TileManifest } from './tileSelect';
import type { TileSource } from './tileStreamer';

function tileUrl(key: string, file: string): string {
  return `${SERVER_BASE}/assets/mesh-tiles/${encodeURIComponent(key)}/${encodeURIComponent(file)}`;
}

async function fetchOk(url: string, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { headers: serverAuthHeaders(), signal });
  if (!response.ok) throw new Error(`${response.status} for ${url.slice(url.lastIndexOf('/') + 1)}`);
  return response;
}

export const backendTileSource: TileSource = {
  manifest: async (key, signal) => {
    const response = await fetchOk(tileUrl(key, 'manifest.json'), signal);
    const manifest = (await response.json()) as TileManifest;
    if (manifest.version !== 1 || !Array.isArray(manifest.tiles)) throw new Error('malformed tile manifest');
    return manifest;
  },
  tile: async (key, file, signal) => (await fetchOk(tileUrl(key, file), signal)).arrayBuffer(),
};
