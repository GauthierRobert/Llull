// "Updating 2D view" while a big plant's solids are projected in the background (technicalViewClient): the old drawing stays on screen
// and the window stays usable meanwhile.

import { useTechnicalViewStatus } from '@ui/store/technicalViewStatusStore';

export function TechnicalViewUpdating(): React.ReactElement | null {
  const updating = useTechnicalViewStatus((s) => s.updating);
  if (!updating) return null;
  return (
    <div className="technical-view-updating" role="status">
      <span className="technical-view-updating__spinner" aria-hidden="true" />
      Updating 2D view…
    </div>
  );
}
