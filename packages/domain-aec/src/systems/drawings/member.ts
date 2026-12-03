/** A drawn object of a drawing: the object, its parts clipped to the window, its window properties and the style rules that match it. */

import type { Extent } from '../spaces/volume';
import type { Properties } from './fields';
import type { StyleRule } from './model';
import type { DrawingObject } from './objects';

export interface Member {
  readonly object: DrawingObject;
  /** Parts clipped to the window. */
  readonly parts: readonly Extent[];
  /** Object properties plus the window-local `cl` (centreline levels of the straight horizontal parts), `top`, `bottom`. */
  readonly properties: Properties;
  /** Matching rules, in style order. */
  readonly rules: readonly StyleRule[];
}
