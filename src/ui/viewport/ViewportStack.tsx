// The 3D and 2D viewports, each kept alive once visited (as a game keeps a level loaded): switching views shows one and hides the other
// (`Activity`) instead of unmounting a plant's scene and building it again (~0.5 s each way on a sugar factory). The view not yet visited
// is not mounted, so opening a document builds only the one shown; the slow part of the 2D view (projecting the solids) is prepared in its worker.

import { Activity, useState } from 'react';
import type { ViewMode } from '@ui/store/toolStore';
import { Viewport3D } from '@ui/viewport/3d/Viewport3D';
import { Viewport2D } from '@ui/viewport/2d/Viewport2D';
import { usePreparedPlanView } from '@ui/viewport/2d/usePreparedPlanView';
import { ViewportErrorBoundary } from '@ui/viewport/3d/ViewportErrorBoundary';

const VIEWS: readonly ViewMode[] = ['3d', '2d'];

export function ViewportStack({
  viewMode,
  covered = false,
}: {
  readonly viewMode: ViewMode;
  /** A drawing sheet is over the viewport: every view is hidden, none is built. */
  readonly covered?: boolean;
}): React.ReactElement {
  const [visited, setVisited] = useState<ReadonlySet<ViewMode>>(() => new Set(covered ? [] : [viewMode]));
  if (!covered && !visited.has(viewMode)) setVisited(new Set([...visited, viewMode]));
  usePreparedPlanView(viewMode === '3d' && !covered);
  return (
    <>
      {VIEWS.filter((view) => visited.has(view) || (!covered && view === viewMode)).map((view) => (
        <Activity key={view} mode={view === viewMode && !covered ? 'visible' : 'hidden'}>
          <ViewportErrorBoundary>{view === '3d' ? <Viewport3D /> : <Viewport2D />}</ViewportErrorBoundary>
        </Activity>
      ))}
    </>
  );
}
