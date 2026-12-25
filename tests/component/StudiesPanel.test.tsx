import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AnalysisCase } from '@core/model/analysis';
import { useLayoutStore, useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { StudiesPanel } from '@ui/studies/StudiesPanel';
import { StudyPickBar } from '@ui/studies/StudyPickBar';
import { SelectionSummary } from '@ui/panels/SelectionSummary';
import { startFacePicking, startPartStudy } from '@ui/studies/startStudy';
import type { PickedFace } from '@ui/studies/pickedConditions';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

const cases = (): AnalysisCase[] => Object.values(useStore.getState().document.analysis?.cases ?? {});
const addBoxes = (count: number): string[] => {
  for (let i = 0; i < count; i++) localDispatch('add_box', { size: [40, 20, 10], position: [i * 100, 0, 0] });
  act(() => useStore.getState().clearSelection());
  return useStore.getState().document.order;
};
const face = (entityId: string): PickedFace => ({ entityId, point: [0, 0, 5], normal: [0, 0, 1], area: 800, region: [1, 2] });

beforeEach(() => {
  resetStore();
  useStore.setState({ liveStatus: 'disconnected' });
  useStudyPickStore.getState().stop();
  useLayoutStore.setState({ sidebarTab: 'studies', sidebarOpen: true });
});

describe('Studies panel', () => {
  it('asks its questions and starts a strength study on the only part', () => {
    const [box] = addBoxes(1);
    render(<StudiesPanel />);
    fireEvent.click(screen.getByTestId('study-start-strength'));
    expect(cases()).toMatchObject([{ type: 'static' }]);
    expect(Object.keys(cases()[0]!.parts)).toEqual([box]);
    expect(useLayoutStore.getState().sidebarTab).toBe('analysis');
    expect(screen.getByRole('button', { name: /^Open .*Strength, Set-up/ })).toBeTruthy();
  });
  it('asks which part when several could be meant, and can be cancelled', () => {
    addBoxes(2);
    render(<StudiesPanel />);
    fireEvent.click(screen.getByTestId('study-start-vibration'));
    expect(cases()).toEqual([]);
    const choice = screen.getByTestId('study-part-choice');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(choice).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('study-start-vibration'));
    fireEvent.click(screen.getByTestId('study-part-choice').querySelectorAll('li button')[1]!);
    expect(cases()).toMatchObject([{ type: 'modal' }]);
  });
  it('opens a flow study with the only solid already chosen', () => {
    const [box] = addBoxes(1);
    render(<StudiesPanel />);
    fireEvent.click(screen.getByTestId('study-start-flow'));
    expect(useStore.getState().document.selection).toEqual([box]);
    expect(useLayoutStore.getState().sidebarTab).toBe('flow');
  });
  it('says that a solid is needed in an empty model', () => {
    render(<StudiesPanel />);
    fireEvent.click(screen.getByTestId('study-start-strength'));
    expect(screen.getByText(/Add a solid first/)).toBeTruthy();
  });
});

describe('Study pick bar', () => {
  it('adds a load on the clicked face as one undo step, and closes', () => {
    const [box] = addBoxes(1);
    act(() => startPartStudy('static', [box!]));
    render(<StudyPickBar />);
    expect(screen.queryByTestId('study-pick-bar')).toBeNull();
    act(() => startFacePicking(cases()[0]!, 'load'));
    expect(screen.getByTestId('study-pick-add')).toBeDisabled();
    act(() => useStudyPickStore.getState().toggleFace(face(box!)));
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '250' } });
    fireEvent.change(screen.getByLabelText('Direction'), { target: { value: '-z' } });
    fireEvent.click(screen.getByTestId('study-pick-add'));
    const [load] = Object.values(cases()[0]!.loads);
    expect(load).toMatchObject({ kind: 'force', vector: [0, 0, -250] });
    expect(screen.queryByTestId('study-pick-bar')).toBeNull();
  });
  it('clicking a picked face again lets go of it; Escape leaves', () => {
    const [box] = addBoxes(1);
    act(() => startPartStudy('static', [box!]));
    render(<StudyPickBar />);
    act(() => startFacePicking(cases()[0]!, 'support'));
    act(() => useStudyPickStore.getState().toggleFace(face(box!)));
    expect(screen.getByRole('status')).toHaveTextContent('1 face picked');
    act(() => useStudyPickStore.getState().toggleFace(face(box!)));
    expect(useStudyPickStore.getState().faces).toEqual([]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useStudyPickStore.getState().analysisId).toBeNull();
  });
});

describe('several objects selected', () => {
  it('gives one material to all of them and then shows their mass', () => {
    const ids = addBoxes(2);
    act(() => useStore.getState().select([...ids]));
    render(<SelectionSummary note={null} />);
    expect(screen.queryByText('Mass')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Aluminium (6061-T6)' }));
    expect(ids.map((id) => useStore.getState().document.entities[id]?.materialId)).toEqual(['aluminium_6061_t6', 'aluminium_6061_t6']);
    expect(screen.getByText('Mass')).toBeTruthy();
  });
});

describe('Something more specific', () => {
  it('asks a vibration-response study its questions and starts it on the only part, set up', () => {
    vi.spyOn(useStore.getState(), 'dispatch').mockImplementation((name, params) => void localDispatch(name, params));
    addBoxes(1);
    act(() => useStore.getState().dispatch('assign_material', { materialName: 'steel', entityIds: useStore.getState().document.order }));
    render(<StudiesPanel />);
    fireEvent.click(screen.getByTestId('study-start-other-analysis'));
    // no command form: a list of questions in plain words
    expect(screen.getByRole('list', { name: 'Special studies' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('specific-frequency_response').querySelector('button')!);
    expect(screen.getByTestId('specific-start')).toBeDisabled();
    fireEvent.change(screen.getByTestId('specific-highest'), { target: { value: '500' } });
    fireEvent.change(screen.getByTestId('specific-damping'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('specific-start'));
    expect(cases()).toMatchObject([{ type: 'frequency_response' }]);
    expect(useLayoutStore.getState().sidebarTab).toBe('analysis');
    vi.restoreAllMocks();
  });
});
