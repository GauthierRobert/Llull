// Flight browser (13 FLT): the flight scenarios of the document, "Fly" runs one with its controller in the loop (run_flight + flight_report,
// both read-only queries) and shows the verdict, headline metrics, tracking charts and a replay of the path drawn on the model (FlightOverlay).
// The document is never changed here: scenarios and controllers are made by their commands (add_flight_controller, define_flight_scenario).

import React, { useEffect, useState } from 'react';
import '@ui/styles/panels/flight.css';
import type { CadDocument } from '@core/model/types';
import { classNames } from '@ui/classNames';
import { useStore } from '@ui/store';
import { useFlightViewStore } from '@ui/store/flightViewStore';
import { FormError, ListRow, PanelEmpty, PanelHeader, PanelSection, StatusLine } from '@ui/panels/PanelParts';
import { flightLabel } from './flightDraft';
import { FlightSetup } from './FlightSetup';
import { FlightRotors } from './FlightRotors';
import { FlightResult } from './FlightResult';
import { useFlightRun } from './useFlightRun';

const NO_SCENARIOS: NonNullable<NonNullable<CadDocument['flight']>['scenarios']> = {};

export function FlightPanel({ className }: { className?: string }): React.ReactElement {
  const scenarios = useStore((s) => s.document.flight?.scenarios) ?? NO_SCENARIOS;
  const ids = Object.keys(scenarios);
  const [picked, setPicked] = useState<string | null>(null);
  const selectedId = picked !== null && Object.hasOwn(scenarios, picked) ? picked : (ids[0] ?? null);
  const scenario = selectedId === null ? undefined : scenarios[selectedId];
  const labelOf = (id: string): string => {
    const own = scenarios[id];
    return own === undefined ? id : flightLabel(own);
  };
  const controlled = useStore((s) => Object.keys(s.document.flight?.controllers ?? {}).length > 0);
  const flight = useFlightRun();
  const shown = useFlightViewStore((s) => s.shown);
  const setShown = useFlightViewStore((s) => s.setShown);
  const publish = useFlightViewStore((s) => s.publish);
  const path = flight.run?.path;

  useEffect(() => {
    publish(path ?? []);
  }, [publish, path]);
  useEffect(() => () => useFlightViewStore.getState().publish([]), []);

  const running = flight.status === 'running';
  const refused = flight.status === 'done' && flight.run === null;
  return (
    <aside className={classNames('panel', className)} aria-label="Flight" data-testid="flight-panel">
      <PanelHeader title="Flight" count={ids.length} countLabel={`${ids.length} flight scenarios`} />
      <FlightRotors />
      {scenario === undefined || selectedId === null ? (
        <>
          <FlightSetup />
          <PanelSection collapsible defaultOpen={false} title="Other vehicles" testId="flight-more">
            <PanelEmpty
              compact
              icon="aero"
              message="For a vehicle that already has its joints, rotors or wings."
              actions={[
                {
                  label: 'Add controller',
                  command: 'add_flight_controller',
                  hint: 'The autopilot of a vehicle that is already a rigid body',
                },
                { label: 'Define scenario', command: 'define_flight_scenario', hint: 'Where to fly, how long, in what wind' },
              ]}
            />
          </PanelSection>
        </>
      ) : (
        <>
          <PanelSection title="Scenarios" count={ids.length} countLabel={`${ids.length} flight scenarios`}>
            {ids.map((id) => (
              <ListRow key={id} selected={id === selectedId} testId={`flight-scenario-${id}`} onSelect={() => setPicked(id)}>
                <span className="panel__row-main">{labelOf(id)}</span>
                <span className="panel__row-meta">
                  {scenarios[id]?.durationS ?? 0} s · {scenarios[id]?.controllerId === null ? 'no autopilot' : 'autopilot'}
                </span>
              </ListRow>
            ))}
          </PanelSection>
          <div className="flight__actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={running}
              onClick={() => flight.fly(selectedId)}
              data-testid="flight-fly"
            >
              {running ? 'Flying…' : `Fly: ${labelOf(selectedId)}`}
            </button>
            <label className="loads-check">
              <input type="checkbox" checked={shown} onChange={(event) => setShown(event.target.checked)} data-testid="flight-shown" />
              Show path on model
            </label>
          </div>
          {controlled && <FlightSetup />}
          {running && <StatusLine text={flight.summary === '' ? 'Flying the scenario…' : flight.summary} testId="flight-progress" />}
          {refused && <FormError text={flight.summary} />}
          {flight.run !== null && flight.status === 'done' && <FlightResult run={flight.run} report={flight.report} stale={flight.stale} />}
        </>
      )}
    </aside>
  );
}
