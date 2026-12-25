// "Which bolt do I need?": the load on one bolt in, a size with its tightening torque out (size_bolt), one click to put it in the model.

import React, { useEffect, useMemo, useState } from 'react';
import { isRecord } from '@lib/isRecord';
import { parseNumber } from '@ui/numberText';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { PanelSection } from '@ui/panels/PanelParts';
import { useReadOnlyQuery } from '@ui/panels/useReadOnlyQuery';
import { formatSignificant } from '@ui/panels/analysis/quantityFormat';

const CLASSES: ReadonlyArray<readonly [string, string]> = [
  ['4.6', '4.6: mild steel'],
  ['8.8', '8.8: standard structural'],
  ['10.9', '10.9: high strength'],
  ['12.9', '12.9: highest strength'],
  ['A2-70', 'A2-70: stainless'],
];

interface SizedBolt {
  readonly size: string | null;
  readonly diameterDash: string;
  readonly torqueNm: number;
  readonly preloadN: number;
  /** Share of the allowed load in use, the worse of the two checks. */
  readonly use: number;
  readonly assumptions: readonly string[];
  readonly notCovered: readonly string[];
}

const numberOf = (value: unknown): number => (typeof value === 'number' ? value : 0);
const textsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function parseSizedBolt(data: unknown): SizedBolt | null {
  if (!isRecord(data) || typeof data['ok'] !== 'boolean') return null;
  const best = isRecord(data['recommended']) ? data['recommended'] : {};
  return {
    size: typeof best['size'] === 'string' ? best['size'] : null,
    diameterDash: typeof best['diameterDash'] === 'string' ? best['diameterDash'] : '',
    torqueNm: numberOf(best['torqueNm']),
    preloadN: numberOf(best['preloadN']),
    use: Math.max(numberOf(best['strengthUse']), numberOf(best['openingUse'])),
    assumptions: textsOf(data['assumptions']),
    notCovered: textsOf(data['notCovered']),
  };
}

export function BoltSizer({ onInsert }: { onInsert: (diameterDash: string) => void }): React.ReactElement {
  const [pull, setPull] = useState('');
  const [sideways, setSideways] = useState('');
  const [propertyClass, setPropertyClass] = useState('8.8');
  const [factor, setFactor] = useState('1.5');
  const { view, run, clear } = useReadOnlyQuery('size_bolt', parseSizedBolt);
  const params = useMemo(() => {
    const [tension, shear, safetyFactor] = [parseNumber(pull) ?? 0, parseNumber(sideways) ?? 0, parseNumber(factor)];
    if (tension < 0 || shear < 0 || tension + shear === 0 || safetyFactor === undefined || safetyFactor < 1) return null;
    return { tension: { value: tension, unit: 'N' }, shear: { value: shear, unit: 'N' }, propertyClass, safetyFactor };
  }, [pull, sideways, propertyClass, factor]);
  useEffect(() => {
    if (params === null) clear();
    else run(params);
  }, [params, run, clear]);

  return (
    <PanelSection title="Which bolt do I need?" testId="bolt-sizer">
      <p className="study-note">The force on one bolt: the total, divided by the bolts that share it.</p>
      <div className="panel__form">
        <LabeledInput label="Pull along the bolt (N)" type="number" value={pull} onChange={setPull} testId="bolt-pull" />
        <LabeledInput label="Sideways force (N)" type="number" value={sideways} onChange={setSideways} testId="bolt-sideways" />
        <LabeledSelect label="Strength class" value={propertyClass} options={CLASSES} onChange={setPropertyClass} testId="bolt-class" />
        <LabeledInput
          label="Safety factor"
          type="number"
          value={factor}
          onChange={setFactor}
          testId="bolt-factor"
          inputProps={{ min: 1, step: 0.1 }}
        />
      </div>
      {view !== null && (
        <div className="fastener-preview" role="status" data-testid="bolt-answer" data-ok={view.size !== null}>
          {view.size === null ? (
            <p>No bolt up to M24 of this class is enough. Use more bolts, or a stronger class.</p>
          ) : (
            <>
              <p>
                <strong>
                  {view.size}, class {propertyClass}
                </strong>{' '}
                uses {Math.round(view.use * 100)} % of what it may carry.
              </p>
              <p>Tighten to {formatSignificant(view.torqueNm, 2)} N·m (dry threads).</p>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => onInsert(view.diameterDash)}>
                Insert {view.size}…
              </button>
            </>
          )}
          <details>
            <summary>What this assumes</summary>
            <ul>
              {view.assumptions.map((line) => (
                <li key={line}>{line}</li>
              ))}
              <li>Not checked: {view.notCovered.join(', ')}</li>
            </ul>
          </details>
        </div>
      )}
    </PanelSection>
  );
}
