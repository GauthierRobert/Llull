// Joint table of a solved contact / bolted-joint case: one row per bolt pretension and per contact pair, read from contact_report and
// check_contact (read-only). A row click selects the related entities and drops a beacon on the model (the shared panel focus).
// Separation / slip MARGINS need design loads and factors the document does not hold: they are the compute_margins `joint` rows.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { ListRow, PanelSection, StatusChip, StatusLine, type StatusTone } from '@ui/panels/PanelParts';
import { useFocusItem } from '@ui/hooks/useFocusItem';
import { useIsFocused } from '@ui/store/focusStore';
import { parseJoints, type BoltJointRow, type JointStatus, type JointUnits, type PairJointRow } from './jointData';
import { formatSignificant } from './quantityFormat';
import { useHostQuery } from './useHostQuery';

const TONES: Readonly<Record<JointStatus, StatusTone>> = { ok: 'ok', warn: 'warn', fail: 'bad' };
const percent = (fraction: number): string => `${formatSignificant(100 * fraction, 3)} %`;

function statusText(row: BoltJointRow | PairJointRow): string {
  if ('separated' in row && row.separated) return 'separated';
  return row.status === 'ok' ? 'ok' : (row.findings[0]?.code ?? row.status);
}

function BoltRow({ row, analysisCase, units }: { row: BoltJointRow; analysisCase: AnalysisCase; units: JointUnits }): React.ReactElement {
  const key = `analysis:joint:${row.pretensionId}`;
  const focused = useIsFocused(key);
  const focus = useFocusItem();
  const bolt = analysisCase.pretension?.bolts[row.pretensionId];
  return (
    <ListRow
      selected={focused}
      pressed={focused}
      label={`Show bolt ${row.name} on the model`}
      testId={`analysis-joint-bolt-${row.pretensionId}`}
      onSelect={() =>
        focus({
          key,
          label: `Bolt ${row.name}`,
          color: '#ff9f43',
          entityIds: bolt === undefined ? [] : [bolt.entityId],
          markers:
            bolt === undefined ? [] : [{ position: bolt.section.point, label: `${formatSignificant(row.axialForce)} ${units.force}` }],
        })
      }
    >
      <span className="analysis__row-text">
        <span className="analysis__row-line">
          <span className="panel__row-main">{row.name}</span>
          <StatusChip tone={TONES[row.status]} text={statusText(row)} testId={`analysis-joint-status-${row.pretensionId}`} />
        </span>
        <span className="analysis__item-detail">
          pretension {formatSignificant(row.preload)} {units.force} · bolt force {formatSignificant(row.axialForce)} {units.force} · clamp
          closed {row.closedFraction === null ? '—' : percent(row.closedFraction)}
        </span>
      </span>
    </ListRow>
  );
}

function PairRow({ row, units }: { row: PairJointRow; units: JointUnits }): React.ReactElement {
  const key = `analysis:joint:${row.pairId}`;
  const focused = useIsFocused(key);
  const focus = useFocusItem();
  return (
    <ListRow
      selected={focused}
      pressed={focused}
      label={`Show contact pair ${row.name} on the model`}
      testId={`analysis-joint-pair-${row.pairId}`}
      onSelect={() =>
        focus({
          key,
          label: `Contact ${row.name}`,
          color: '#ff9f43',
          entityIds: [row.slave, row.master].filter((id) => id !== ''),
          markers: [],
        })
      }
    >
      <span className="analysis__row-text">
        <span className="analysis__row-line">
          <span className="panel__row-main">{row.name}</span>
          <StatusChip tone={TONES[row.status]} text={statusText(row)} testId={`analysis-joint-status-${row.pairId}`} />
        </span>
        <span className="analysis__item-detail">
          closed {percent(row.closedFraction)} · sliding {percent(row.slidingFraction)} · p max{' '}
          {row.maxPressure === null ? '—' : `${formatSignificant(row.maxPressure)} ${units.stress}`} · slip {formatSignificant(row.maxSlip)}{' '}
          {units.length}
        </span>
      </span>
    </ListRow>
  );
}

/** Only for a solved nonlinear_static case with contact pairs or bolt pretensions. */
export function AnalysisJoints({
  analysisCase,
  refreshKey,
}: {
  analysisCase: AnalysisCase;
  refreshKey: unknown;
}): React.ReactElement | null {
  const jointed =
    analysisCase.type === 'nonlinear_static' &&
    ((analysisCase.contact?.pairOrder.length ?? 0) > 0 || analysisCase.pretension !== undefined);
  const params = jointed ? { analysisId: analysisCase.id } : null;
  const report = useHostQuery('contact_report', params, refreshKey);
  const check = useHostQuery('check_contact', params, refreshKey);
  if (!jointed) return null;
  const view =
    report.status === 'done' && !report.isError
      ? parseJoints(report.data, check.status === 'done' && !check.isError ? check.data : null)
      : null;
  return (
    <PanelSection
      title="Joints"
      hint="Bolted connections and contact pairs with their check results (contact_report, check_contact). Click a row to show it."
    >
      {report.status === 'loading' && <StatusLine text="Reading joints…" />}
      {report.status === 'done' && view === null && <StatusLine text={report.summary} testId="analysis-joints-summary" />}
      {view !== null && view.bolts.length + view.pairs.length === 0 && (
        <StatusLine text="No joint results." testId="analysis-joints-empty" />
      )}
      {view !== null && view.bolts.length + view.pairs.length > 0 && (
        <>
          <ul className="panel__list" aria-label="Joints" data-testid="analysis-joints">
            {view.bolts.map((row) => (
              <BoltRow key={row.pretensionId} row={row} analysisCase={analysisCase} units={view.units} />
            ))}
            {view.pairs.map((row) => (
              <PairRow key={row.pairId} row={row} units={view.units} />
            ))}
          </ul>
          <p className="analysis__hint" data-testid="analysis-joints-note">
            Separation and slip margins need design loads and factors: run compute_margins with criterion joint. Results are not approved.
          </p>
        </>
      )}
    </PanelSection>
  );
}
