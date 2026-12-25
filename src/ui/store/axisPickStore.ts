// The line a part will turn about or slide along while its motion is set up (UI-only): picked on a face of the model, drawn there until the
// joint is made. Nothing reaches the document from here.

import { create } from 'zustand';
import type { FaceAxis } from '@core/geometry/faceAxis';
import type { Vec3 } from '@core/model/types';
import { onDocumentReplaced } from './documentReplaced';

export interface MotionAxis {
  readonly point: Vec3;
  readonly direction: Vec3;
}

interface AxisPickState {
  /** Clicks in the 3D view choose the axis. */
  picking: boolean;
  hover: { readonly entityId: string; readonly region: readonly number[] } | null;
  axis: MotionAxis | null;
  /** The clicked face has no axis (a cone, a free-form face). */
  refused: boolean;
  start(): void;
  stop(): void;
  setHover(hover: AxisPickState['hover']): void;
  /** Ends the picking when the face has an axis. */
  pick(axis: FaceAxis | null): void;
  setAxis(axis: MotionAxis | null): void;
}

export const useAxisPickStore = create<AxisPickState>()((set) => ({
  picking: false,
  hover: null,
  axis: null,
  refused: false,
  start: () => set({ picking: true, hover: null, refused: false }),
  stop: () => set({ picking: false, hover: null, refused: false }),
  setHover: (hover) => set({ hover }),
  pick: (axis) =>
    set(
      axis === null
        ? { refused: true }
        : { axis: { point: axis.point, direction: axis.direction }, picking: false, hover: null, refused: false },
    ),
  setAxis: (axis) => set({ axis }),
}));

onDocumentReplaced(() => useAxisPickStore.setState({ picking: false, hover: null, axis: null, refused: false }));
