// Inside a viewport's canvas: the scene as a React `Activity`, visible only while its view is the active one. The canvas has its own React
// root (r3f), which an `Activity` around the viewport does not reach: this one reads the view mode itself, so a hidden view keeps its
// objects, GL context, linked programs and GPU buffers (viewResources) but disconnects its effects (no frames, listeners or invalidations)
// and renders document updates only at idle priority.

import { Activity, useEffect, useState } from 'react';
import { useToolStore } from '@ui/store/toolStore';
import type { ViewMode } from '@ui/store/toolStore';
import { ViewContext, releaseParked, useSheetCovers } from './viewResources';

const RELEASE_AFTER_REVEAL_MS = 1000;

export function ViewActivity({ view, children }: { readonly view: ViewMode; readonly children: React.ReactNode }): React.ReactElement {
  const viewMode = useToolStore((s) => s.viewMode);
  const covered = useSheetCovers();
  const wanted = viewMode === view && !covered;
  // Hidden at once, revealed one task later: the other canvas (its own React root) has then run its cleanups, so a shared store that
  // both views write (tints, ghosting, screen anchors) is not cleared by the view being left after the view being entered has set it.
  const [revealed, setRevealed] = useState(wanted);
  if (!wanted && revealed) setRevealed(false);
  useEffect(() => {
    if (!wanted) return undefined;
    const next = setTimeout(() => setRevealed(true), 0);
    return () => clearTimeout(next);
  }, [wanted]);
  const active = wanted && revealed;
  // Children's effects reconnect first (they reclaim what they still use); what is left was replaced or removed while hidden. It is freed
  // once the view has drawn again, so a disposed material does not release a shader program its replacement is about to use (three
  // deletes a program nobody holds, and linking it again is the slowest part of a reveal).
  useEffect(() => {
    if (!active) return undefined;
    const later = setTimeout(() => releaseParked(view), RELEASE_AFTER_REVEAL_MS);
    return () => clearTimeout(later);
  }, [active, view]);
  useEffect(() => () => releaseParked(view), [view]);
  return (
    <ViewContext value={view}>
      <Activity mode={active ? 'visible' : 'hidden'}>{children}</Activity>
    </ViewContext>
  );
}
