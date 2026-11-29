/**
 * Pick state machine of the 2D modify tools → dispatch only (no entity built here):
 *   explode: pick polyline → explode_polyline · offset: pick entity (pick point = side) → value → offset_2d
 *   trim/extend: pick target → pick boundary → trim/extend · fillet/chamfer: pick polyline → vertex → value → fillet_2d/chamfer_2d
 * Multi-pick (offset, trim, extend): Shift-click adds a target and keeps picking; a plain click (or Enter) ends the target list; the
 * command receives `ids` when more than one target was picked.
 * Esc cancels the pick (tool stays armed), then disarms; Enter commits; O/F/K/T/X/E toggle tools.
 */

import { useState, useCallback } from 'react';
import type { Vec2 } from '@core/model/types';
import { type ModifyToolKind, useStore, useToolStore } from '@ui/store';
import { useToolKeys } from '@ui/hooks/useToolKeys';
import { MODIFY_KEYS } from '@ui/hooks/shortcuts';
import { nearestVertex, signedOffsetDistance } from './modifyHelpers';

export type ModifyToolPhase = 'idle' | 'pick-entity' | 'pick-boundary' | 'pick-vertex' | 'enter-value';

interface ModifyProgress {
  phase: ModifyToolPhase;
  /** Targets of offset / trim / extend in pick order (fillet / chamfer: the one polyline). */
  pickedEntityIds: ReadonlyArray<string>;
  pickedVertexIndex: number | null;
  /** Offset only: the point clicked on each target (same order as `pickedEntityIds`); its side signs that target's distance. */
  offsetPickPoints: ReadonlyArray<Vec2>;
  /** Offset distance, fillet radius or chamfer distance. */
  pendingValue: number;
}

function freshProgress(tool: ModifyToolKind): ModifyProgress {
  return {
    phase: tool === 'none' ? 'idle' : 'pick-entity',
    pickedEntityIds: [],
    pickedVertexIndex: null,
    offsetPickPoints: [],
    pendingValue: 1,
  };
}

interface UseModifyToolResult {
  activeTool: ModifyToolKind;
  phase: ModifyToolPhase;
  /** First picked target. */
  pickedEntityId: string | null;
  /** Targets picked so far (multi-pick). */
  pickedEntityIds: ReadonlyArray<string>;
  pickedVertexIndex: number | null;
  pendingValue: number;
  setActiveTool: (tool: ModifyToolKind) => void;
  /** Arm `tool`, or disarm it when it is already armed. */
  toggleTool: (tool: ModifyToolKind) => void;
  /** `worldPoint` picks the offset side / nearest vertex; `entityPoints` = polyline vertices (fillet/chamfer); `additive` = Shift-click. */
  handleEntityPick: (entityId: string, worldPoint: Vec2, entityPoints?: ReadonlyArray<Vec2>, additive?: boolean) => void;
  setPendingValue: (v: number) => void;
  commitValue: () => void;
  cancel: () => void;
}

const addTarget = (targets: ReadonlyArray<string>, id: string): string[] => (targets.includes(id) ? [...targets] : [...targets, id]);

/** Command params naming the targets: `id` for one, `ids` for several. */
function targetsParams<T extends object>(targets: ReadonlyArray<string>, rest: T): T & ({ id: string } | { ids: string[] }) {
  return targets.length === 1 ? { ...rest, id: targets[0] as string } : { ...rest, ids: [...targets] };
}

export function useModifyTool(): UseModifyToolResult {
  const dispatch = useStore((s) => s.dispatch);
  const activeTool = useToolStore((s) => s.modifyTool);
  const setModifyTool = useToolStore((s) => s.setModifyTool);
  const [progress, setProgress] = useState<ModifyProgress>(() => freshProgress('none'));
  const { phase, pickedEntityIds, pickedVertexIndex, offsetPickPoints, pendingValue } = progress;
  const pickedEntityId = pickedEntityIds[0] ?? null;

  const setActiveTool = useCallback(
    (tool: ModifyToolKind) => {
      setModifyTool(tool);
      setProgress(freshProgress(tool));
    },
    [setModifyTool],
  );

  const cancel = useCallback(() => {
    setProgress(freshProgress(useToolStore.getState().modifyTool));
  }, []);

  const setPendingValue = useCallback((value: number) => {
    setProgress((previous) => ({ ...previous, pendingValue: value }));
  }, []);

  const commitValue = useCallback(() => {
    if (pickedEntityId === null) return;
    if (activeTool === 'offset') {
      const { entities } = useStore.getState().document;
      const distances = pickedEntityIds.map((id, i) => signedOffsetDistance(entities[id], offsetPickPoints[i] ?? null, pendingValue));
      if (pickedEntityIds.length === 1) dispatch('offset_2d', { id: pickedEntityId, distance: distances[0] ?? pendingValue });
      else dispatch('offset_2d', { ids: [...pickedEntityIds], distances, distance: pendingValue });
    } else if (pickedVertexIndex !== null && activeTool === 'fillet') {
      dispatch('fillet_2d', { id: pickedEntityId, vertexIndex: pickedVertexIndex, radius: pendingValue });
    } else if (pickedVertexIndex !== null && activeTool === 'chamfer') {
      dispatch('chamfer_2d', { id: pickedEntityId, vertexIndex: pickedVertexIndex, distance: pendingValue });
    } else {
      return;
    }
    setProgress(freshProgress(activeTool));
  }, [activeTool, dispatch, offsetPickPoints, pendingValue, pickedEntityId, pickedEntityIds, pickedVertexIndex]);

  /** Ends the target list: offset asks for the distance, trim / extend for the boundary. */
  const finishTargets = useCallback((): void => {
    setProgress((previous) =>
      previous.phase === 'pick-entity' && previous.pickedEntityIds.length > 0
        ? { ...previous, phase: activeTool === 'offset' ? 'enter-value' : 'pick-boundary' }
        : previous,
    );
  }, [activeTool]);

  const handleEntityPick = useCallback(
    (entityId: string, worldPoint: Vec2, entityPoints?: ReadonlyArray<Vec2>, additive = false) => {
      switch (activeTool) {
        case 'explode':
          dispatch('explode_polyline', { id: entityId });
          setProgress(freshProgress(activeTool));
          break;
        case 'offset':
          setProgress((previous) => ({
            ...previous,
            pickedEntityIds: addTarget(previous.pickedEntityIds, entityId),
            offsetPickPoints: previous.pickedEntityIds.includes(entityId)
              ? previous.offsetPickPoints
              : [...previous.offsetPickPoints, worldPoint],
            phase: additive ? 'pick-entity' : 'enter-value',
          }));
          break;
        case 'trim':
        case 'extend':
          if (phase === 'pick-entity') {
            setProgress((previous) => ({
              ...previous,
              pickedEntityIds: addTarget(previous.pickedEntityIds, entityId),
              phase: additive ? 'pick-entity' : 'pick-boundary',
            }));
          } else if (phase === 'pick-boundary' && !pickedEntityIds.includes(entityId)) {
            dispatch(activeTool, targetsParams(pickedEntityIds, { boundaryId: entityId }));
            setProgress(freshProgress(activeTool));
          }
          break;
        case 'fillet':
        case 'chamfer':
          if (phase === 'pick-entity') {
            setProgress((previous) => ({ ...previous, pickedEntityIds: [entityId], phase: 'pick-vertex' }));
          } else if (phase === 'pick-vertex' && entityId === pickedEntityId) {
            // Only on the picked polyline: another entity's click must not index the wrong vertex list.
            const nearest = entityPoints ? nearestVertex(entityPoints, worldPoint) : null;
            if (nearest !== null) {
              setProgress((previous) => ({ ...previous, pickedVertexIndex: nearest.vertexIndex, phase: 'enter-value' }));
            }
          }
          break;
      }
    },
    [activeTool, dispatch, phase, pickedEntityId, pickedEntityIds],
  );

  // Keys typed into fields or dialogs are never consumed.
  const disarm = useCallback(() => setActiveTool('none'), [setActiveTool]);
  const toggleTool = useCallback(
    (tool: ModifyToolKind) => setActiveTool(useToolStore.getState().modifyTool === tool ? 'none' : tool),
    [setActiveTool],
  );
  const onHotkey = useCallback(
    (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tool = MODIFY_KEYS[e.key.toLowerCase()];
      if (tool === undefined) return;
      e.preventDefault();
      toggleTool(tool);
    },
    [toggleTool],
  );
  useToolKeys({
    armed: activeTool !== 'none',
    inProgress: phase !== 'pick-entity' || pickedEntityIds.length > 0,
    onCancel: cancel,
    onDisarm: disarm,
    onEnter: phase === 'enter-value' ? commitValue : phase === 'pick-entity' && pickedEntityIds.length > 0 ? finishTargets : null,
    onOtherKey: onHotkey,
  });

  return {
    activeTool,
    // A tool disarmed from outside (e.g. arming a draw tool) leaves no phase behind.
    phase: activeTool === 'none' ? 'idle' : phase,
    pickedEntityId,
    pickedEntityIds,
    pickedVertexIndex,
    pendingValue,
    setActiveTool,
    toggleTool,
    handleEntityPick,
    setPendingValue,
    commitValue,
    cancel,
  };
}
