// Live readings (RV-M7): the numbers behind the colours. Lists every bound entity's latest reading (live, or at the replay head) from the
// viewport's sample_live_values poll, highest first, each placed on the active colour map's scale; a row selects its entity.

import React from 'react';
import { KpiStrip, PanelEmpty, PanelSection } from '@ui/kit/PanelParts';
import { useStore } from '@ui/store';
import { useTwinPlaybackStore } from '@ui/store/twinPlaybackStore';
import { legendGradient, legendOf } from '@ui/viewModel/liveTints';
import { readingsView, type ReadingView } from './twinView';

const formatValue = (value: number | null): string =>
  value === null ? '—' : Number.isInteger(value) ? String(value) : value.toPrecision(4).replace(/\.?0+$/, '');

function ReadingRow({ reading, gradient }: { reading: ReadingView; gradient: string | null }): React.ReactElement {
  const select = useStore((s) => s.select);
  const selected = useStore((s) => s.document.selection.includes(reading.entityId));
  const state = reading.value === null ? 'no data' : reading.stale ? 'stale' : reading.outOfRange ? 'outside the colour range' : null;
  return (
    <li>
      <button
        type="button"
        className="twin-reading"
        aria-pressed={selected}
        title={`Select ${reading.label}`}
        data-testid={`twin-reading-${reading.entityId}`}
        onClick={() => select([reading.entityId])}
      >
        <i className="twin-reading__swatch" style={{ background: reading.colour ?? 'transparent' }} aria-hidden="true" />
        <span className="twin-reading__who">
          <span className="twin-reading__name">{reading.label}</span>
          <span className="twin-reading__tag">
            {reading.tag}
            {state !== null && <span className="twin-reading__state"> · {state}</span>}
          </span>
        </span>
        {gradient !== null && reading.position !== null && (
          <span className="twin-reading__scale" style={{ background: gradient }} aria-hidden="true">
            <span className="twin-reading__mark" style={{ left: `${(reading.position * 100).toFixed(1)}%` }} />
          </span>
        )}
        <span className="twin-reading__value" data-testid={`twin-reading-value-${reading.entityId}`}>
          {formatValue(reading.value)}
        </span>
      </button>
    </li>
  );
}

export function LiveReadingsSection(): React.ReactElement {
  const twin = useStore((s) => s.document.twin);
  const entities = useStore((s) => s.document.entities);
  const status = useTwinPlaybackStore((s) => s.sampleStatus);
  const map = twin?.activeColourMapId === undefined ? undefined : twin.colourMaps[twin.activeColourMapId];
  const legend = map === undefined ? null : legendOf(map);
  const view = readingsView(status?.rows ?? [], map, (id) => entities[id]?.name ?? id);
  const replay = twin?.playback !== undefined;
  return (
    <PanelSection
      title="Readings"
      count={view.rows.length}
      countLabel={`${view.rows.length} readings`}
      testId="twin-readings"
      hint={replay ? 'Values at the replay head.' : 'Latest values, refreshed every second.'}
    >
      {view.rows.length === 0 ? (
        <PanelEmpty
          compact
          icon="zap"
          message="No readings yet."
          hint="Bind tags and turn on a colour map; readings come from the desktop app's backend."
        />
      ) : (
        <>
          <KpiStrip
            label="Readings summary"
            items={[
              { key: 'twin-max', label: 'Highest', value: formatValue(view.max) },
              { key: 'twin-min', label: 'Lowest', value: formatValue(view.min) },
              {
                key: 'twin-stale',
                label: 'Stale / no data',
                value: String(view.stale + view.noData),
                tone: view.stale + view.noData > 0 ? 'warn' : 'ok',
              },
            ]}
          />
          <ul className="twin-readings" aria-label="Readings, highest first">
            {view.rows.map((reading) => (
              <ReadingRow key={reading.key} reading={reading} gradient={legend === null ? null : legendGradient(legend)} />
            ))}
          </ul>
        </>
      )}
    </PanelSection>
  );
}
