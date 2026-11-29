/** Shared by the keyframe commands: a document with a new track table (the field is dropped when empty, so a cleared document round-trips as it began). */

import type { CadDocument } from '../../model/types';
import type { KeyframeTrack } from '../../model/keyframes';

export function withTracks(doc: CadDocument, tracks: Record<string, KeyframeTrack>): CadDocument {
  const { keyframes: _dropped, ...rest } = doc;
  return Object.keys(tracks).length === 0 ? rest : { ...rest, keyframes: tracks };
}
