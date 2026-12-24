// Set-up of a new flow case: gathers the body (the selected solids), the free stream and the reference quantities, then dispatches
// `create_cfd_case`. Everything else (regime, domain, boundaries) keeps the command's named defaults; `update_cfd_case` edits them later.

import React, { useState } from 'react';
import { useStore } from '@ui/store';
import { boxReference } from './flowReference';
import { formatSignificant } from '@ui/panels/analysis/quantityFormat';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { PanelSection } from '@ui/panels/PanelParts';

interface FlowCaseFormProps {
  /** Id suggested for the new case. */
  suggestedId: string;
  onCreated(caseId: string): void;
  /** Open the form (no case yet); else it is a collapsed section. */
  startOpen: boolean;
}

const positive = (text: string): number | null => {
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : null;
};

const finiteOrZero = (text: string): number | null => {
  const value = Number(text);
  return text.trim() === '' ? 0 : Number.isFinite(value) ? value : null;
};

export function FlowCaseForm({ suggestedId, onCreated, startOpen }: FlowCaseFormProps): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const selection = useStore((s) => s.document.selection);
  const [id, setId] = useState('');
  const [speed, setSpeed] = useState('30');
  const [altitude, setAltitude] = useState('0');
  const [alpha, setAlpha] = useState('0');
  const [area, setArea] = useState('');
  const [length, setLength] = useState('');
  const [cells, setCells] = useState('');
  /** Why the last create was refused (the command's summary). */
  const [refusal, setRefusal] = useState('');
  // Reference quantities left empty: the box around the solids gives them.
  const box = useStore((s) => {
    const reference = boxReference(s.document, s.document.selection);
    return reference === null ? '' : `${reference.areaM2} ${reference.lengthM}`;
  });
  const [boxArea, boxLength] = box === '' ? [null, null] : box.split(' ').map(Number);
  const caseId = id.trim() === '' ? suggestedId : id.trim();
  const numbers = {
    speedMS: positive(speed),
    altitudeM: finiteOrZero(altitude),
    alphaDeg: finiteOrZero(alpha),
    areaM2: area.trim() === '' ? (boxArea ?? null) : positive(area),
    lengthM: length.trim() === '' ? (boxLength ?? null) : positive(length),
    cells: cells.trim() === '' ? undefined : positive(cells),
  };
  const problem =
    selection.length === 0
      ? 'Select the parts the air flows around, on the model or in Objects.'
      : numbers.speedMS === null
        ? 'Speed must be a positive number.'
        : numbers.areaM2 === null || numbers.lengthM === null
          ? 'Reference area and length must be positive numbers.'
          : numbers.altitudeM === null || numbers.alphaDeg === null
            ? 'Altitude and angle of attack must be numbers.'
            : numbers.cells === null
              ? 'Cells per reference length must be a positive whole number or empty.'
              : '';

  const create = (): void => {
    if (problem !== '' || numbers.speedMS === null || numbers.areaM2 === null || numbers.lengthM === null) return;
    setRefusal('');
    dispatch(
      'create_cfd_case',
      {
        id: caseId,
        entityIds: selection,
        freestream: { speedMS: numbers.speedMS, altitudeM: numbers.altitudeM ?? 0, alphaDeg: numbers.alphaDeg ?? 0 },
        reference: { areaM2: numbers.areaM2, lengthM: numbers.lengthM },
        ...(numbers.cells === undefined || numbers.cells === null ? {} : { cellsPerReferenceLength: Math.round(numbers.cells) }),
      },
      { onResult: (result) => (result.changed ? onCreated(caseId) : setRefusal(result.summary)) },
    );
  };

  return (
    <PanelSection
      title="New flow study"
      collapsible
      defaultOpen={startOpen}
      hint={selection.length === 0 ? 'Air moves toward +X.' : `Air moves toward +X, around the ${selection.length} selected.`}
      testId="flow-new-case"
    >
      <div className="flow__inputs">
        <LabeledInput label="Speed (m/s)" type="number" value={speed} onChange={setSpeed} testId="flow-speed" />
      </div>
      <details className="new-item new-item--plain">
        <summary className="new-item__summary">More settings</summary>
        <div className="flow__inputs">
          <LabeledInput label="Name" type="text" value={id} placeholder={suggestedId} onChange={setId} testId="flow-case-id" />
          <LabeledInput label="Altitude (m)" type="number" value={altitude} onChange={setAltitude} testId="flow-altitude" />
          <LabeledInput label="Angle of attack (°)" type="number" value={alpha} onChange={setAlpha} testId="flow-alpha" />
          <LabeledInput
            label="Reference area (m²)"
            type="number"
            value={area}
            placeholder={boxArea == null ? '' : `auto: ${formatSignificant(boxArea)}`}
            onChange={setArea}
            testId="flow-area"
          />
          <LabeledInput
            label="Reference length (m)"
            type="number"
            value={length}
            placeholder={boxLength == null ? '' : `auto: ${formatSignificant(boxLength)}`}
            onChange={setLength}
            testId="flow-length"
          />
          <LabeledInput
            label="Cells per length"
            type="number"
            value={cells}
            placeholder="standard (128)"
            onChange={setCells}
            testId="flow-cells"
          />
        </div>
      </details>
      <button type="button" className="btn btn--primary btn--sm" disabled={problem !== ''} onClick={create} data-testid="flow-create">
        Create study
      </button>
      {refusal !== '' && (
        <p className="analysis__hint" role="status" data-testid="flow-create-refused">
          {refusal}
        </p>
      )}
      {problem !== '' && (
        <p className="analysis__hint" data-testid="flow-create-problem">
          {problem}
        </p>
      )}
    </PanelSection>
  );
}
