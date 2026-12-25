import { describe, it, expect } from 'vitest';
import { createEmptyDocument } from '@core/model/types';
import type { AnalysisCase, ThermalSetup } from '@core/model/analysis';
import type { ThermalBcRecord } from '@core/model/thermalBc';
import { useStore } from '@ui/store';
import { buildSetupItems, analysisToDocument, loadValueText } from '@ui/panels/analysis/analysisItems';
import { parseSurface } from '@ui/panels/analysis/surfaceData';
import { localDispatch } from '../helpers/storeTestHelpers';

describe('analysis set-up items', () => {
  it('places supports, loads and thermal BCs at their target points with value labels', () => {
    useStore.getState().setDocument(createEmptyDocument());
    const boxId = localDispatch('add_box', { size: [10, 20, 30] }).affected[0]!;
    const analysisId = localDispatch('create_analysis', { name: 'Plate', analysisType: 'heat_steady' }).affected[0]!;
    localDispatch('set_part_idealization', { analysisId, entityId: boxId });
    const doc = useStore.getState().document;
    const base = doc.analysis!.cases[analysisId]!;
    const bc: ThermalBcRecord = {
      id: 'tb-1',
      name: 'hot face',
      bc: {
        kind: 'film',
        filmCoefficient: { value: 25, unit: 'W/m2K' },
        sinkTemperature: { value: 20, unit: 'degC' },
        target: { entityId: boxId, facesNear: [[5, 10, 30]] },
      },
    };
    const analysisCase: AnalysisCase = { ...base, thermal: { ...(base.thermal as ThermalSetup), bcs: { 'tb-1': bc }, bcOrder: ['tb-1'] } };
    const items = buildSetupItems(doc, analysisCase);
    expect(items.size).toBeGreaterThan(0);
    const drawn = items.thermal[0];
    expect(drawn?.points).toEqual([[5, 10, 30]]);
    expect(drawn?.label).toBe('h = 25 W/m2K, T∞ = 20 °C');
    expect(drawn?.color).toBe('#14b8a6');
  });

  it('stands supports and pressures on the surface: outward normal of the face, direction of an imposed displacement', () => {
    useStore.getState().setDocument(createEmptyDocument());
    const boxId = localDispatch('add_box', { size: [10, 20, 30] }).affected[0]!;
    const analysisId = localDispatch('create_analysis', { name: 'Block', analysisType: 'static' }).affected[0]!;
    localDispatch('set_part_idealization', { analysisId, entityId: boxId });
    const bounds = buildSetupItems(useStore.getState().document, useStore.getState().document.analysis!.cases[analysisId]!);
    const [cx, cy, cz] = bounds.center;
    const top: [number, number, number] = [cx, cy, cz + 15];
    const side: [number, number, number] = [cx - 5, cy, cz];
    localDispatch('add_fea_constraint', { analysisId, name: 'base', kind: 'fixed', target: { entityId: boxId, facesNear: [side] } });
    localDispatch('add_fea_constraint', {
      analysisId,
      name: 'jack',
      kind: 'displacement',
      dofs: { uz: 2 },
      target: { entityId: boxId, pointsNear: [[cx + 1, cy + 1, cz + 1]] },
    });
    localDispatch('add_fea_load', { analysisId, name: 'p', kind: 'pressure', magnitude: 1, target: { entityId: boxId, facesNear: [top] } });
    const doc = useStore.getState().document;
    const items = buildSetupItems(doc, doc.analysis!.cases[analysisId]!);
    expect(items.constraints[0]?.normals).toEqual([[-1, 0, 0]]);
    expect(items.constraints[0]?.direction).toBeNull();
    expect(items.constraints[1]?.direction).toEqual([0, 0, 1]);
    // inside the part: no bounding face, so away from the centre
    const inner = items.constraints[1]?.normals?.[0] ?? [0, 0, 0];
    expect(inner.map((value) => Number(value.toFixed(3)))).toEqual([0.577, 0.577, 0.577]);
    expect(items.loads[0]?.normals).toEqual([[0, 0, 1]]);
  });

  it('writes load values with the unit of the case unit system', () => {
    const load = { id: 'l', name: 'l', loadCase: 'LC1', category: 'limit', kind: 'pressure', magnitude: 2 } as const;
    expect(loadValueText(load, 'N-mm-t-s')).toBe('2 MPa');
    expect(
      loadValueText({ id: 'f', name: 'f', loadCase: 'LC1', category: 'limit', kind: 'force', vector: [0, 3, 4] }, 'lbf-in-slinch-s'),
    ).toBe('5 lbf');
    expect(
      loadValueText({ id: 'g', name: 'g', loadCase: 'LC1', category: 'limit', kind: 'gravity', vector: [0, 0, -9810] }, 'N-mm-t-s'),
    ).toBe('9.81 m/s²');
  });

  it('an inertial load reads as an acceleration and draws with the gravity glyph', () => {
    const inertial = { id: 'i', name: 'i', loadCase: 'LC1', category: 'limit', kind: 'inertial', vector: [0, 0, 19620] } as const;
    expect(loadValueText(inertial, 'N-mm-t-s')).toBe('19.62 m/s²');
    expect(loadValueText(inertial, 'N-m-kg-s')).toBe('19620 m/s²');
    useStore.getState().setDocument(createEmptyDocument());
    const boxId = localDispatch('add_box', { size: [10, 20, 30] }).affected[0]!;
    const analysisId = localDispatch('create_analysis', { name: 'Free', analysisType: 'static' }).affected[0]!;
    localDispatch('set_part_idealization', { analysisId, entityId: boxId });
    const doc = useStore.getState().document;
    const base = doc.analysis!.cases[analysisId]!;
    const withLoad: AnalysisCase = { ...base, loads: { i: inertial }, loadOrder: ['i'] };
    const drawn = buildSetupItems(doc, withLoad).loads[0];
    expect(drawn?.glyph).toBe('gravity');
    expect(drawn?.label).toBe('19.62 m/s²');
  });

  it('drops the peaks of results that no longer belong to the set-up', () => {
    useStore.getState().setDocument(createEmptyDocument());
    const analysisId = localDispatch('create_analysis', { name: 'Plate', analysisType: 'static' }).affected[0]!;
    const doc = useStore.getState().document;
    const peak = { value: 10, at: [1, 2, 3], entityId: '' };
    const solved = {
      ...doc.analysis!.cases[analysisId]!,
      results: { loadCases: [{ name: 'LC1', maxVonMises: peak, maxDisplacement: peak }] },
    } as unknown as AnalysisCase;
    expect(buildSetupItems(doc, solved).extremes).toHaveLength(2);
    expect(buildSetupItems(doc, solved, false).extremes).toEqual([]);
  });

  it('converts mesh coordinates to document units', () => {
    expect(analysisToDocument({ ...createEmptyDocument(), units: 'mm' }, 'N-m-kg-s')).toBe(1000);
    expect(analysisToDocument({ ...createEmptyDocument(), units: 'mm' }, 'N-mm-t-s')).toBe(1);
  });

  it('parses a surface answer and rejects an answer without one', () => {
    const data = {
      field: 'von_mises',
      unit: 'MPa',
      levels: [0, 1, 2],
      min: { value: 0, at: [0, 0, 0] },
      max: { value: 2, at: [0, 0, 0] },
      surface: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], values: [0, 1, 2], triangles: 1, truncated: false },
    };
    expect(parseSurface(data)?.triangles).toBe(1);
    expect(parseSurface({ ...data, surface: undefined })).toBeNull();
    expect(parseSurface({ ...data, surface: { ...data.surface, values: [1] } })).toBeNull();
  });
});
