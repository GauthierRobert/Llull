// Roof / wind loads → read-only structural checks (frames, bracing, foundations, crane runways; click selects) and
// design_portal_frames / design_purlins.

import React, { useEffect, useState } from 'react';
import { useStore } from '@ui/store';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { runQuery } from '@ui/services/localQuery';
import type { BuildingModel } from '@aec/index';
import { getCommand } from '@core/commands/registry';
import { KpiStrip, ListRow, PanelSection, StatusChip, StatusLine, type Kpi } from '@ui/kit/PanelParts';
import { useFocusItem } from '@ui/hooks/useFocusItem';
import { useIsFocused } from '@ui/store/focusStore';
import { useStructuralOverlayStore } from '@ui/store/structuralOverlayStore';
import { memberFocus } from './structuralFocus';
import {
  UTILISATION_COLORS,
  UTILISATION_LEGEND,
  toUtilisationMarks,
  utilisationBand,
  utilisationColor,
} from '@ui/viewModel/building/utilisationColor';
import { allRows, isFailing, isRefused, toWarnings, worstRows, type ReportRow } from '@ui/viewModel/building/structuralReport';
import { LabeledInput } from '@ui/kit/LabeledInput';
import { RatioBar } from '@ui/panels/RatioBar';

interface Report {
  readonly summary: string;
  readonly rows: ReadonlyArray<ReportRow>;
  /** Every row: the KPIs and the model colouring (rows is the worst few the list shows). */
  readonly all: ReadonlyArray<ReportRow>;
  readonly warnings: ReadonlyArray<string>;
  readonly building: BuildingModel | undefined;
}

const CHECKS = [
  { command: 'check_portal_frames', label: 'Check frames', testId: 'frame-check' },
  { command: 'check_bracing', label: 'Bracing', testId: 'bracing-check' },
  { command: 'check_purlins', label: 'Purlins', testId: 'purlin-check' },
  { command: 'check_foundations', label: 'Foundations', testId: 'foundation-check' },
  { command: 'check_crane_runways', label: 'Runways', testId: 'runway-check' },
  { command: 'check_steel_members', label: 'Steel members', testId: 'steel-members-check' },
  { command: 'check_pipe_supports', label: 'Pipe supports', testId: 'pipe-support-check' },
] as const;

type CheckCommand = (typeof CHECKS)[number]['command'];

/**
 * The load form is shared by every check; each command receives only the keys it declares (the registry rejects unknown params).
 * `deadLoad` (frames, bracing, foundations) is the whole roof including purlins; `roofDeadLoad` (purlins) is the build-up they carry,
 * their own self-weight added by the command: two quantities, two fields.
 */
function declaredLoads(command: string, loads: Record<string, number>): Record<string, number> {
  const declared = getCommand(command)?.paramsSchema.properties ?? {};
  return Object.fromEntries(Object.entries(loads).filter(([key]) => key in declared));
}

/** Multi-storey / rack check: its loads come from the model (slabs, equipment, pipes), not the form. */
const loadsFromModel: ReadonlySet<CheckCommand> = new Set(['check_steel_members', 'check_pipe_supports']);

const BAND_TONE = { ok: 'ok', warn: 'warn', fail: 'bad', refused: 'warn' } as const;

/** The bars share one scale: 1.25 × the limit, or the worst computed utilisation when it is higher, so overloads still compare. */
function barSpan(rows: readonly ReportRow[]): number {
  return rows.filter((row) => !isRefused(row)).reduce((span, row) => Math.max(span, row.utilisation), 1.25);
}

function MemberRow({ row, span }: { row: ReportRow; span: number }): React.ReactElement {
  const document = useDocumentWithoutSelection();
  const focusItem = useFocusItem();
  const focus = memberFocus(document, row);
  const failing = isFailing(row);
  const refused = isRefused(row);
  return (
    <ListRow
      buttonTestId="frame-check-row"
      swatch={utilisationColor(row.utilisation, !failing, refused)}
      selected={useIsFocused(focus.key)}
      onSelect={() => focusItem(focus)}
    >
      <StatusChip tone={refused ? 'warn' : failing ? 'bad' : 'ok'} text={refused ? 'REFUSED' : failing ? 'FAIL' : 'OK'} />
      <span className="panel__row-main" title={row.label}>
        {row.label}
      </span>
      {!refused && (
        <RatioBar
          ratio={row.utilisation}
          span={span}
          limit={1}
          tone={BAND_TONE[utilisationBand(row.utilisation, !failing)]}
          label={`utilisation ${row.utilisation.toFixed(2)}`}
        />
      )}
      <span className="panel__row-meta structural-row__value">{row.detail !== '' ? row.detail : row.utilisation.toFixed(2)}</span>
    </ListRow>
  );
}

/** Max computed utilisation, failing and refused members of a check, as the panel's headline (a refused row is not a utilisation). */
function utilisationKpis(rows: readonly ReportRow[]): Kpi[] {
  const worst = rows.filter((row) => !isRefused(row)).reduce((max, row) => Math.max(max, row.utilisation), 0);
  const failing = rows.filter(isFailing).length;
  const refused = rows.filter(isRefused).length;
  return [
    { key: 'max-ur', label: 'Max utilisation', value: worst.toFixed(2), tone: BAND_TONE[utilisationBand(worst)] },
    { key: 'failing', label: 'Failing', value: `${failing} / ${rows.length}`, tone: failing > 0 ? 'bad' : 'ok' },
    ...(refused > 0 ? [{ key: 'refused', label: 'Refused', value: `${refused} / ${rows.length}`, tone: 'warn' as const }] : []),
  ];
}

function OverlayToggle(): React.ReactElement {
  const shown = useStructuralOverlayStore((s) => s.shown);
  const setShown = useStructuralOverlayStore((s) => s.setShown);
  return (
    <div className="building-inline-form" data-testid="utilisation-legend">
      <label className="loads-check">
        <input type="checkbox" checked={shown} onChange={(event) => setShown(event.target.checked)} data-testid="utilisation-shown" />
        Colour members on the model
      </label>
      <span className="utilisation-legend">
        {UTILISATION_LEGEND.map(({ band, text }) => (
          <span key={band} className="panel__row-meta">
            <span className="panel__swatch" style={{ background: UTILISATION_COLORS[band], display: 'inline-block' }} aria-hidden="true" />{' '}
            {text}
          </span>
        ))}
      </span>
    </div>
  );
}

export function StructuralSection(): React.ReactElement {
  const building = useStore((s) => s.document.building);
  const dispatch = useStore((s) => s.dispatch);
  const [deadLoad, setDeadLoad] = useState('0.5');
  const [purlinBuildUp, setPurlinBuildUp] = useState('0.3');
  const [snowLoad, setSnowLoad] = useState('0.8');
  const [windPressure, setWindPressure] = useState('0');
  const [computed, setReport] = useState<Report | null>(null);
  const report = computed !== null && computed.building === building ? computed : null;
  const span = report === null ? 1.25 : barSpan(report.rows);
  const setMarks = useStructuralOverlayStore((s) => s.setMarks);
  useEffect(() => {
    setMarks(report === null ? [] : toUtilisationMarks(report.all, building));
  }, [report, building, setMarks]);
  useEffect(() => () => setMarks([]), [setMarks]);
  const loads = {
    deadLoad: Number(deadLoad),
    roofDeadLoad: Number(purlinBuildUp),
    snowLoad: Number(snowLoad),
    windPressure: Number(windPressure),
  };

  const runCheck = (command: CheckCommand): void => {
    const result = runQuery(command, loadsFromModel.has(command) ? {} : declaredLoads(command, loads));
    setReport({
      summary: result.summary,
      rows: worstRows(result.data),
      all: allRows(result.data),
      warnings: toWarnings(result.data),
      building,
    });
  };

  return (
    <PanelSection
      title="Structural check"
      step={3}
      hint="Enter the design loads, then verify. Click a result to select that member in the model."
      collapsible
      testId="building-structure"
    >
      <div className="building-inline-form">
        <LabeledInput
          label="Roof dead load (kN/m²)"
          title="Whole roof dead load incl. purlins and services, kN/m² (frames, bracing, foundations)"
          type="number"
          value={deadLoad}
          onChange={setDeadLoad}
        />
        <LabeledInput
          label="Purlin build-up (kN/m²)"
          title="Sheeting, insulation and services carried by the purlins, kN/m²; purlin self-weight is added (purlin check and design)"
          type="number"
          value={purlinBuildUp}
          onChange={setPurlinBuildUp}
        />
        <LabeledInput label="Snow load (kN/m²)" title="Snow load, kN/m²" type="number" value={snowLoad} onChange={setSnowLoad} />
        <LabeledInput
          label="Wind pressure qp (kN/m²)"
          title="Peak velocity pressure qp, kN/m² (0 = no wind)"
          type="number"
          value={windPressure}
          onChange={setWindPressure}
        />
      </div>
      <p className="building-subhead">Verify (read-only, the model is not changed)</p>
      <div className="building-inline-form">
        {CHECKS.map((check) => (
          <button
            key={check.command}
            type="button"
            className={`btn btn--sm ${check.command === 'check_portal_frames' ? 'btn--primary' : 'btn--ghost'}`}
            onClick={() => runCheck(check.command)}
            data-testid={check.testId}
          >
            {check.label}
          </button>
        ))}
      </div>
      <p className="building-subhead">Auto-size (changes member sizes · Ctrl Z to undo)</p>
      <div className="building-inline-form">
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => dispatch('design_portal_frames', declaredLoads('design_portal_frames', loads))}
          data-testid="frame-design"
        >
          Design frames
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => dispatch('design_purlins', declaredLoads('design_purlins', loads))}
          data-testid="purlin-design"
        >
          Design purlins
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => dispatch('design_footings', declaredLoads('design_footings', loads))}
          data-testid="footing-design"
        >
          Design footings
        </button>
      </div>
      {report !== null && (
        <>
          <KpiStrip items={utilisationKpis(report.all)} label="Structural summary" />
          {report.rows.some(isFailing) && (
            <p className="building-subhead" role="note" data-testid="frame-check-next-step">
              Some members fail: use Auto-size above to up-size them, then verify again.
            </p>
          )}
          <OverlayToggle />
          <details className="building-report">
            <summary>Full check report</summary>
            <StatusLine text={report.summary} testId="frame-check-summary" />
          </details>
          <ul className="panel__list" aria-label="Utilisations">
            {report.rows.map((row) => (
              <MemberRow key={row.key} row={row} span={span} />
            ))}
          </ul>
          {report.warnings.length > 0 && (
            <ul className="panel__list building-warnings" aria-label="Warnings">
              {report.warnings.map((warning) => (
                <li key={warning} className="panel__row panel__row-meta" role="note">
                  {warning}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </PanelSection>
  );
}
