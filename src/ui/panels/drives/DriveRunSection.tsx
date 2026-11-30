// Run the drives: simulate_motion detail "drives" (the per-sample electrical series and the energy ledger), then per motor the sizing
// (size_drive) and for the whole model the motion truth (check_motion_truth). The queries go through runPhysicsCommand (backend, else the
// in-page physics worker); a refusal is shown as the command wrote it.

import React, { useMemo, useState } from 'react';
import { useStore } from '@ui/store';
import { runPhysicsCommand } from '@ui/services/physicsCommand';
import { parseNumber } from '@ui/numberText';
import { FormError, StatusLine } from '@ui/panels/PanelParts';
import { PhysicsLedger } from '@ui/panels/PhysicsLedger';
import { readLedger } from '@ui/panels/motorSummary';
import { DriveRunCard } from './DriveRunCard';
import { TruthBadge } from './TruthBadge';
import {
  asDatasheetMotor,
  readDriveRuns,
  readSizing,
  readTruth,
  readWarnings,
  type DriveRunView,
  type SizingView,
  type TruthView,
} from './driveData';

const SAMPLES = 3000;
const DEFAULT_SECONDS = 5;

interface ModelSource {
  readonly dynamics: unknown;
  readonly entities: unknown;
}

interface RunResult {
  readonly runs: DriveRunView[];
  readonly data: unknown;
  /** The model the run read: a different one in the store means the numbers are stale. */
  readonly source: ModelSource;
}

export function DriveRunSection(): React.ReactElement {
  const [duration, setDuration] = useState('');
  const [ambient, setAmbient] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [result, setResult] = useState<RunResult | null>(null);
  const [sizing, setSizing] = useState<Readonly<Record<string, SizingView | string>>>({});
  const [truth, setTruth] = useState<{ readonly view: TruthView; readonly source: ModelSource } | null>(null);
  const ledger = useMemo(() => readLedger(result?.data), [result]);
  const typed = parseNumber(duration);
  const seconds = typed ?? DEFAULT_SECONDS;
  const typedDuration = typed === undefined ? {} : { duration: typed };
  const dynamics = useStore((state) => state.document.dynamics);
  const entities = useStore((state) => state.document.entities);
  const stale = result !== null && (result.source.dynamics !== dynamics || result.source.entities !== entities);
  const truthStale = truth !== null && (truth.source.dynamics !== dynamics || truth.source.entities !== entities);
  const ambientC = parseNumber(ambient);
  const ambientParam = ambientC === undefined ? {} : { ambientC };

  const run = async (): Promise<void> => {
    const source = { dynamics: useStore.getState().document.dynamics, entities: useStore.getState().document.entities };
    setBusy('run');
    setError('');
    setStatus(`Simulating ${seconds} s…`);
    const response = await runPhysicsCommand(
      'simulate_motion',
      { duration: seconds, detail: 'drives', energy: true, sampleRate: Math.min(1000, SAMPLES / seconds), ...ambientParam },
      setStatus,
    );
    setBusy('');
    const runs = readDriveRuns(response.data);
    setSizing({});
    setTruth(null);
    if (runs === null) {
      setResult(null);
      setStatus('');
      setError(response.summary);
      return;
    }
    setResult({ runs, data: response.data, source });
    setStatus(response.summary);
  };

  const size = async (motor: string): Promise<void> => {
    setBusy(`size-${motor}`);
    const response = await runPhysicsCommand('size_drive', {
      motor,
      ...(parseNumber(duration) === undefined ? {} : { duration: seconds }),
      ...ambientParam,
    });
    setBusy('');
    setSizing((previous) => ({ ...previous, [motor]: readSizing(response.data) ?? response.summary }));
  };

  const checkTruth = async (): Promise<void> => {
    const source = { dynamics: useStore.getState().document.dynamics, entities: useStore.getState().document.entities };
    setBusy('truth');
    setError('');
    const response = await runPhysicsCommand('check_motion_truth', { ...typedDuration }, setStatus);
    setBusy('');
    const view = readTruth(response.data);
    setTruth(view === null ? null : { view, source });
    if (view === null) setError(response.summary);
  };

  const warnings = readWarnings(result?.data);
  return (
    <div className="drive-run-section" data-testid="drive-run-section">
      <div className="physics-run">
        <label className="panel__row-meta" htmlFor="drive-duration">
          Duration (s)
        </label>
        <input
          id="drive-duration"
          className="physics-run__duration"
          type="number"
          placeholder="5"
          min={0.1}
          step={0.5}
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          data-testid="drive-duration"
        />
        <label className="panel__row-meta" htmlFor="drive-ambient">
          Ambient (°C)
        </label>
        <input
          id="drive-ambient"
          className="physics-run__duration"
          type="number"
          placeholder="25"
          value={ambient}
          onChange={(e) => setAmbient(e.target.value)}
          data-testid="drive-ambient"
        />
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={busy !== ''}
          onClick={() => void run()}
          data-testid="drive-simulate"
        >
          {busy === 'run' ? 'Simulating…' : 'Run drives'}
        </button>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          disabled={busy !== ''}
          onClick={() => void checkTruth()}
          data-testid="drive-check-truth"
        >
          {busy === 'truth' ? 'Checking…' : 'Check motion truth'}
        </button>
      </div>
      <FormError text={error} />
      {result === null && <StatusLine text={status} testId="drive-status" />}
      {truth !== null && (
        <>
          {truthStale && <StatusLine text="Stale: the model changed since this check." testId="drive-truth-stale" />}
          <TruthBadge truth={truth.view} />
        </>
      )}
      {result !== null && (
        <>
          {stale && <StatusLine text="Stale: the model changed since this run. Run the drives again." testId="drive-stale" />}
          {warnings.length > 0 && <StatusLine text={`⚠ ${warnings.join('; ')}`} testId="drive-warnings" />}
          {result.runs.map((entry) => (
            <DriveRunCard
              key={entry.id}
              run={entry}
              motor={asDatasheetMotor(dynamics?.motors[entry.id])}
              sizing={sizing[entry.id]}
              sizingBusy={busy === `size-${entry.id}`}
              onSize={() => void size(entry.id)}
            />
          ))}
          {ledger !== null && <PhysicsLedger ledger={ledger} />}
        </>
      )}
    </div>
  );
}
