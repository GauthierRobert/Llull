// Headline numbers of the solved results, first thing in the Results view.
// A tile with a location highlights it on the model.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { firstElasticFrequencyHz, lengthUnitName, stressUnitName } from '@cae/index';
import { KpiStrip, type Kpi, type StatusTone } from '@ui/panels/PanelParts';
import { completeThermal, type SetupItem, type SetupItems } from './analysisItems';
import { formatQuantities, formatSignificant } from './quantityFormat';
import { useFocusSetupItem } from './useFocusSetupItem';

const residualTone = (relative: number): StatusTone => (relative < 0.01 ? 'ok' : relative < 0.05 ? 'warn' : 'bad');

function resultKpis(analysisCase: AnalysisCase, items: SetupItems, focus: (item: SetupItem) => void): Kpi[] {
  const { results } = analysisCase;
  if (results === undefined) return [];
  const pin = (id: string): SetupItem | undefined => items.extremes.find((item) => item.id === id);
  const at = (id: string): { onClick?: () => void } => {
    const item = pin(id);
    return item === undefined ? {} : { onClick: () => focus(item) };
  };
  const kpis: Kpi[] = [];
  const loadCases = Array.isArray(results.loadCases) ? results.loadCases : [];
  const peak = [...loadCases].sort((a, b) => b.maxVonMises.value - a.maxVonMises.value)[0];
  if (peak !== undefined) {
    const stress = formatQuantities([peak.maxVonMises.value], stressUnitName(analysisCase.unitSystem));
    kpis.push({
      key: 'von-mises',
      label: 'Max von Mises',
      value: `${stress.texts[0]} ${stress.unit}`,
      sub: peak.name,
      ...at(`vm:${peak.name}`),
    });
  }
  const deepest = [...loadCases].sort((a, b) => b.maxDisplacement.value - a.maxDisplacement.value)[0];
  if (deepest !== undefined)
    kpis.push({
      key: 'displacement',
      label: 'Max displacement',
      value: `${formatSignificant(deepest.maxDisplacement.value)} ${lengthUnitName(analysisCase.unitSystem)}`,
      sub: deepest.name,
      ...at(`u:${deepest.name}`),
    });
  const thermal = completeThermal(results.thermal);
  if (thermal !== undefined) {
    const unit = thermal.temperatureScale === 'K' ? 'K' : '°C';
    kpis.push(
      { key: 'tmax', label: 'Hottest', value: `${formatSignificant(thermal.maxT.value)} ${unit}`, tone: 'bad', ...at('tmax') },
      { key: 'tmin', label: 'Coldest', value: `${formatSignificant(thermal.minT.value)} ${unit}`, ...at('tmin') },
      {
        key: 'heat-balance',
        label: 'Heat balance',
        value: `${formatSignificant(thermal.heatBalance.residualRel * 100, 2)} %`,
        sub: 'residual',
        tone: residualTone(Math.abs(thermal.heatBalance.residualRel)),
      },
    );
  }
  // The part drifting freely (about 0 Hz) is not a vibration.
  const frequency = firstElasticFrequencyHz(results.frequenciesHz ?? []);
  if (frequency !== undefined) kpis.push({ key: 'first-mode', label: 'First frequency', value: `${formatSignificant(frequency, 5)} Hz` });
  const factor = results.bucklingFactors?.[0];
  if (results.frequenciesHz === undefined && factor !== undefined)
    kpis.push({ key: 'first-mode', label: 'First buckling factor', value: `${formatSignificant(factor, 5)} ×` });
  return kpis;
}

interface AnalysisKpisProps {
  analysisCase: AnalysisCase;
  items: SetupItems;
}

export function AnalysisKpis({ analysisCase, items }: AnalysisKpisProps): React.ReactElement | null {
  const focus = useFocusSetupItem();
  const kpis = resultKpis(analysisCase, items, focus);
  if (kpis.length === 0) return null;
  return (
    <div className="analysis__headline" data-testid="analysis-headline">
      <KpiStrip label="Key results" items={kpis} />
    </div>
  );
}
