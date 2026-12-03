// Material selection (PHY-12): pick candidates, an index objective and constraints; compare_materials ranks them, material_chart_data draws the
// Ashby chart. Read-only queries on the live document: the document is never changed here (applying a choice is assign_material). Studies are
// saved by the CLI (`--save`); the spec defines no document slice for them, so none is stored here. The answer goes stale once the document changes.

import React, { useState } from 'react';
import { FormError, PanelSection, StatusLine } from '@ui/panels/PanelParts';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { runQuery } from '@ui/services/localQuery';
import { useStore } from '@ui/store';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import type { CadDocument } from '@core/model/types';
import { AshbyChart } from './AshbyChart';
import { SelectionRanking } from './SelectionRanking';
import { SelectionCheck, SelectionSubstitute } from './SelectionExtras';
import { parseChart, parseRanking, type ChartView, type RankingView } from './selectionData';
import {
  AXIS_PROPERTIES,
  INDEX_CASES,
  STRENGTH_PROPERTIES,
  chartParams,
  compareParams,
  guideAxes,
  isStrengthCase,
  type ConstraintDraft,
  type SelectionForm,
} from './selectionParams';

interface Answer {
  readonly summary: string;
  readonly ranking: RankingView | null;
  readonly chart: ChartView | null;
  readonly axes: { readonly x: string; readonly y: string };
  readonly source: CadDocument;
}

const NO_CONSTRAINT: ConstraintDraft = { property: 'density', min: '', max: '', unit: 'Mg/m^3' };
const propertyOptions = AXIS_PROPERTIES.map((p) => [p, p] as const);
const strengthOptions = STRENGTH_PROPERTIES.map((p) => [p, p] as const);

export function MaterialSelectionSection(): React.ReactElement | null {
  const materials = useStore((s) => s.document.materials);
  const libraries = useStore((s) => s.document.materialLibraries);
  const document = useDocumentWithoutSelection();
  const names = Object.keys(materials);
  const [form, setForm] = useState<SelectionForm>({
    candidates: [],
    index: 'beam_stiffness',
    strengthProperty: 'Fty',
    constraints: [],
    pareto: false,
    xProperty: 'density',
    yProperty: 'E',
  });
  const [answer, setAnswer] = useState<Answer | null>(null);
  if (names.length < 2) return null;

  const update = (patch: Partial<SelectionForm>): void => setForm((current) => ({ ...current, ...patch }));
  const candidates = form.candidates.filter((name) => names.includes(name));
  const toggle = (name: string): void =>
    update({ candidates: candidates.includes(name) ? candidates.filter((c) => c !== name) : [...candidates, name] });
  const setConstraint = (k: number, patch: Partial<ConstraintDraft>): void =>
    update({ constraints: form.constraints.map((c, i) => (i === k ? { ...c, ...patch } : c)) });
  const chooseIndex = (index: string): void => {
    const next = { ...form, index };
    const axes = guideAxes(next);
    update({ index, xProperty: axes.x, yProperty: axes.y });
  };

  const run = (): void => {
    const effective = { ...form, candidates };
    const ranked = runQuery('compare_materials', compareParams(effective));
    const plotted = runQuery('material_chart_data', chartParams(effective));
    setAnswer({
      summary: ranked.summary,
      ranking: parseRanking(ranked.data),
      chart: parseChart(plotted.data),
      axes: { x: form.xProperty, y: form.yProperty },
      source: document,
    });
  };

  const licensed = new Set(
    names.filter((name) => {
      const libraryId = materials[name]?.record?.libraryRef?.libraryId;
      return libraryId !== undefined && libraries?.[libraryId]?.licence === 'licensed-no-redistribution';
    }),
  );
  const stale = answer !== null && answer.source !== document;
  return (
    <PanelSection
      title="Selection"
      hint="Rank candidates by an Ashby performance index. Read-only: assign the winner from the list above."
      collapsible
      defaultOpen={false}
      testId="material-selection"
    >
      <fieldset className="selection__candidates" aria-label="Candidates">
        {names.map((name) => (
          <label key={name} className="loads-check">
            <input
              type="checkbox"
              checked={candidates.includes(name)}
              onChange={() => toggle(name)}
              data-testid={`selection-candidate-${name}`}
            />
            {materials[name]?.record?.designation ?? name}
          </label>
        ))}
      </fieldset>
      <LabeledSelect label="Objective" value={form.index} options={INDEX_CASES} onChange={chooseIndex} testId="selection-index" />
      {isStrengthCase(form.index) && (
        <LabeledSelect
          label="Strength property"
          value={form.strengthProperty}
          options={strengthOptions}
          onChange={(strengthProperty) => update({ strengthProperty, yProperty: strengthProperty })}
          testId="selection-strength"
        />
      )}
      {form.constraints.map((constraint, k) => (
        <div key={k} className="selection__constraint" data-testid={`selection-constraint-${k}`}>
          <LabeledSelect
            label="Constraint"
            value={constraint.property}
            options={propertyOptions}
            onChange={(property) => setConstraint(k, { property })}
          />
          <input
            aria-label="Minimum"
            placeholder="min"
            value={constraint.min}
            onChange={(e) => setConstraint(k, { min: e.target.value })}
          />
          <input
            aria-label="Maximum"
            placeholder="max"
            value={constraint.max}
            onChange={(e) => setConstraint(k, { max: e.target.value })}
          />
          <input aria-label="Unit" value={constraint.unit} onChange={(e) => setConstraint(k, { unit: e.target.value })} />
          <button type="button" className="btn btn--sm" onClick={() => update({ constraints: form.constraints.filter((_, i) => i !== k) })}>
            Remove
          </button>
        </div>
      ))}
      <div className="building-actions">
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => update({ constraints: [...form.constraints, NO_CONSTRAINT] })}
          data-testid="selection-add-constraint"
        >
          Add constraint
        </button>
        <label className="loads-check">
          <input
            type="checkbox"
            checked={form.pareto}
            onChange={(e) => update({ pareto: e.target.checked })}
            data-testid="selection-pareto"
          />
          Pareto set
        </label>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={candidates.length === 0}
          onClick={run}
          data-testid="selection-run"
        >
          Rank
        </button>
      </div>
      <div className="building-actions">
        <LabeledSelect
          label="Chart x"
          value={form.xProperty}
          options={propertyOptions}
          onChange={(xProperty) => update({ xProperty })}
          testId="selection-x"
        />
        <LabeledSelect
          label="Chart y"
          value={form.yProperty}
          options={propertyOptions}
          onChange={(yProperty) => update({ yProperty })}
          testId="selection-y"
        />
      </div>
      {answer !== null && (
        <>
          {answer.ranking === null ? <FormError text={answer.summary} /> : <StatusLine text={answer.summary} testId="selection-summary" />}
          {stale && (
            <p className="panel__section-hint" data-testid="selection-stale">
              The document changed: rank again.
            </p>
          )}
          {answer.ranking !== null && <SelectionRanking view={answer.ranking} licensed={licensed} />}
          {answer.chart !== null && <AshbyChart chart={answer.chart} xLabel={answer.axes.x} yLabel={answer.axes.y} />}
        </>
      )}
      <SelectionCheck />
      <SelectionSubstitute strengthProperty={form.strengthProperty} />
    </PanelSection>
  );
}
