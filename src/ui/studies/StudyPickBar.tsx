// The bar above the tools while a study asks for faces: what to click, how the part is held or loaded there, and Add. Gathers input
// only; Add dispatches the condition as one `build_project`.

import React, { useCallback, useId } from 'react';
import { IconButton } from '@ui/panels/PanelParts';
import { CONDITION_COLORS } from '@ui/panels/analysis/analysisItems';
import { useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { useEscapeLayer } from '@ui/hooks/useEscapeLayer';
import {
  amountUnit,
  conditionActions,
  conditionProblem,
  type LoadDirection,
  type LoadKind,
  type PickPurpose,
  type SupportKind,
  type ThermalKind,
} from './pickedConditions';
import { canPin, editActions, editProblem } from './editCondition';

const TITLE: Readonly<Record<PickPurpose, { color: string; ask: string; add: string }>> = {
  support: { color: CONDITION_COLORS.constraint, ask: 'where the part is held', add: 'Add support' },
  load: { color: CONDITION_COLORS.load, ask: 'where the load acts', add: 'Add load' },
  thermal: { color: CONDITION_COLORS.temperature, ask: 'where heat enters or leaves', add: 'Add condition' },
};

interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly title: string;
}

const SUPPORTS: readonly Option<SupportKind>[] = [
  { value: 'fixed', label: 'Fixed', title: 'The face cannot move: welded, clamped, glued, bolted down' },
  { value: 'pinned', label: 'Pinned', title: 'Cannot move, can turn' },
  { value: 'symmetry', label: 'Symmetry', title: 'The part is mirrored at this face' },
];
const LOADS: readonly Option<LoadKind>[] = [
  { value: 'force', label: 'Force', title: 'A total force shared by the picked faces' },
  { value: 'pressure', label: 'Pressure', title: 'Pushes evenly into the picked faces' },
  { value: 'gravity', label: 'Own weight', title: 'Gravity on the whole part: no face needed' },
];
const THERMALS: readonly Option<ThermalKind>[] = [
  { value: 'temperature', label: 'Temperature', title: 'The face is kept at this temperature' },
  { value: 'surface_flux', label: 'Heat input', title: 'Heat flowing into the face' },
  { value: 'film', label: 'Air cooling', title: 'Convection to the surrounding air' },
];
const DIRECTIONS: readonly { value: LoadDirection; label: string }[] = [
  { value: 'into', label: 'Into the face' },
  { value: 'out', label: 'Away from the face' },
  { value: '-z', label: 'Down (−Z)' },
  { value: '+z', label: 'Up (+Z)' },
  { value: '+x', label: '+X' },
  { value: '-x', label: '−X' },
  { value: '+y', label: '+Y' },
  { value: '-y', label: '−Y' },
];

function Segmented<T extends string>(props: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}): React.ReactElement {
  return (
    <div className="segmented" role="group" aria-label={props.label}>
      {props.options.map(({ value, label, title }) => (
        <button
          key={value}
          type="button"
          className="segmented__btn"
          aria-pressed={props.value === value}
          title={title}
          onClick={() => props.onChange(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function AmountField({
  label,
  unit,
  value,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  onChange: (value: number) => void;
}): React.ReactElement {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span className="field__label">{label}</span>
      <span className="pick-bar__amount">
        <input
          id={id}
          type="number"
          step="any"
          defaultValue={value}
          onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
        />
        <span className="pick-bar__unit">{unit}</span>
      </span>
    </label>
  );
}

const STARTING_AMOUNT: Readonly<Record<LoadKind | ThermalKind, number>> = {
  force: 100,
  pressure: 1,
  gravity: 0,
  temperature: 80,
  surface_flux: 1000,
  film: 10,
};

export function StudyPickBar(): React.ReactElement | null {
  const analysisId = useStudyPickStore((s) => s.analysisId);
  const purpose = useStudyPickStore((s) => s.purpose);
  const faces = useStudyPickStore((s) => s.faces);
  const draft = useStudyPickStore((s) => s.draft);
  const editingId = useStudyPickStore((s) => s.editingId);
  const setDraft = useStudyPickStore((s) => s.setDraft);
  const stop = useStudyPickStore((s) => s.stop);
  const study = useStore((s) => (analysisId === null ? undefined : s.document.analysis?.cases[analysisId]));
  const cancel = useCallback(() => stop(), [stop]);
  useEscapeLayer(study !== undefined, cancel);
  if (study === undefined) return null;

  const { color, ask, add: addLabel } = TITLE[purpose];
  const add = editingId === null ? addLabel : 'Save';
  const weight = purpose === 'load' && draft.load === 'gravity';
  const problem = editingId === null ? conditionProblem(purpose, faces, draft) : editProblem(study, purpose, editingId, faces, draft);
  const unit = amountUnit(purpose, draft, study.unitSystem);
  const commit = (): void => {
    useStore
      .getState()
      .dispatch('build_project', {
        actions: editingId === null ? conditionActions(study, purpose, faces, draft) : editActions(study, purpose, editingId, faces, draft),
      });
    stop();
  };

  return (
    <div className="pick-bar" role="dialog" aria-label={add} data-testid="study-pick-bar">
      <div className="pick-bar__head">
        <span className="pick-bar__swatch" style={{ background: color }} aria-hidden="true" />
        <span className="pick-bar__title" role="status">
          {weight ? (
            <strong>The whole part pulls down with its own weight.</strong>
          ) : faces.length === 0 && editingId !== null ? (
            <>
              <strong>Change the values.</strong> Click faces to move it there.
            </>
          ) : faces.length === 0 ? (
            <>
              <strong>Click the faces</strong> {ask}.
            </>
          ) : (
            <>
              <strong>
                {faces.length} {faces.length === 1 ? 'face' : 'faces'} picked.
              </strong>{' '}
              Click another to add it, or again to remove it.
            </>
          )}
        </span>
        <IconButton icon="close" label="Cancel" onClick={cancel} />
      </div>
      <div className="pick-bar__fields">
        {purpose === 'support' && (
          <Segmented
            label="Kind of support"
            options={canPin(study) ? SUPPORTS : SUPPORTS.filter(({ value }) => value !== 'pinned')}
            value={draft.support}
            onChange={(support) => setDraft({ support })}
          />
        )}
        {purpose === 'load' && (
          <Segmented
            label="Kind of load"
            options={LOADS}
            value={draft.load}
            onChange={(load) => setDraft({ load, amount: STARTING_AMOUNT[load] })}
          />
        )}
        {purpose === 'thermal' && (
          <Segmented
            label="Kind of condition"
            options={THERMALS}
            value={draft.thermal}
            onChange={(thermal) => setDraft({ thermal, amount: STARTING_AMOUNT[thermal] })}
          />
        )}
        {purpose !== 'support' && !weight && (
          <AmountField
            key={purpose === 'load' ? draft.load : draft.thermal}
            label="Amount"
            unit={unit}
            value={draft.amount}
            onChange={(amount) => setDraft({ amount })}
          />
        )}
        {purpose === 'thermal' && draft.thermal === 'film' && (
          <AmountField label="Air at" unit="°C" value={draft.ambient} onChange={(ambient) => setDraft({ ambient })} />
        )}
        {purpose === 'load' && draft.load === 'force' && (
          <label className="field">
            <span className="field__label">Direction</span>
            <select value={draft.direction} onChange={(e) => setDraft({ direction: e.target.value as LoadDirection })}>
              {draft.direction === 'keep' && <option value="keep">As it is now</option>}
              {DIRECTIONS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="pick-bar__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={problem !== null}
            title={problem ?? add}
            data-testid="study-pick-add"
            onClick={commit}
          >
            {add}
          </button>
        </div>
      </div>
    </div>
  );
}
