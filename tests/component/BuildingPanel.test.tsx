import { resetStore } from '../helpers/componentEntities';
import { describe, it, expect, beforeEach, vi, type MockInstance } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { useStore, useViewportStore } from '@ui/store';
import { BuildingPanel } from '@ui/panels/building/BuildingPanel';
import { localDispatch, spyDispatch } from '../helpers/storeTestHelpers';
import * as localQuery from '@ui/services/localQuery';
import { xy, xyz } from '../helpers/xy';

beforeEach(() => {
  resetStore();
});

/** Stubs object URLs and anchor clicks so exports run without a browser download. */
function stubDownloads(): { createObjectURL: ReturnType<typeof vi.fn>; click: MockInstance } {
  const createObjectURL = vi.fn(() => 'blob:x');
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  return { createObjectURL, click };
}

describe('BuildingPanel', () => {
  it('shows the empty state and dispatches starter templates', () => {
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    expect(screen.getByText('No building yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zoom to building' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Starter house' }));
    fireEvent.click(screen.getByRole('button', { name: 'Starter office' }));
    expect(dispatch.mock.calls).toEqual([
      ['add_building_template', { template: 'house' }],
      ['add_building_template', { template: 'office' }],
    ]);
  });
  it('swaps the templates for view actions once the building has elements', () => {
    localDispatch('add_portal_frame_building', {});
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    expect(screen.queryByRole('button', { name: 'Steel hall' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom to building' }));
    expect(dispatch).toHaveBeenCalledWith('fit_view', { direction: 'iso' });
  });
  it('hides and shows the cladding layer in the viewport without touching the document', () => {
    localDispatch('add_portal_frame_building', {});
    const before = useStore.getState().document;
    render(<BuildingPanel />);
    const claddingLayer = Object.values(before.layers).find((layer) => layer.name === 'A-CLAD');
    if (!claddingLayer) throw new Error('steel hall has no cladding layer');
    fireEvent.click(screen.getByRole('button', { name: 'Hide cladding (see the frame)' }));
    expect(useViewportStore.getState().hiddenLayerIds.has(claddingLayer.id)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show cladding' }));
    expect(useViewportStore.getState().hiddenLayerIds.has(claddingLayer.id)).toBe(false);
    expect(useStore.getState().document).toBe(before);
  });
  it('shows one workflow view at a time, the element count on the Model tab', () => {
    localDispatch('add_portal_frame_building', { span: 18000, length: 12000, cladding: false });
    render(<BuildingPanel />);
    const count = useStore.getState().document.building?.elementOrder.length ?? 0;
    expect(screen.getByTestId('building-tab-model')).toHaveTextContent(`Model${count}`);
    expect(screen.getByTestId('building-structure').closest('[role="tabpanel"]')).toHaveAttribute('hidden');
    fireEvent.click(screen.getByTestId('building-tab-check'));
    expect(screen.getByTestId('building-tab-check')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('building-structure').closest('[role="tabpanel"]')).not.toHaveAttribute('hidden');
    expect(screen.queryByRole('button', { name: 'Add level' })).toBeNull();
  });
  it('adds a level with name and height', () => {
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.change(screen.getByLabelText('New level name'), { target: { value: 'Basement' } });
    fireEvent.change(screen.getByLabelText('New level height'), { target: { value: '2600' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add level' }));
    expect(dispatch).toHaveBeenCalledWith('add_level', { name: 'Basement', height: 2600 });
  });
  it('lists levels and elements of the active level, with activate / select / delete', () => {
    localDispatch('add_level', { name: 'Ground' });
    localDispatch('add_level', { name: 'Upper', makeActive: false });
    localDispatch('draw_walls', { points: xy(0, 0, 4000, 0) });
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    expect(screen.getByTestId('level-row-level-1')).toHaveAttribute('aria-current', 'true');
    const upper = useStore.getState().document.building!.levels['level-2']!;
    const activateUpper = screen.getByRole('button', { name: `Activate level Upper +${upper.elevation} mm · h ${upper.height}` });
    expect(activateUpper).toHaveTextContent(`+${upper.elevation} mm · h ${upper.height}`);
    fireEvent.click(activateUpper);
    expect(dispatch).toHaveBeenCalledWith('set_active_level', { levelId: 'level-2' });
    fireEvent.click(screen.getByRole('button', { name: 'Select Wall W1' }));
    expect(useStore.getState().document.selection).toEqual(['wall-1:body-0']);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Wall W1' }));
    expect(dispatch).toHaveBeenCalledWith('delete_building_element', { elementIds: ['wall-1'] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete level Upper' }));
    expect(dispatch).toHaveBeenCalledWith('delete_level', { levelId: 'level-2', deleteElements: true });
  });
  it('element tools gather params and dispatch one command; invalid input shows an error', () => {
    localDispatch('add_level', {});
    localDispatch('draw_walls', { points: xy(0, 0, 4000, 0) });
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('tool-submit'));
    expect(dispatch).toHaveBeenLastCalledWith('add_grid_system', { xSpacings: [6000, 6000], ySpacings: [5000] });
    fireEvent.change(screen.getByTestId('building-tool-select'), { target: { value: 'door' } });
    fireEvent.click(screen.getByTestId('tool-submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('Pick a host wall first.');
    fireEvent.change(screen.getByTestId('tool-field-wallId'), { target: { value: 'wall-1' } });
    fireEvent.change(screen.getByTestId('tool-field-offset'), { target: { value: '1200' } });
    fireEvent.click(screen.getByTestId('tool-submit'));
    expect(dispatch).toHaveBeenLastCalledWith('add_door', { wallId: 'wall-1', offset: 1200, width: 900, height: 2100, swing: 'left' });
    fireEvent.change(screen.getByTestId('building-tool-select'), { target: { value: 'column' } });
    fireEvent.click(screen.getByTestId('tool-field-atGrid'));
    fireEvent.click(screen.getByTestId('tool-submit'));
    expect(dispatch).toHaveBeenLastCalledWith('add_column', {
      atGridIntersections: true,
      shape: 'rectangular',
      width: 300,
      levelId: 'level-1',
    });
    fireEvent.change(screen.getByTestId('building-tool-select'), { target: { value: 'wall' } });
    fireEvent.change(screen.getByTestId('tool-field-x1'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByTestId('tool-submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('Check: x1');
  });
  it('saves project info changes only', () => {
    localDispatch('add_level', {});
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('building-tab-deliver'));
    const save = screen.getByRole('button', { name: 'Save project info' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId('project-client'), { target: { value: 'ACME' } });
    fireEvent.click(save);
    expect(dispatch).toHaveBeenCalledWith('set_project_info', { client: 'ACME' });
  });
  it('shows the live takeoff and sets a unit rate', () => {
    localDispatch('draw_walls', { points: xy(0, 0, 5000, 0) });
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('building-tab-quantities'));
    expect(screen.getByTestId('takeoff-wall.concrete.m3')).toHaveTextContent('3 m³');
    expect(screen.getByTestId('estimate-total')).toHaveTextContent('0.00 EUR');
    fireEvent.change(screen.getByTestId('rate-key'), { target: { value: 'wall.concrete.m3' } });
    fireEvent.change(screen.getByTestId('rate-value'), { target: { value: '180' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set rate' }));
    expect(dispatch).toHaveBeenCalledWith('set_cost_rates', { rates: { 'wall.concrete.m3': 180 } });
  });
  it('marks lines whose net quantity differs from the gross one', () => {
    localDispatch('draw_walls', { points: xy(0, 0, 5000, 0) });
    const actual = localQuery.runQuery;
    const spy = vi.spyOn(localQuery, 'runQuery');
    spy.mockImplementation((command, params) => {
      const result = actual(command, params);
      return command === 'quantity_takeoff'
        ? { ...result, data: { ...(result.data as object), gross: { 'wall.concrete.m3': 3.5 } } }
        : result;
    });
    render(<BuildingPanel />);
    expect(screen.getByTestId('takeoff-gross-wall.concrete.m3')).toHaveTextContent('net; gross 3.5');
    spy.mockRestore();
  });
  it('export buttons report the exporter summary', () => {
    localDispatch('draw_walls', { points: xy(0, 0, 5000, 0) });
    const { createObjectURL, click } = stubDownloads();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('building-tab-deliver'));
    fireEvent.click(screen.getByRole('button', { name: 'DXF (AutoCAD)' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/^DXF /);
    fireEvent.click(screen.getByRole('button', { name: 'IFC (BIM)' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/^IFC4 /);
    fireEvent.click(screen.getByRole('button', { name: 'Plan sheet' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/Plan sheet .* on A3/);
    expect(createObjectURL).toHaveBeenCalledTimes(3);
    expect(click).toHaveBeenCalledTimes(3);
    click.mockRestore();
  });
  it('generates a steel hall and picks industrial tools from their group', () => {
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Steel hall' }));
    expect(dispatch).toHaveBeenCalledWith('add_portal_frame_building', {});
    expect(screen.getByRole('group', { name: 'Industrial / steel' })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('building-tool-select'), { target: { value: 'pipe' } });
    fireEvent.change(screen.getByTestId('tool-field-service'), { target: { value: 'steam' } });
    fireEvent.click(screen.getByTestId('tool-submit'));
    expect(dispatch).toHaveBeenLastCalledWith('add_pipe_run', {
      points: xyz(2000, 3000, 4000, 20000, 3000, 4000),
      dn: 100,
      service: 'steam',
    });
  });
  it('runs the clash check and selects a clashing pair', () => {
    localDispatch('add_steel_member', { profile: 'HEA300', role: 'column', start: [0, 0, 0], end: [0, 0, 6000] });
    localDispatch('add_equipment', { name: 'Press', location: [0, 0], size: [2000, 2000, 2000] });
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('clash-check'));
    expect(screen.getByTestId('clash-summary')).toHaveTextContent('1 hard, 0 clearance');
    expect(screen.getByTestId('clash-row')).toHaveTextContent(/EQ1 × SC1/);
    fireEvent.click(screen.getByTestId('clash-row'));
    expect(useStore.getState().document.selection).toEqual(['equipment-1:body', 'member-1:body']);
  });
  it('reports a clean model and exports an elevation and a section', () => {
    localDispatch('add_box', { position: [0, 0, 500], size: [2000, 1000, 1000] });
    const { click } = stubDownloads();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('building-tab-deliver'));
    fireEvent.click(screen.getByTestId('clash-check'));
    expect(screen.getByTestId('clash-summary')).toHaveTextContent('No clashes found.');
    fireEvent.change(screen.getByLabelText('Elevation direction'), { target: { value: 'east' } });
    fireEvent.click(screen.getByRole('button', { name: 'Elevation sheet' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/East_elevation.*drawn line/);
    fireEvent.change(screen.getByLabelText('Section cut position'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hide cladding' }));
    fireEvent.click(screen.getByRole('button', { name: 'Section sheet' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/Section_at_x_0/);
    expect(click).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });
  it('checks the portal frames and dispatches their design', () => {
    localDispatch('add_portal_frame_building', { span: 18000, length: 12000, cladding: false });
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.change(screen.getByLabelText('Snow load (kN/m²)'), { target: { value: '1.0' } });
    fireEvent.change(screen.getByLabelText('Wind pressure qp (kN/m²)'), { target: { value: '0.6' } });
    fireEvent.click(screen.getByTestId('frame-check'));
    expect(screen.getByTestId('frame-check-summary')).toHaveTextContent(
      /Checked 3 frame\(s\).*10 ULS combination\(s\).*S = 1 kN\/m², qp = 0\.6 kN\/m²/,
    );
    const rows = screen.getAllByTestId('frame-check-row');
    expect(rows.length).toBeGreaterThan(0);
    fireEvent.click(rows[0]!);
    expect(useStore.getState().document.selection.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('frame-design'));
    fireEvent.click(screen.getByTestId('footing-design'));
    fireEvent.click(screen.getByTestId('purlin-design'));
    expect(dispatch).toHaveBeenCalledWith('design_purlins', { roofDeadLoad: 0.3, snowLoad: 1, windPressure: 0.6 });
    expect(dispatch).toHaveBeenCalledWith('design_footings', { deadLoad: 0.5, snowLoad: 1, windPressure: 0.6 });
    expect(dispatch).toHaveBeenCalledWith('design_portal_frames', { deadLoad: 0.5, snowLoad: 1, windPressure: 0.6 });
  });
  it("sends the purlins their own build-up, not the frames' whole-roof dead load (which already includes the purlins)", () => {
    localDispatch('add_portal_frame_building', { span: 24000, length: 30000, cladding: false });
    const dispatch = spyDispatch();
    render(<BuildingPanel />);
    fireEvent.change(screen.getByLabelText('Roof dead load (kN/m²)'), { target: { value: '0.9' } });
    fireEvent.change(screen.getByLabelText('Wind pressure qp (kN/m²)'), { target: { value: '0.7' } });
    fireEvent.click(screen.getByTestId('purlin-check'));
    expect(screen.getByTestId('frame-check-summary')).toHaveTextContent(/roof G 0\.3\b.*all OK/);
    fireEvent.change(screen.getByLabelText('Purlin build-up (kN/m²)'), { target: { value: '0.4' } });
    fireEvent.click(screen.getByTestId('purlin-design'));
    expect(dispatch).toHaveBeenCalledWith('design_purlins', { roofDeadLoad: 0.4, snowLoad: 0.8, windPressure: 0.7 });
  });
  it('points to auto-size when a check fails, and drops the hint once the design passes', () => {
    localDispatch('add_portal_frame_building', {});
    const { unmount } = render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('building-tab-check'));
    fireEvent.click(screen.getByTestId('frame-check'));
    expect(screen.getAllByText('FAIL').length).toBeGreaterThan(0);
    const worst = screen.getAllByTestId('frame-check-row')[0]!;
    const bar = within(worst).getByRole('img', { name: /^utilisation \d/ });
    expect(bar.className).toContain('ratio-bar--bad');
    expect(bar.className).toContain('ratio-bar--over');
    expect(screen.getByTestId('frame-check-next-step')).toHaveTextContent(/Auto-size/);
    unmount();
    localDispatch('design_portal_frames', { deadLoad: 0.5, snowLoad: 0.8, windPressure: 0 });
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('frame-check'));
    expect(screen.queryByText('FAIL')).toBeNull();
    expect(screen.queryByTestId('frame-check-next-step')).toBeNull();
  });
  it('shows a row whose steel grade was refused as REFUSED, outside the max utilisation, never OK or FAIL', () => {
    localDispatch('add_portal_frame_building', { span: 18000, length: 12000, cladding: false });
    useStore.setState((state) => {
      const building = state.document.building;
      if (!building) return state;
      const elements = Object.fromEntries(
        Object.entries(building.elements).map(([id, element]) => [
          id,
          element.category === 'member' ? { ...element, material: 'A36' } : element,
        ]),
      );
      return { document: { ...state.document, building: { ...building, elements } } };
    });
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('frame-check'));
    const rows = screen.getAllByTestId('frame-check-row');
    expect(rows[0]).toHaveTextContent(/^REFUSED/);
    expect(rows[0]).toHaveTextContent('refused (STL_GRADE_UNKNOWN)');
    expect(within(rows[0]!).queryByRole('img')).toBeNull();
    expect(screen.getByLabelText('Structural summary')).toHaveTextContent(/Refused/);
    expect(screen.getByLabelText('Structural summary')).not.toHaveTextContent(/Max utilisation99/);
    expect(screen.getByTestId('frame-check-summary')).toHaveTextContent('refused (STL_GRADE_UNKNOWN)');
  });
  it('runs the bracing, foundation and crane runway checks', () => {
    localDispatch('add_portal_frame_building', { span: 18000, length: 12000, cladding: false, crane: { capacity: 5, railHeight: 5000 } });
    render(<BuildingPanel />);
    const summary = (): HTMLElement => screen.getByTestId('frame-check-summary');
    fireEvent.click(screen.getByTestId('bracing-check'));
    expect(summary()).toHaveTextContent(/^Bracing check/);
    fireEvent.click(screen.getByTestId('foundation-check'));
    expect(summary()).toHaveTextContent(/^Checked \d+ footing\(s\)/);
    fireEvent.click(screen.getByTestId('runway-check'));
    expect(summary()).toHaveTextContent(/crane runway beam\(s\)/);
    const rows = screen.getAllByTestId('frame-check-row');
    expect(rows[0]).toHaveTextContent(/^(OK|FAIL)CB\d+/);
    fireEvent.click(rows[0]!);
    expect(useStore.getState().document.selection.length).toBeGreaterThan(0);
  });
  it('exports the anchor bolt plan and the DSTV NC files of a hall', () => {
    localDispatch('add_portal_frame_building', { span: 12000, length: 12000, cladding: false });
    const { click } = stubDownloads();
    render(<BuildingPanel />);
    fireEvent.click(screen.getByTestId('building-tab-deliver'));
    fireEvent.click(screen.getByRole('button', { name: 'Anchor plan' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/^Anchor plan .*anchor bolt\(s\)/);
    expect(click).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'NC files (DSTV)' }));
    expect(screen.getByTestId('building-export-status')).toHaveTextContent(/^DSTV NC1: (\d+) file/);
    expect(click.mock.calls.length).toBeGreaterThan(5);
    click.mockRestore();
  });
});
