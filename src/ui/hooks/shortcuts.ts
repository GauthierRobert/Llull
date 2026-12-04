// Single-key tool shortcuts: one table for the key handler, toolbar tooltips and shortcut sheet (advertised = working).
// View-scoped: R/S drive the gizmo in 3D and arm draw tools in 2D.

import type { DrawToolKind, GizmoMode, ModifyToolKind, ViewMode } from '@ui/store';

const IS_APPLE_PLATFORM = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);

export const PALETTE_SHORTCUT_LABEL = IS_APPLE_PLATFORM ? '⌘K' : 'Ctrl K';

type ShortcutAction = { kind: 'draw'; tool: DrawToolKind } | { kind: 'gizmo'; mode: GizmoMode } | { kind: 'view'; viewMode: ViewMode };

/** Valid in both views (arming one switches to 2D). */
const DRAW_KEYS: Readonly<Record<string, DrawToolKind>> = { l: 'line', p: 'polyline', w: 'wall', c: 'circle', '.': 'point' };

/** View-dependent keys. */
const KEYS_2D: Readonly<Record<string, DrawToolKind>> = { r: 'rectangle', s: 'spline', m: 'move', v: 'none' };

/** 2D, handled by `useModifyTool` while its palette is open. */
export const MODIFY_KEYS: Readonly<Record<string, ModifyToolKind>> = {
  o: 'offset',
  f: 'fillet',
  k: 'chamfer',
  t: 'trim',
  x: 'extend',
  e: 'explode',
};

const KEYS_3D: Readonly<Record<string, GizmoMode>> = { g: 'translate', m: 'translate', r: 'rotate', s: 'scale' };

/** The key of each 2D modify tool, as shown next to it. */
export const MODIFY_TOOL_KEYS: Readonly<Partial<Record<ModifyToolKind, string>>> = Object.fromEntries(
  Object.entries(MODIFY_KEYS).map(([key, tool]) => [tool, key.toUpperCase()]),
);

/** Derived from the lookup tables. */
export const DRAW_TOOL_KEYS: Readonly<Partial<Record<DrawToolKind, string>>> = Object.fromEntries(
  [...Object.entries(DRAW_KEYS), ...Object.entries(KEYS_2D)].map(([key, tool]) => [tool, key.toUpperCase()]),
);

export const GIZMO_KEYS: Readonly<Record<GizmoMode, string>> = { translate: 'M', rotate: 'R', scale: 'S' };

/** null when the key is not a shortcut. */
export function resolveShortcut(viewMode: ViewMode, key: string): ShortcutAction | null {
  const lower = key.toLowerCase();
  if (lower === '2') return { kind: 'view', viewMode: '2d' };
  if (lower === '3') return { kind: 'view', viewMode: '3d' };
  const drawTool = DRAW_KEYS[lower];
  if (drawTool !== undefined) return { kind: 'draw', tool: drawTool };
  if (viewMode === '2d') {
    const tool2d = KEYS_2D[lower];
    return tool2d === undefined ? null : { kind: 'draw', tool: tool2d };
  }
  const gizmoMode = KEYS_3D[lower];
  return gizmoMode === undefined ? null : { kind: 'gizmo', mode: gizmoMode };
}

interface ShortcutGroup {
  title: string;
  entries: ReadonlyArray<{ keys: string; action: string }>;
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'General',
    entries: [
      { keys: PALETTE_SHORTCUT_LABEL, action: 'Search & run any command' },
      { keys: 'Ctrl Z', action: 'Undo' },
      { keys: 'Ctrl Y', action: 'Redo (also Ctrl Shift Z)' },
      { keys: 'Ctrl A', action: 'Select everything' },
      { keys: 'Ctrl D', action: 'Duplicate selection' },
      { keys: 'Del', action: 'Delete selection' },
      { keys: 'Esc', action: 'Cancel tool, then clear selection' },
      { keys: 'Arrows', action: 'Nudge selection by 1 (Shift: 10); in 3D Ctrl Arrows (the arrows move the camera)' },
      { keys: '2 / 3', action: 'Switch to 2D / 3D view' },
      { keys: 'H', action: 'Hide selection' },
      { keys: 'Shift H', action: 'Isolate selection (hide the rest)' },
      { keys: 'Alt H', action: 'Show all hidden' },
      { keys: 'N', action: 'Toggle properties panel' },
      { keys: 'Ctrl B', action: 'Toggle browser sidebar' },
      { keys: 'Right-click', action: 'Context menu (right-drag looks around in 3D)' },
      { keys: '?', action: 'Show this sheet' },
    ],
  },
  {
    title: '3D view',
    entries: [
      { keys: 'Click', action: 'Select an object (Shift-click adds)' },
      { keys: 'M / G', action: 'Move gizmo — drag an arrow' },
      { keys: 'R', action: 'Rotate gizmo — drag a ring' },
      { keys: 'S', action: 'Scale gizmo' },
      { keys: 'F', action: 'Zoom to fit the whole model' },
      { keys: 'Drag', action: 'Orbit about the point under the cursor (wheel zooms to it)' },
      { keys: 'Middle-drag', action: 'Pan (also Shift drag)' },
      { keys: 'Right-drag', action: 'Look around in first person' },
      { keys: 'Right-drag + W A S D Q E', action: 'Fly like a game editor (wheel sets the speed)' },
      { keys: '↑ ↓ ← →', action: 'Walk forward / back, turn left / right (Shift runs)' },
      { keys: 'Page Up / Down', action: 'Rise / sink' },
      { keys: 'Double-click', action: 'Glide to the point clicked' },
    ],
  },
  {
    title: '2D view',
    entries: [
      { keys: 'V', action: 'Select' },
      { keys: 'M', action: 'Move selection: base point, then destination' },
      { keys: 'L / P / W', action: 'Line / Polyline / Wall' },
      { keys: 'R / C / S / .', action: 'Rectangle / Circle / Spline / Point' },
      { keys: 'Enter', action: 'Finish polyline, wall or spline' },
      {
        keys: Object.keys(MODIFY_KEYS).join(' ').toUpperCase(),
        action: 'Offset, Round corner, Cut corner, Trim, Extend, Explode (Modify)',
      },
    ],
  },
];
