import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReviewPanel } from '@ui/panels/review/ReviewPanel';
import { ReadinessChecklist } from '@ui/panels/review/ReadinessChecklist';
import { buildChecklist } from '@ui/panels/review/checklist';
import { explainCliCommand } from '@ui/panels/review/explainCli';
import { parsePrototypeReview } from '@ui/panels/review/reviewTypes';
import { useReviewStore } from '@ui/panels/review/reviewStore';
import { useStore } from '@ui/store';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { hardOverlap, reviewFixture, reviewWith, thinWall, withAccepted } from './reviewFixtures';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';
import { connectFakeBackend } from '../helpers/fakeBackend';
import type { PhysicsJobRequest } from '@app/physicsJob';
import { setPhysicsWorkerFactory } from '@ui/services/physicsRun';
import { inProcessPhysicsWorker } from '../helpers/inProcessPhysicsWorker';

/** A full check_prototype run (the fake backend runs it in-process) can take long under a loaded full suite. */
const RUN_TIMEOUT = 60_000;

function show(review = reviewFixture): void {
  const { document } = useStore.getState();
  act(() => useReviewStore.getState().setResult(review, { entities: document.entities, dynamics: document.dynamics }));
}

beforeEach(() => {
  resetStore();
  useReviewStore.setState({
    result: null,
    source: null,
    busy: false,
    status: '',
    checkFilter: 'all',
    severityFilter: 'all',
    reviewerFilter: 'all',
    sort: 'severity',
    group: 'none',
    explainKey: null,
  });
});

describe('ReviewPanel running check_prototype', () => {
  it(
    'runs the whole review (check_prototype) read-only, without a partial-coverage note',
    async () => {
      const dispatch = vi.spyOn(useStore.getState(), 'dispatch');
      render(<ReviewPanel />);
      expect(screen.queryByTestId('review-unavailable')).toBeNull();
      expect(screen.queryByTestId('review-assembly-only')).toBeNull();
      expect(screen.getByTestId('review-run')).toBeEnabled();
      fireEvent.click(screen.getByTestId('review-run'));
      expect(useReviewStore.getState().busy).toBe(true);
      await waitFor(() => expect(useReviewStore.getState().busy).toBe(false), { timeout: RUN_TIMEOUT });
      expect(dispatch).not.toHaveBeenCalled();
    },
    2 * RUN_TIMEOUT,
  );

  it(
    'disconnected, runs the review in the in-page physics worker',
    async () => {
      const jobs: PhysicsJobRequest[] = [];
      setPhysicsWorkerFactory(() => inProcessPhysicsWorker(jobs));
      // the real worker installs Manifold itself (src/physics.worker.ts); the in-process one uses this process's kernel
      setGeometryKernel(await createManifoldKernel());
      try {
        render(<ReviewPanel />);
        fireEvent.click(screen.getByTestId('review-run'));
        await waitFor(() => expect(useReviewStore.getState().busy).toBe(false), { timeout: RUN_TIMEOUT });
        expect(jobs.map((job) => job.command)).toEqual(['check_prototype']);
        expect(useReviewStore.getState().result, useReviewStore.getState().status).not.toBeNull();
      } finally {
        setPhysicsWorkerFactory(null);
        setGeometryKernel(null);
      }
    },
    2 * RUN_TIMEOUT,
  );

  it('disconnected and without workers, says what is missing instead of loading a physics engine in the page', async () => {
    render(<ReviewPanel />);
    fireEvent.click(screen.getByTestId('review-run'));
    await waitFor(() => expect(useReviewStore.getState().busy).toBe(false));
    expect(useReviewStore.getState().status).toMatch(/check_prototype needs the llull backend/);
    expect(useReviewStore.getState().result).toBeNull();
  });

  it(
    'two overlapping boxes come back as a failing interference finding',
    async () => {
      setGeometryKernel(await createManifoldKernel());
      localDispatch('add_box', { size: [10, 10, 10], position: [0, 0, 5] });
      localDispatch('add_box', { size: [10, 10, 10], position: [5, 0, 5] });
      const disconnect = connectFakeBackend();
      render(<ReviewPanel />);
      fireEvent.click(screen.getByTestId('review-run'));
      await waitFor(() => expect(useReviewStore.getState().busy).toBe(false), { timeout: RUN_TIMEOUT });
      disconnect();
      const assembly = useReviewStore.getState().result?.checks.find((check) => check.check === 'assembly');
      expect(assembly?.items.some((item) => item.code === 'FPR_PAIR_HARD' && item.status === 'fail')).toBe(true);
      expect(await screen.findByTestId('review-verdict')).toHaveTextContent(/blocked/);
    },
    2 * RUN_TIMEOUT,
  );
});

describe('readiness checklist', () => {
  it('rows carry shape + word, the key value with unit and the threshold with its source', () => {
    render(<ReviewPanel />);
    show();
    const wall = screen.getByTestId('checklist-row-wall');
    expect(within(wall).getByText('warn')).toBeInTheDocument();
    expect(within(wall).getByText('▲')).toBeInTheDocument();
    expect(screen.getByTestId('checklist-value-wall')).toHaveTextContent('thickness 0.6 mm');
    expect(screen.getByTestId('checklist-threshold-wall')).toHaveTextContent('limit 0.794 mm (cnc_metal, Xometry, grade B)');
    const interference = screen.getByTestId('checklist-row-interference');
    expect(within(interference).getByText('fail')).toBeInTheDocument();
    expect(within(interference).getByText('✖')).toBeInTheDocument();
    expect(screen.getByTestId('checklist-value-interference')).toHaveTextContent('overlap volume 12.5 mm³');
    expect(within(screen.getByTestId('checklist-row-solid')).getByText('✔')).toBeInTheDocument();
    expect(within(screen.getByTestId('checklist-row-clearance')).getByText('○')).toBeInTheDocument();
    expect(within(screen.getByTestId('checklist-row-clearance')).getByText('not run')).toBeInTheDocument();
  });

  it('groups solver self-checks under their own sub-header, apart from Matches reality', () => {
    render(<ReadinessChecklist rows={buildChecklist(reviewFixture.checks, false)} onExplain={() => undefined} />);
    expect(screen.getByRole('heading', { name: 'Solver self-checks' })).toBeInTheDocument();
    const selfChecks = screen.getByRole('list', { name: 'Solver self-checks' });
    expect(within(selfChecks).getByText('Loops closed')).toBeInTheDocument();
    expect(within(selfChecks).queryByText('Matches reality')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Readiness checks' })).getByText('Matches reality')).toBeInTheDocument();
  });

  it('shows every row stale (◌) once entities change after the run', () => {
    render(<ReviewPanel />);
    show();
    expect(screen.queryByTestId('review-stale')).toBeNull();
    act(() => useStore.setState((s) => ({ document: { ...s.document, entities: { ...s.document.entities } } })));
    expect(screen.getByTestId('review-stale')).toBeInTheDocument();
    expect(within(screen.getByTestId('checklist-row-wall')).getByText('◌')).toBeInTheDocument();
    expect(within(screen.getByTestId('checklist-row-wall')).getByText('stale')).toBeInTheDocument();
  });

  it('expands a row to its findings', () => {
    render(<ReviewPanel />);
    show();
    fireEvent.click(within(screen.getByTestId('checklist-row-interference')).getByRole('button', { name: 'No interference' }));
    expect(within(screen.getByRole('list', { name: 'No interference findings' })).getByText('FPR_PAIR_HARD')).toBeInTheDocument();
  });
});

describe('findings list', () => {
  it('filters by type, severity and reviewer status', () => {
    render(<ReviewPanel />);
    show();
    expect(screen.getByTestId('findings-count')).toHaveTextContent('3 of 3');
    fireEvent.change(screen.getByTestId('findings-filter-type'), { target: { value: 'dynamics' } });
    expect(screen.getByTestId('findings-count')).toHaveTextContent('1 of 3');
    fireEvent.change(screen.getByTestId('findings-filter-type'), { target: { value: 'all' } });
    fireEvent.change(screen.getByTestId('findings-filter-severity'), { target: { value: 'fail' } });
    expect(screen.getByTestId('findings-count')).toHaveTextContent('1 of 3');
    expect(screen.getByTestId(`finding-${hardOverlap.findingKey}`)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('findings-filter-severity'), { target: { value: 'all' } });
    fireEvent.change(screen.getByTestId('findings-filter-reviewer'), { target: { value: 'accepted' } });
    expect(screen.getByTestId('findings-count')).toHaveTextContent('0 of 3');
  });

  it('a severity tile filters the findings to it, and "Show all" clears every filter', () => {
    render(<ReviewPanel />);
    show();
    expect(screen.queryByTestId('findings-clear-filters')).toBeNull();
    fireEvent.click(screen.getByTestId('kpi-review-fail'));
    expect(screen.getByTestId('findings-count')).toHaveTextContent('1 of 3');
    expect((screen.getByTestId('findings-filter-severity') as HTMLSelectElement).value).toBe('fail');
    fireEvent.change(screen.getByTestId('findings-filter-type'), { target: { value: 'dynamics' } });
    fireEvent.click(screen.getByTestId('findings-clear-filters'));
    expect(screen.getByTestId('findings-count')).toHaveTextContent('3 of 3');
    expect(screen.queryByTestId('findings-clear-filters')).toBeNull();
  });

  it('keeps an empty severity tile a plain number', () => {
    render(<ReviewPanel />);
    show();
    const tiles = ['kpi-review-fail', 'kpi-review-warn', 'kpi-review-pass'].map((id) => screen.getByTestId(id));
    const empty = tiles.filter((tile) => tile.querySelector('.panel__kpi-value')?.textContent === '0');
    expect(empty.length).toBeGreaterThan(0);
    for (const tile of empty) {
      expect(tile.tagName).toBe('DIV');
      expect(tile).not.toHaveTextContent('show these');
    }
    expect(screen.getByTestId('kpi-review-fail').tagName).toBe('BUTTON');
  });

  it('shows the checks and the model review one at a time, the failing count on the Checks tab', () => {
    render(<ReviewPanel />);
    expect(screen.getByTestId('review-tab-checks')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('review-tab-checks').textContent).toBe('Checks');
    expect(screen.getByTestId('model-review').closest('[role="tabpanel"]')).toHaveAttribute('hidden');
    show();
    expect(screen.getByTestId('review-tab-checks').textContent).toBe('Checks1');
    fireEvent.click(screen.getByTestId('review-tab-model'));
    expect(screen.getByTestId('model-review').closest('[role="tabpanel"]')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('review-verdict').closest('[role="tabpanel"]')).toHaveAttribute('hidden');
    act(() => {
      expect(localDispatch('create_review_issue', { title: 'Gap at the hinge' }).affected).toHaveLength(1);
    });
    expect(screen.getByTestId('review-tab-model').textContent).toBe('Model review1');
  });

  it('sorts by value and groups by part', () => {
    render(<ReviewPanel />);
    show();
    const keys = (): string[] => screen.getAllByTestId(/^finding-/).map((el) => el.getAttribute('data-testid') ?? '');
    expect(keys()[0]).toBe(`finding-${hardOverlap.findingKey}`);
    fireEvent.change(screen.getByTestId('findings-sort'), { target: { value: 'value' } });
    expect(keys()[0]).toBe('finding-dynamics:FPR_REFERENCE_MISMATCH:crank');
    fireEvent.change(screen.getByTestId('findings-group'), { target: { value: 'part' } });
    expect(screen.getByRole('heading', { name: 'crankcase' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: /^(piston|head)$/ })).toHaveLength(2);
  });

  it('an accepted fail reads "fail (accepted)", never a pass, in the list and the checklist roll-up', () => {
    render(<ReviewPanel />);
    show(reviewWith({ assembly: [withAccepted(hardOverlap), thinWall] }));
    const row = screen.getByTestId(`finding-${hardOverlap.findingKey}`);
    expect(within(row).getByText('fail (accepted)')).toBeInTheDocument();
    expect(within(row).getByText('✖')).toBeInTheDocument();
    expect(within(screen.getByTestId('checklist-row-interference')).getByText('fail')).toBeInTheDocument();
    expect(within(screen.getByTestId('checklist-row-interference')).queryByText('pass')).toBeNull();
  });

  it('enables the reviewer controls now that set_review_disposition is registered', () => {
    render(<ReviewPanel />);
    show();
    expect(screen.queryByTestId('findings-disposition-unavailable')).toBeNull();
    expect(screen.getByLabelText('Reviewer status for FPR_PAIR_HARD')).toBeEnabled();
  });
});

describe('Explain drawer', () => {
  it('shows method, threshold, accuracy block and a copy-as-CLI line for a finding', () => {
    render(<ReviewPanel />);
    show();
    fireEvent.click(within(screen.getByTestId('checklist-row-reality')).getByRole('button', { name: 'Explain Matches reality' }));
    const drawer = screen.getByTestId('explain-drawer');
    expect(within(drawer).getByText('FPR_REFERENCE_MISMATCH')).toBeInTheDocument();
    expect(screen.getByTestId('explain-method')).toHaveTextContent('dynamics method v1');
    const accuracy = screen.getByTestId('explain-accuracy-brakeTorqueNm');
    expect(accuracy).toHaveTextContent('± 5 %');
    expect(accuracy).toHaveTextContent('predicted');
    expect(accuracy).toHaveTextContent('validation level 2');
    expect(accuracy).toHaveTextContent('S 71.2 · D 80 · E -8.8 · U_val 4');
    expect(accuracy).toHaveTextContent('no torsional resonance');
    expect(screen.getByTestId('explain-unverified')).toBeInTheDocument();
    expect(screen.getByTestId('explain-cli')).toHaveTextContent(`llull exec simulate_motion '{"clearanceMm":0.5}'`);
  });

  it('copies the CLI string to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ReviewPanel />);
    show();
    act(() => useReviewStore.getState().openExplain(hardOverlap.findingKey));
    fireEvent.click(await screen.findByTestId('explain-copy-cli'));
    expect(writeText).toHaveBeenCalledWith(`llull exec check_assembly '{"clearanceMm":0.5}'`);
  });

  it('quotes single quotes for the shell and shows "± ?" when a value has no accuracy estimate', () => {
    const check = reviewFixture.checks[0];
    if (check === undefined) throw new Error('fixture');
    expect(explainCliCommand({ ...check, provenance: { ...check.provenance, params: { note: "it's" } } })).toContain(
      `'{"note":"it'\\''s"}'`,
    );
    render(<ReviewPanel />);
    show();
    act(() => useReviewStore.getState().openExplain(hardOverlap.findingKey));
    expect(screen.getByText(/± \? \(no accuracy estimate\)/)).toBeInTheDocument();
  });
});

describe('parsePrototypeReview', () => {
  it('accepts the check envelope and rejects other shapes', () => {
    expect(parsePrototypeReview(reviewFixture)?.checks).toHaveLength(4);
    expect(parsePrototypeReview({ checks: [{ check: 'nope' }] })).toBeNull();
    expect(parsePrototypeReview(null)).toBeNull();
  });
});
