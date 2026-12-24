// Set-up of a new flow case: gathers the body (the selected solids), the free stream and the reference quantities, then dispatches
// `create_cfd_case`. The grid and domain follow the chosen detail (`flowReference.ts`); the rest (regime, boundaries) keeps the command's named defaults; `update_cfd_case` edits them later.

import React, { useMemo, useState } from 'react';
import { useStore } from '@ui/store';
import { bodyBox, boxReference, flowGrid, solverTakes, TRUSTED_CELLS_PER_LENGTH, type FlowDetail } from './flowReference';
import { formatSignificant } from '@ui/panels/analysis/quantityFormat';
import { OptionSelect } from '@ui/panels/OptionSelect';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { PanelSection } from '@ui/panels/PanelParts';

interface FlowCaseFormProps {
  /** Id suggested for the new case. */
  suggestedId: string;
  onCreated(caseId: string): void;
  /** Open the form (no case yet); else it is a collapsed section. */
  startOpen: boolean;
}

const DETAILS: readonly FlowDetail[] = ['quick', 'detailed'];
const DETAIL_TEXT: Readonly<Record<FlowDetail, string>> = { quick: 'Quick look (minutes)', detailed: 'Detailed (hours)' };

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
  const clearSelection = useStore((s) => s.clearSelection);
  const [id, setId] = useState('');
  const [speed, setSpeed] = useState('30');
  const [altitude, setAltitude] = useState('0');
  const [alpha, setAlpha] = useState('0');
  const [area, setArea] = useState('');
  const [length, setLength] = useState('');
  const [detail, setDetail] = useState<FlowDetail>('quick');
  const [cells, setCells] = useState('');
  /** Why the last create was refused (the command's summary). */
  const [refusal, setRefusal] = useState('');
  // Reference quantities left empty: the box around the solids gives them.
  const document = useStore((s) => s.document);
  const body = useMemo(() => bodyBox(document, document.selection), [document]);
  const reference = body === null ? null : boxReference(body);
  const { selection } = document;
  const caseId = id.trim() === '' ? suggestedId : id.trim();
  const numbers = {
    speedMS: positive(speed),
    altitudeM: finiteOrZero(altitude),
    alphaDeg: finiteOrZero(alpha),
    areaM2: area.trim() === '' ? (reference?.areaM2 ?? null) : positive(area),
    lengthM: length.trim() === '' ? (reference?.lengthM ?? null) : positive(length),
    cells: cells.trim() === '' ? undefined : positive(cells),
  };
  const grid = body === null || numbers.lengthM === null ? null : flowGrid(body, numbers.lengthM, detail);
  const cellsPerLength = numbers.cells == null ? (grid?.cellsPerReferenceLength ?? null) : Math.round(numbers.cells);
  const fits =
    grid === null ||
    numbers.lengthM === null ||
    cellsPerLength === null ||
    solverTakes(grid.domain.box, numbers.lengthM / Math.max(1, cellsPerLength));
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
              : fits
                ? ''
                : numbers.cells === undefined
                  ? 'The solver uses cells of one size, and these parts are too long and thin for it: study a shorter piece of them.'
                  : 'That is more cells than the solver takes: use fewer cells per reference length.';
  /** Said before a run of hours, not after it. */
  const forcesOutOfReach = problem === '' && detail === 'detailed' && cellsPerLength !== null && cellsPerLength < TRUSTED_CELLS_PER_LENGTH;

  const create = (): void => {
    if (problem !== '' || numbers.speedMS === null || numbers.areaM2 === null || numbers.lengthM === null || grid === null) return;
    setRefusal('');
    dispatch(
      'create_cfd_case',
      {
        id: caseId,
        entityIds: selection,
        freestream: { speedMS: numbers.speedMS, altitudeM: numbers.altitudeM ?? 0, alphaDeg: numbers.alphaDeg ?? 0 },
        reference: { areaM2: numbers.areaM2, lengthM: numbers.lengthM },
        ...grid,
        ...(numbers.cells == null ? {} : { cellsPerReferenceLength: Math.round(numbers.cells) }),
      },
      {
        onResult: (result) => {
          if (!result.changed) return setRefusal(result.summary);
          // The model is now what is studied, not what is edited: no gizmo or edit bar over it.
          clearSelection();
          onCreated(caseId);
        },
      },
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
        <label className="field">
          <span className="field__label">Detail</span>
          <OptionSelect
            value={detail}
            options={DETAILS}
            label="Detail"
            optionLabel={(option) => DETAIL_TEXT[option]}
            testId="flow-detail"
            onChange={setDetail}
          />
        </label>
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
            placeholder={reference === null ? '' : `auto: ${formatSignificant(reference.areaM2)}`}
            onChange={setArea}
            testId="flow-area"
          />
          <LabeledInput
            label="Reference length (m)"
            type="number"
            value={length}
            placeholder={reference === null ? '' : `auto: ${formatSignificant(reference.lengthM)}`}
            onChange={setLength}
            testId="flow-length"
          />
          <LabeledInput
            label="Cells per length"
            type="number"
            value={cells}
            placeholder={grid === null ? '' : `auto: ${grid.cellsPerReferenceLength}`}
            onChange={setCells}
            testId="flow-cells"
          />
        </div>
      </details>
      <button type="button" className="btn btn--primary btn--sm" disabled={problem !== ''} onClick={create} data-testid="flow-create">
        Create study
      </button>
      {forcesOutOfReach && (
        <p className="analysis__hint" data-testid="flow-no-forces">
          These parts are long and thin: at {cellsPerLength} cells along their length the study shows where the air goes, but not drag and
          lift.
        </p>
      )}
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
