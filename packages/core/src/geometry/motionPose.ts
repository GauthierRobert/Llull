/**
 * Keyframes and clips on one document (RV1 RV-M78-FU): the keyframes give every entity its base pose and properties at `t`, the
 * `auto` clips of `document.animations` then act on that posed entity (a spin turns the keyed pose about its keyed position), as a clip
 * acts on a static entity. Pure; the one composition rule behind the viewport players and the `clips` / `keyframes` sources of render_animation.
 */

import type { CadDocument } from '../model/types';
import { documentAtAnimation } from './animationPose';
import { documentAtKeyframes } from './keyframePose';

/**
 * Copy of `doc` at `t` seconds with keyframes applied first and clips over them; both stay in it.
 * @invariant pure; a document with neither keyframes nor clips comes back as is
 */
export function documentAtMotion(doc: CadDocument, t: number): CadDocument {
  return documentAtAnimation(documentAtKeyframes(doc, t), t);
}
