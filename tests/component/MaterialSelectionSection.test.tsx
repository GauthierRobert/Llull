import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MaterialsPanel } from '@ui/panels/MaterialsPanel';
import { useStore } from '@ui/store';
import type { CadDocument } from '@core/model/types';
import { resetStore } from '../helpers/componentEntities';
import { liveSnapshot } from '../helpers/storeTestHelpers';
import { boxOf, libraryFile } from '../unit/materials/support';
import { step, syntheticDocument, withMaterial } from '../unit/selection/fixtures';
import { chartParams, compareParams, guideAxes, type SelectionForm } from '@ui/panels/materials/selectionParams';
import { plotAshby } from '@ui/panels/materials/selectionData';

const show = (doc: CadDocument): void => useStore.getState().hydrateLiveDocument(liveSnapshot(doc));
const SOURCE = { property: 'density', value: 1, unit: 'g/cm^3', basis: 'typical', citation: 'synthetic' } as const;

function selectionDocument(): CadDocument {
  const base = syntheticDocument();
  // typical basis -> unverified; no E -> excluded with the missing property
  const typical = withMaterial(base, 'syn_typ', [
    SOURCE,
    { property: 'E', value: 70, unit: 'GPa', basis: 'typical', citation: 'synthetic' },
  ]);
  return withMaterial(typical, 'syn_gap', [SOURCE]);
}

const form: SelectionForm = {
  candidates: ['a', 'b'],
  index: 'beam_strength',
  strengthProperty: 'Ftu',
  constraints: [
    { property: 'E', min: '50', max: '', unit: 'GPa' },
    { property: 'density', min: '', max: '', unit: 'g/cm^3' },
  ],
  pareto: true,
  xProperty: 'density',
  yProperty: 'Ftu',
};

beforeEach(() => resetStore());

function open(): void {
  show(selectionDocument());
  render(<MaterialsPanel />);
  fireEvent.click(screen.getByRole('button', { name: /Selection/ }));
}

describe('selection param gathering', () => {
  it('builds compare_materials and material_chart_data params', () => {
    expect(compareParams(form)).toEqual({
      materials: ['a', 'b'],
      objectives: [{ index: 'beam_strength', strengthProperty: 'Ftu' }],
      constraints: [{ property: 'E', min: { value: 50, unit: 'GPa' } }],
      pareto: true,
    });
    expect(guideAxes(form)).toEqual({ x: 'density', y: 'Ftu' });
    expect(chartParams(form)).toMatchObject({ x: { property: 'density' }, y: { property: 'Ftu' }, guides: ['beam_strength'] });
    expect(chartParams({ ...form, yProperty: 'E' })).not.toHaveProperty('guides');
  });
});

describe('Material selection section', () => {
  it('is hidden with fewer than two materials', () => {
    render(<MaterialsPanel />);
    expect(screen.queryByTestId('material-selection')).toBeNull();
  });

  it('ranks the candidates, flags unverified rows, lists exclusions and draws the Ashby chart with its guide', () => {
    open();
    for (const id of ['syn_a', 'syn_b', 'syn_typ', 'syn_gap']) fireEvent.click(screen.getByTestId(`selection-candidate-${id}`));
    fireEvent.click(screen.getByTestId('selection-run'));
    const ranking = screen.getByTestId('selection-ranking');
    expect(within(ranking).getByTestId('selection-row-syn_a')).toBeInTheDocument();
    expect(within(ranking).getByTestId('selection-unverified-syn_typ')).toHaveTextContent('Unverified');
    const excluded = within(ranking).getByTestId('selection-excluded-syn_gap');
    expect(excluded).toHaveTextContent('SEL_PROPERTY_MISSING');
    expect(excluded).toHaveTextContent('E');
    const chart = screen.getByTestId('ashby-chart');
    expect(within(chart).getByTestId('ashby-point-syn_a')).toBeInTheDocument();
    expect(within(chart).queryByTestId('ashby-point-syn_gap')).toBeNull();
    expect(within(chart).getByTestId('ashby-guide-beam_stiffness')).toBeInTheDocument();
  });

  it('shows the refusal summary of a rejected query and marks the answer stale after an edit', () => {
    open();
    fireEvent.click(screen.getByTestId('selection-candidate-syn_a'));
    fireEvent.click(screen.getByTestId('selection-add-constraint'));
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'bogus' } });
    fireEvent.change(screen.getByLabelText('Minimum'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('selection-run'));
    expect(screen.queryByTestId('selection-ranking')).toBeNull();
    expect(screen.getByText(/compare_materials/)).toBeInTheDocument();
    act(() => useStore.getState().hydrateLiveDocument(liveSnapshot(withMaterial(selectionDocument(), 'syn_new', [SOURCE]), 1)));
    expect(screen.getByTestId('selection-stale')).toBeInTheDocument();
  });

  it('flags candidates of a licensed-no-redistribution library', () => {
    const base = step(selectionDocument(), 'import_material_library', { library: libraryFile() });
    const libraries = base.materialLibraries ?? {};
    const imported: CadDocument = {
      ...base,
      materialLibraries: Object.fromEntries(
        Object.entries(libraries).map(([id, lib]) => [id, { ...lib, licence: 'licensed-no-redistribution' as const }]),
      ),
    };
    show(imported);
    render(<MaterialsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Selection/ }));
    fireEvent.click(screen.getByTestId('selection-candidate-aa7075_t6'));
    fireEvent.click(screen.getByTestId('selection-run'));
    expect(screen.getByTestId('selection-licensed-aa7075_t6')).toBeInTheDocument();
  });

  it('runs check_material_selection and the substitute what-if', () => {
    open();
    fireEvent.click(screen.getByTestId('selection-check-run'));
    expect(screen.getByTestId('selection-check-status')).toBeInTheDocument();
  });

  it('shows the mass what-if of a substitution without changing the document', () => {
    const { doc } = boxOf(selectionDocument(), 'syn_a');
    show(doc);
    render(<MaterialsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Selection/ }));
    fireEvent.change(screen.getByTestId('substitute-to'), { target: { value: 'syn_b' } });
    fireEvent.click(screen.getByTestId('substitute-run'));
    expect(screen.getByTestId('substitute-result')).toHaveTextContent('Mass');
    expect(useStore.getState().document.entities).toEqual(doc.entities);
  });
});

describe('plotAshby', () => {
  it('maps log-log points inside the frame and drops non-positive values', () => {
    const frame = { width: 100, height: 100, left: 10, right: 10, top: 10, bottom: 10 };
    const plot = plotAshby(
      {
        points: [
          { material: 'lo', x: 1, y: 10, unverified: false },
          { material: 'hi', x: 100, y: 1000, unverified: true },
          { material: 'bad', x: 0, y: 5, unverified: false },
        ],
        excluded: [],
        guides: [
          {
            case: 'tie_stiffness',
            slope: 1,
            through: 'hi',
            line: [
              [1, 10],
              [100, 1000],
            ],
          },
        ],
        xUnit: '',
        yUnit: '',
      },
      frame,
    );
    expect(plot.points.map((p) => p.material)).toEqual(['lo', 'hi']);
    const [lo, hi] = plot.points;
    expect(hi!.cx).toBeGreaterThan(lo!.cx);
    expect(hi!.cy).toBeLessThan(lo!.cy);
    expect(plot.guides).toHaveLength(1);
    expect(plot.xTicks.map((t) => t.value)).toContain(10);
  });
});
