// The safety factors the study must meet: asked with the loads, changed any time. Two numbers, in plain words.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { parseNumber } from '@ui/numberText';
import { CommitInput } from '@ui/panels/propertyFields';
import { useStore } from '@ui/store';

/** Study types whose answer compares a stress with the strength of the material. */
export const hasSafetyFactor = ({ type }: Pick<AnalysisCase, 'type'>): boolean => type === 'static' || type === 'thermo_static';

function FactorField({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }): React.ReactElement {
  return (
    <label className="analysis__factor">
      <span>{label}</span>
      <CommitInput
        className="props-text-input"
        label={label}
        value={String(value)}
        inputMode="decimal"
        onCommit={(raw) => {
          const parsed = parseNumber(raw);
          if (parsed !== undefined) onCommit(parsed);
        }}
      />
    </label>
  );
}

export function SafetyFactors({ study }: { study: AnalysisCase }): React.ReactElement {
  const { factors } = study;
  const set = (patch: { ultimate?: number; yield?: number }): void => {
    useStore.getState().dispatch('set_safety_factors', { analysisId: study.id, factors: { ...factors, ...patch } });
  };
  return (
    <div className="analysis__factors" role="group" aria-label="Required safety factor" data-testid="analysis-required-factors">
      <p className="analysis__line">Required safety factor</p>
      <FactorField label="Against bending for good" value={factors.yield} onCommit={(value) => set({ yield: value })} />
      <FactorField label="Against breaking" value={factors.ultimate} onCommit={(value) => set({ ultimate: value })} />
    </div>
  );
}
