// The bar above the tools while a motion asks for its axis: what to click, and what went wrong with the last click.

import React from 'react';
import { useEscapeLayer } from '@ui/hooks/useEscapeLayer';
import { IconButton } from '@ui/panels/PanelParts';
import { useAxisPickStore } from '@ui/store/axisPickStore';

export function AxisPickBar(): React.ReactElement | null {
  const picking = useAxisPickStore((s) => s.picking);
  const refused = useAxisPickStore((s) => s.refused);
  const stop = useAxisPickStore((s) => s.stop);
  useEscapeLayer(picking, stop);
  if (!picking) return null;
  return (
    <div className="pick-bar" role="dialog" aria-label="Choose the axis" data-testid="axis-pick-bar">
      <div className="pick-bar__head">
        <span className="pick-bar__title" role="status">
          {refused ? (
            <>
              <strong>That face has no axis.</strong> Click a round hole, a shaft or a flat face.
            </>
          ) : (
            <>
              <strong>Click the hole or shaft</strong> it moves on. A flat face gives the direction it points in.
            </>
          )}
        </span>
        <IconButton icon="close" label="Cancel" onClick={stop} />
      </div>
    </div>
  );
}
