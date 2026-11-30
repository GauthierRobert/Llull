// check_material_selection and the substitute_material what-if. Both are read-only queries; applying a swap stays assign_material.

import React, { useState } from 'react';
import { FormError, StatusChip, StatusLine } from '@ui/panels/PanelParts';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { runQuery } from '@ui/services/localQuery';
import { useStore } from '@ui/store';
import { significantNumber } from '@lib/compactNumber';
import { entityIdsByMaterial } from './materialUsage';
import { DESIGN_RULES, substituteParams } from './selectionParams';
import { parseCheck, parseSubstitute, type CheckView, type SubstituteView } from './selectionData';

export function SelectionCheck(): React.ReactElement {
  const [view, setView] = useState<{ check: CheckView | null; summary: string } | null>(null);
  const run = (): void => {
    const result = runQuery('check_material_selection');
    setView({ check: parseCheck(result.data), summary: result.summary });
  };
  const tone = view?.check?.status === 'pass' ? 'ok' : view?.check?.status === 'fail' ? 'bad' : 'warn';
  return (
    <div data-testid="selection-check">
      <button type="button" className="btn btn--sm" onClick={run} data-testid="selection-check-run">
        Check selection
      </button>
      {view !== null && view.check === null && <FormError text={view.summary} />}
      {view?.check != null && (
        <>
          <StatusChip tone={tone} text={view.check.status.toUpperCase()} testId="selection-check-status" />
          <ul className="selection__warnings" aria-label="Selection check items">
            {view.check.items.map((item, k) => (
              <li key={`${item.code}-${k}`}>
                {item.code}: {item.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function SelectionSubstitute({ strengthProperty }: { strengthProperty: string }): React.ReactElement | null {
  const materials = useStore((s) => s.document.materials);
  const entities = useStore((s) => s.document.entities);
  const order = useStore((s) => s.document.order);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rule, setRule] = useState('same_geometry');
  const [answer, setAnswer] = useState<{ view: SubstituteView | null; summary: string } | null>(null);
  const names = Object.keys(materials);
  const used = [...entityIdsByMaterial({ entities, order }).keys()];
  if (names.length < 2 || used.length === 0) return null;
  const source = used.includes(from) ? from : (used[0] ?? '');
  const target = names.includes(to) && to !== source ? to : (names.find((name) => name !== source) ?? '');
  const run = (): void => {
    const ids = entityIdsByMaterial({ entities, order }).get(source) ?? [];
    const result = runQuery('substitute_material', substituteParams(ids, source, target, rule, { strengthProperty }));
    setAnswer({ view: parseSubstitute(result.data), summary: result.summary });
  };
  return (
    <div data-testid="selection-substitute">
      <LabeledSelect
        label="Replace"
        value={source}
        options={used.map((n) => [n, n] as const)}
        onChange={setFrom}
        testId="substitute-from"
      />
      <LabeledSelect
        label="With"
        value={target}
        options={names.filter((n) => n !== source).map((n) => [n, n] as const)}
        onChange={setTo}
        testId="substitute-to"
      />
      <LabeledSelect label="Design rule" value={rule} options={DESIGN_RULES} onChange={setRule} testId="substitute-rule" />
      <button type="button" className="btn btn--sm" onClick={run} data-testid="substitute-run">
        What if
      </button>
      {answer !== null && answer.view === null && <FormError text={answer.summary} />}
      {answer?.view != null && (
        <div data-testid="substitute-result">
          <StatusLine
            text={`Mass ${significantNumber(answer.view.beforeG, 4)} g → ${significantNumber(answer.view.afterG, 4)} g (×${significantNumber(answer.view.massRatio, 3)}, ${answer.view.massMethod})${
              answer.view.stiffnessRatio === null ? '' : `; stiffness ×${significantNumber(answer.view.stiffnessRatio, 3)}`
            }`}
          />
          {answer.view.unverified && <StatusChip tone="warn" text="Unverified" testId="substitute-unverified" />}
          {answer.view.marginsNeedResolve && <p className="panel__section-hint">Margins need a re-solve.</p>}
        </div>
      )}
    </div>
  );
}
