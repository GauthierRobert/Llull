// The body analysis: drag, power and CdA as the headline, the quantities behind them (frontal area, dynamic pressure, Reynolds) as
// rows with their meaning. Every tile / row highlights the body on the model with a value beacon.

import React from 'react';
import { boundsCenter } from '@core/geometry/bounds';
import { useFocusItem } from '@ui/hooks/useFocusItem';
import { useIsFocused } from '@ui/store/focusStore';
import { ListRow, type Kpi, KpiStrip } from '@ui/kit/PanelParts';
import { AERO_COLORS } from '@ui/viewport/3d/aero/aeroGeometry';
import { formatArea, formatQuantity } from '@ui/viewModel/aeroData';
import { formatSi } from '@lib/siText';
import type { BodyAnalysis } from './useAeroAnalysis';

interface ResultItem {
  key: string;
  label: string;
  value: string;
  /** Pill text on the model. */
  pill: string;
  color: string;
  hint: string;
}

function resultItems(analysis: BodyAnalysis): ResultItem[] {
  const { frontal, drag } = analysis;
  const items: ResultItem[] = [];
  if (frontal !== null) {
    const area = formatArea(frontal.areaM2);
    items.push({
      key: 'area',
      label: 'Frontal area',
      value: area,
      pill: `A = ${area}`,
      color: AERO_COLORS.area,
      hint: `± ${formatArea(frontal.uncertaintyM2)}, seen along the flow`,
    });
  }
  if (drag !== null) {
    const force = formatSi(drag.dragN, 'N');
    items.push({ key: 'drag', label: 'Drag force', value: force, pill: `D = ${force}`, color: AERO_COLORS.drag, hint: 'D = ½ ρ V² CdA' });
    items.push({
      key: 'cda',
      label: 'Drag area CdA',
      value: formatArea(drag.cdA),
      pill: `CdA = ${formatArea(drag.cdA)}`,
      color: AERO_COLORS.drag,
      hint: 'Cd x frontal area',
    });
    const power = formatSi(drag.powerW, 'W');
    items.push({
      key: 'power',
      label: 'Drag power',
      value: power,
      pill: `P = ${power}`,
      color: AERO_COLORS.drag,
      hint: 'Power to overcome drag, P = D V',
    });
    const q = formatSi(drag.dynamicPressurePa, 'Pa');
    items.push({ key: 'q', label: 'Dynamic pressure q', value: q, pill: `q = ${q}`, color: AERO_COLORS.wind, hint: '½ ρ V²' });
    if (drag.reynolds !== null)
      items.push({
        key: 're',
        label: 'Reynolds number',
        value: formatQuantity(drag.reynolds),
        pill: `Re = ${formatQuantity(drag.reynolds)}`,
        color: AERO_COLORS.wind,
        hint: 'Based on the body length along the flow',
      });
  }
  return items;
}

function useBodyFocus(analysis: BodyAnalysis): ((item: ResultItem) => void) | null {
  const focusItem = useFocusItem();
  const { bounds, bodyIds } = analysis;
  if (bounds === null && bodyIds.length === 0) return null;
  return (item) =>
    focusItem({
      key: `aero:${item.key}`,
      label: `${item.label} ${item.value}`,
      color: item.color,
      entityIds: bodyIds,
      markers: bounds === null ? [] : [{ position: boundsCenter(bounds), label: item.pill }],
    });
}

/** The headline: what the body costs to push through the air. The rest (area, q, Re) are the inputs behind it, listed as rows. */
const KPI_KEYS: readonly string[] = ['drag', 'power', 'cda'];

export function AeroBodyKpis({ analysis }: { analysis: BodyAnalysis }): React.ReactElement | null {
  const focus = useBodyFocus(analysis);
  const kpis: Kpi[] = KPI_KEYS.flatMap((key) => resultItems(analysis).filter((item) => item.key === key)).map((item) => ({
    key: item.key,
    label: item.label,
    value: item.value,
    sub: item.hint,
    ...(item.key === 'drag' ? { tone: 'bad' as const } : {}),
    ...(focus === null ? {} : { onClick: () => focus(item) }),
  }));
  return <KpiStrip items={kpis} label="Aerodynamic headline numbers" />;
}

function ResultRow({ item, focus }: { item: ResultItem; focus: ((item: ResultItem) => void) | null }): React.ReactElement {
  const focused = useIsFocused(`aero:${item.key}`);
  return (
    <ListRow
      testId={`aero-row-${item.key}`}
      selected={focused}
      swatch={item.color}
      label={`Show ${item.label} on the model`}
      onSelect={() => focus?.(item)}
    >
      <span className="panel__row-main">
        {item.label}
        <span className="aero__row-hint">{item.hint}</span>
      </span>
      <span className="panel__row-meta">{item.value}</span>
    </ListRow>
  );
}

export function AeroBodyRows({ analysis }: { analysis: BodyAnalysis }): React.ReactElement | null {
  const focus = useBodyFocus(analysis);
  const items = resultItems(analysis).filter((item) => !KPI_KEYS.includes(item.key));
  if (items.length === 0) return null;
  return (
    <ul className="panel__list" aria-label="Behind the numbers">
      {items.map((item) => (
        <ResultRow key={item.key} item={item} focus={focus} />
      ))}
    </ul>
  );
}
