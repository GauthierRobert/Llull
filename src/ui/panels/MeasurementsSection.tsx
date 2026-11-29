// Stored measurements (EN7): every `add_measurement` record with the value it reads now (associative: it follows its entities), a status flag
// for dangling / invalid references and a delete button. Presentation only: delete is one dispatch of delete_measurement.

import React, { useMemo } from 'react';
import { Icon } from '@ui/components/Icon';
import { PanelSection } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';
import { measurementRows } from '@core/commands/measurements/measurementRows';

export function MeasurementsSection(): React.ReactElement | null {
  const dispatch = useStore((s) => s.dispatch);
  const document = useStore((s) => s.document);
  const rows = useMemo(() => measurementRows(document), [document]);
  if (rows.length === 0) return null;
  return (
    <PanelSection title="Measurements" count={rows.length} countLabel={`${rows.length} measurements`}>
      <ul className="panel__list" aria-label="Measurement list">
        {rows.map((row) => (
          <li key={row.id} className="measurement-row" data-status={row.status}>
            <span className="measurement-row__name" title={row.problem ?? row.id}>
              {row.name}
            </span>
            <span className="measurement-row__kind">{row.kind}</span>
            <span className="measurement-row__value">{row.display}</span>
            <button
              type="button"
              className="icon-btn icon-btn--danger"
              aria-label={`Delete measurement ${row.name}`}
              title="Delete this measurement"
              onClick={() => dispatch('delete_measurement', { ids: [row.id] })}
            >
              <Icon name="trash" size={13} />
            </button>
          </li>
        ))}
      </ul>
    </PanelSection>
  );
}
