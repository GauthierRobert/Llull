/** Keyframes on placement, camera and light properties (RV1 RV-M8). */

import { commandCatalog } from '../schema';
import { addKeyframe } from './addKeyframe';
import { removeKeyframe } from './removeKeyframe';
import { clearKeyframes } from './clearKeyframes';
import { listKeyframes } from './listKeyframes';

export const keyframeCommands = commandCatalog(addKeyframe, removeKeyframe, clearKeyframes, listKeyframes);
