// First-person keys in the CAD (orbit) view, as in a game or a game-engine editor (UI only, never a command): the up / down arrows move
// along the view, left / right turn, Page Up / Page Down rise and sink, Shift runs. While the right button is held (a look, see
// CadCameraControls) W A S D Q E move too; without it those letters keep their tool shortcuts. Eye and target travel together, at a
// pace set by the depth looked at (times the speed factor the wheel sets during a look). Walk / Fly have their own keys
// (NavigationController); this is idle there, in the 2D view, in text fields, dialogs and the command palette.

import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { usePaletteStore, useToolStore } from '@ui/store';
import { useNavigationStore } from '@ui/store/navigationStore';
import { isEditingKeyEvent } from '@ui/hooks/useKeyboardShortcuts';
import { flyPose, flySpeed } from './cadNavigationMath';
import { cameraPoseAccess } from './cameraPose';
import { hasInput, inputFromKeys } from '@ui/viewModel/navigationMath';

/** Always navigation keys in the 3D view. */
const ALWAYS_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);
/** Navigation keys only during a right-drag look (otherwise tool shortcuts: W wall, S scale...). */
const LOOK_KEYS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
const SHIFT_KEYS: ReadonlySet<string> = new Set(['ShiftLeft', 'ShiftRight']);
/** A frame after an idle spell must not teleport the eye. */
const MAX_FRAME_SECONDS = 0.1;

/** Focus on the page, the canvas or the viewport chrome: arrows there are the camera's, not a list's or a slider's. */
function viewportOwnsKeys(event: KeyboardEvent): boolean {
  const active = event.target instanceof Element ? event.target : null;
  if (active === null || active === active.ownerDocument.body) return true;
  return active.closest('.app-viewport') !== null && !active.matches('input, select, textarea, [role="slider"], [role="menuitem"]');
}

export function CadKeyNavigation(): null {
  const { camera, controls, invalidate } = useThree();
  const held = useRef(new Set<string>());
  const moving = useRef(false);

  useEffect(() => {
    const keys = held.current;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (SHIFT_KEYS.has(event.code)) {
        keys.add(event.code);
        return;
      }
      const navigation = useNavigationStore.getState();
      if (navigation.mode !== 'orbit' || useToolStore.getState().viewMode !== '3d' || usePaletteStore.getState().open) return;
      if (isEditingKeyEvent(event) || !viewportOwnsKeys(event)) return;
      if (!ALWAYS_KEYS.has(event.code) && !(navigation.looking && LOOK_KEYS.has(event.code))) return;
      // Before the global shortcuts (selection nudge, tool keys): this listener is on the capture phase.
      event.preventDefault();
      event.stopPropagation();
      keys.add(event.code);
      invalidate();
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      keys.delete(event.code);
    };
    const onBlur = (): void => keys.clear();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
      keys.clear();
    };
  }, [invalidate]);

  useFrame((state, delta) => {
    const orbit = controls as OrbitControlsImpl | null;
    const navigation = useNavigationStore.getState();
    // WASD stop with the look that armed them; a released right button must not leave the camera running.
    if (!navigation.looking) for (const code of LOOK_KEYS) held.current.delete(code);
    const input = inputFromKeys(held.current);
    const active = orbit !== null && orbit.enabled && navigation.mode === 'orbit' && hasInput(input);
    if (!active) {
      if (moving.current) {
        moving.current = false;
        orbit?.dispatchEvent({ type: 'end', target: orbit });
      }
      return;
    }
    if (!moving.current) {
      moving.current = true;
      orbit.dispatchEvent({ type: 'start', target: orbit });
    }
    if (navigation.looking && !navigation.lookTravelled) useNavigationStore.setState({ lookTravelled: true });
    const access = cameraPoseAccess(camera, orbit, state.invalidate);
    const pose = access.pose();
    access.apply(flyPose(pose, input, Math.min(delta, MAX_FRAME_SECONDS), flySpeed(pose, navigation.speedFactor)));
  });

  return null;
}
