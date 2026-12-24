// A material as a one-click chip: colour dot and name.

import React from 'react';

export function MaterialChip({ color, label, onPick }: { color: string; label: string; onPick: () => void }): React.ReactElement {
  return (
    <button type="button" className="study-material" onClick={onPick}>
      <span className="study-material__dot" style={{ background: color }} aria-hidden="true" />
      {label}
    </button>
  );
}
