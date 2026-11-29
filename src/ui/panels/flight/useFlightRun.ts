// Flies one scenario for the panel: the verdict (flight_report) and the series + poses (run_flight). Both are read-only queries, the document
// is never touched. The answer is marked stale once the document changes (selection excepted).

import { useCallback, useState } from 'react';
import type { CadDocument } from '@core/model/types';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { runFlightQuery } from '@ui/services/flightRun';
import { parseFlightReport, parseFlightRun, type FlightReportView, type FlightRunView } from './flightData';

interface Outcome {
  readonly status: 'idle' | 'running' | 'done';
  readonly scenarioId: string;
  readonly run: FlightRunView | null;
  readonly report: FlightReportView | null;
  readonly summary: string;
  readonly source: CadDocument | null;
}

const IDLE: Outcome = { status: 'idle', scenarioId: '', run: null, report: null, summary: '', source: null };

export interface FlightRunState {
  readonly status: Outcome['status'];
  readonly scenarioId: string;
  readonly run: FlightRunView | null;
  readonly report: FlightReportView | null;
  /** The reason a run gave no result, or the engine's progress while it loads. */
  readonly summary: string;
  readonly stale: boolean;
  fly(scenarioId: string): void;
  clear(): void;
}

export function useFlightRun(): FlightRunState {
  const [outcome, setOutcome] = useState<Outcome>(IDLE);
  const document = useDocumentWithoutSelection();
  const fly = useCallback(
    (scenarioId: string): void => {
      const source = document;
      const progress = (status: string): void => setOutcome((current) => ({ ...current, summary: status }));
      setOutcome({ ...IDLE, status: 'running', scenarioId, source });
      void (async () => {
        const flown = await runFlightQuery('run_flight', { scenario: scenarioId, detail: 'poses' }, progress);
        const run = parseFlightRun(flown.data);
        const verdict = run === null ? null : await runFlightQuery('flight_report', { scenario: scenarioId }, progress);
        setOutcome({
          status: 'done',
          scenarioId,
          run,
          report: verdict === null ? null : parseFlightReport(verdict.data),
          summary: flown.summary,
          source,
        });
      })();
    },
    [document],
  );
  const clear = useCallback((): void => setOutcome(IDLE), []);
  const stale = outcome.source !== null && outcome.source !== document && outcome.status === 'done';
  return { ...outcome, stale, fly, clear };
}
