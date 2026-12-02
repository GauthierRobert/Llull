// The 2D modify tools, defined once: the in-viewport strip (ModifyTools) and the Modify flyout (toolFlyouts) both read this table,
// and the key next to each comes from the shortcut table (MODIFY_TOOL_KEYS), so names, icons and keys cannot drift apart.

import type { IconName } from '@ui/components/Icon';
import type { ModifyToolKind } from '@ui/store';

interface ModifyToolSpec {
  readonly tool: Exclude<ModifyToolKind, 'none'>;
  /** Distinct from the solid Fillet / Chamfer that share the Modify flyout. */
  readonly label: string;
  readonly icon: IconName;
  /** What it does, in a few words (flyout footer). */
  readonly hint: string;
}

export const MODIFY_TOOL_SPECS: readonly ModifyToolSpec[] = [
  { tool: 'offset', label: 'Offset', icon: 'modifyOffset', hint: 'copy a shape at a distance from itself' },
  { tool: 'fillet', label: 'Fillet corner', icon: 'modifyFillet', hint: 'round a corner of a polyline' },
  { tool: 'chamfer', label: 'Chamfer corner', icon: 'modifyChamfer', hint: 'bevel a corner of a polyline' },
  { tool: 'trim', label: 'Trim', icon: 'modifyTrim', hint: 'cut a line back to another line' },
  { tool: 'extend', label: 'Extend', icon: 'modifyExtend', hint: 'lengthen a line up to another line' },
  { tool: 'explode', label: 'Explode', icon: 'modifyExplode', hint: 'split a polyline into separate lines' },
];
