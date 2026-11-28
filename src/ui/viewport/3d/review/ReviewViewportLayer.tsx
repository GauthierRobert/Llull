// In-Canvas layer of the model review: the active colour profile's tints, the live-data colour poll and the active section box's gizmo.

import { ProfileTintSync } from './ProfileTintSync';
import { SectionBoxGizmo } from './SectionBoxGizmo';
import { LiveColourSync } from '../twin/LiveColourSync';

export function ReviewViewportLayer(): React.ReactElement {
  return (
    <>
      <ProfileTintSync />
      <SectionBoxGizmo />
      <LiveColourSync />
    </>
  );
}
